// setpos, viewpos, condump, bindlist and writeconfig (fidelity finding F13),
// against QuakeSpasm's host_cmd.c, cl_main.c, console.c and keys.c and
// Ironwail's host.c Host_WriteConfig_f. They run on a whole headless host, so
// registration and the trust flags are the real ones. The server runs in its
// Worker with the dev entry, whose eval reads and writes the server's state.

import { keyState } from "../../src/console/keys/key_state.ts";
import {
  assert,
  assertExists,
  assertInstanceOf,
  assertJson,
} from "../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { framesUntil } from "../support/worker_frames.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { GD_MAPS } from "../../src/platform/deno/game_data.ts";
import {
  cbufAddServerText,
  cbufAddText,
  cbufExecute,
  cmdExecuteString,
} from "../../src/console/cmd.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";
import { playerNameRandom } from "../../src/console/player_args.ts";
import { Lobby_RoomNameAllowed } from "../../apps/lobby/lobby_protocol.ts";
import { conSetAgentHook } from "../../src/console/console.ts";
import { cl, clEntities, cls } from "../../src/client/session.ts";
import { clDisconnect } from "../../src/client/connection.ts";
import {
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../../src/sim/edict_constants.ts";
import { K_F11 } from "../../src/platform/key_codes.ts";
import { comAddGameDirectory } from "../../src/fs/game_files.ts";
import { rRefdef, vpn } from "../../src/render/frontend/refdef.ts";
import { vectorCopy } from "../../src/sim/mathlib.ts";
import { NetSocket } from "../../src/net/socket.ts";

// hostInit runs once per process; the tests share this host and run in order
await headlessInit(contentGame, {
  menuPorts: null,
  serverWorker: true,
  serverWorkerEntry: new URL(
    "../../apps/headless/dev/server_worker_entry.ts",
    import.meta.url,
  ),
});
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_MAPS.level);

/** The modules the evals below load, by path */
interface ServerModules {
  "src/console/cmd.ts": typeof import("../../src/console/cmd.ts");
  "src/console/cmd_state.ts": typeof import("../../src/console/cmd_state.ts");
  "src/server/state.ts": typeof import("../../src/server/state.ts");
  "src/vm/progs.ts": typeof import("../../src/vm/progs.ts");
}
type Load = <P extends keyof ServerModules>(
  path: P,
) => Promise<ServerModules[P]>;

/**
 * Runs fn(load, arg) in the server's Worker (the dev entry's eval), which gets
 * only its source: it can use nothing else from this file
 */
const onServer = <A>(fn: (load: Load, arg: A) => Promise<unknown>, arg: A) =>
  serverWorker.probe("eval", [fn.toString(), arg]);

const CONFIG_KEY = "quake_config";
const FILE_PREFIX = "icaro_file_";

/**
 * Runs fn, then frames until done(what the console printed) holds, as a
 * forwarded command's reply needs; returns what it printed.
 */
async function output(
  fn: () => void,
  done: ((out: string) => boolean) | null = null,
): Promise<string> {
  let out = "";
  conSetAgentHook((txt) => out += txt);
  try {
    fn();
    cbufExecute();
    if (done !== null) await framesUntil(() => done(out), 500, "no reply");
  } finally {
    conSetAgentHook(null);
  }
  return out;
}

/** A console line, waiting for done as output does */
const run = (line: string, done?: (out: string) => boolean) =>
  output(() => cbufAddText(line + "\n"), done);

/** A done for output: what was printed has text */
const printed = (text: string) => (out: string) => out.includes(text);

/**
 * Waits for a ping's reply: the server has run every command sent before it,
 * so one it refused or never got has had its chance to move the player.
 */
const served = () => run("ping", printed("Client ping times:\n"));

/** The same line stuffed by a remote server */
function stuffRemote(line: string): void {
  const saved = cls.netcon;
  cls.netcon = Object.assign(new NetSocket(), {
    address: "wss://host.example/room",
  });
  try {
    cbufAddServerText(line + "\n");
    cbufExecute();
  } finally {
    cls.netcon = saved;
  }
}

function storageSnapshot() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    assertExists(key);
    out.push([key, localStorage.getItem(key)]);
  }
  return JSON.stringify(out.sort());
}

/** A field of the player's edict, on the server */
const player = (field: "movetype" | "origin" | "velocity") =>
  onServer(async (load, field) => {
    const { svs } = await load("src/server/state.ts");
    const { edict } = svs.clients[0];
    if (edict === null) throw new Error("the player has no edict");
    const value = edict.v[field];
    return typeof value === "number" ? value : Array.from(value);
  }, field);
const origin = () => player("origin");

Deno.test("setpos moves the player in noclip (QS Host_SetPos_f)", async () => {
  assertJson(await player("movetype"), MOVETYPE_WALK, "walking at the start");

  const out = await run("setpos 10 20 300", printed("noclip ON\n"));
  assert(out.includes("noclip ON\n"), "noclip message: " + out);
  assertJson(await player("movetype"), MOVETYPE_NOCLIP, "movetype");
  assertJson(await origin(), [10, 20, 300], "origin");
  assertJson(await player("velocity"), [0, 0, 0], "velocity");

  await run("setpos -16 8.5 280 10 90 0");
  await served();
  assertJson(await origin(), [-16, 8.5, 280], "origin with angles");
  await framesUntil(() => Math.round(cl.viewangles[1]) === 90, 500, "yaw");
  assertJson(Math.round(cl.viewangles[1]), 90, "fixangle turns the view");

  const usage = await run("setpos 1 2", printed("current values:\n   "));
  assert(
    usage.includes(
      "usage:\n   setpos <x> <y> <z>\n" +
        "   setpos <x> <y> <z> <pitch> <yaw> <roll>\ncurrent values:\n" +
        "   -16 8 280 ",
    ),
    "usage: " + usage,
  );
  assertJson(await origin(), [-16, 8.5, 280], "usage moves nothing");
});

Deno.test("noclip and fly take 0 and 1, as in QuakeSpasm", async () => {
  const movetype = () => player("movetype");
  for (
    const [command, type, name] of [
      ["noclip", MOVETYPE_NOCLIP, "noclip"],
      ["fly", MOVETYPE_FLY, "flymode"],
    ]
  ) {
    // 1 twice leaves it on, where a toggle would turn it off
    await run(command + " 1", printed(name + " ON\n"));
    const again = await run(command + " 1", printed(name + " O"));
    assert(again.includes(name + " ON\n"), command + " 1: " + again);
    assertJson(await movetype(), type, command + " 1");
    await run(command + " 0", printed(name + " OFF\n"));
    const off = await run(command + " 0", printed(name + " O"));
    assert(off.includes(name + " OFF\n"), command + " 0: " + off);
    assertJson(await movetype(), MOVETYPE_WALK, command + " 0");
    const usage = await run(command + " 1 2", printed(" : toggle"));
    assert(usage.includes(command + " [value] : toggle"), "usage: " + usage);
    assertJson(await movetype(), MOVETYPE_WALK, command + " 1 2");
  }
});

Deno.test("ping prints WinQuake's columns", async () => {
  const out = await served();
  assert(/\n {0,3}\d+ \S/.test(out) && !out.includes("\n  0 "), out);
  assert(/\n[ \d]{3}\d /.test(out), "four-wide time: " + out);
});

Deno.test("name keeps Quake's high characters and drops control ones", async () => {
  // as the server runs a client's own command
  const name = await onServer(async (load) => {
    const { svs } = await load("src/server/state.ts");
    const { cmdExecuteString } = await load("src/console/cmd.ts");
    const { srcClient } = await load("src/console/cmd_state.ts");
    const client = svs.clients[0];
    const { name } = client;
    try {
      cmdExecuteString(
        'name "\xd0\x01l\x7fa\u0100\xa0\x8d"',
        srcClient,
        { client },
      );
      return client.name;
    } finally {
      client.name = name;
    }
  }, null);
  assertJson(name, "\xd0la\xa0\x8d", "name");
});

Deno.test("a generated player name fits what name keeps", () => {
  // the two ends of the word lists, and the longest pair between them
  for (let i = 0; i < 1; i += 1 / 64) {
    for (let j = 0; j < 1; j += 1 / 64) {
      const rolls = [i, j];
      let roll = 0;
      const name = playerNameRandom(() => rolls[roll++]);
      assert(/^[A-Za-z]+ [A-Za-z]+$/.test(name) && name.length <= 15, name);
      assert(Lobby_RoomNameAllowed(name), "the room list takes " + name);
    }
  }
});

Deno.test("setpos follows the cheat commands' deathmatch rule", async () => {
  const before = await origin();
  // in one eval: a frame's QuakeC would put deathmatch back
  const origins = await onServer(async (load) => {
    const { svs, svUser } = await load("src/server/state.ts");
    const { svQcvm } = await load("src/vm/progs.ts");
    const { cmdExecuteString } = await load("src/console/cmd.ts");
    const { srcClient } = await load("src/console/cmd_state.ts");
    const globals = svQcvm.prGlobalStruct;
    const { edict } = svs.clients[0];
    if (globals === null || edict === null) throw new Error("no player");
    const old = globals.deathmatch;
    const oldPlayer = svUser.svPlayer;
    const origin = () => Array.from(edict.v.origin);
    try {
      globals.deathmatch = 1;
      // run it as the server does a client's command
      svUser.svPlayer = edict;
      const command = () =>
        cmdExecuteString("setpos 1 2 300", srcClient, {
          client: svs.clients[0],
        });
      command();
      const refused = origin();
      globals.deathmatch = 0;
      command();
      return [refused, origin()];
    } finally {
      globals.deathmatch = old;
      svUser.svPlayer = oldPlayer;
    }
  }, null);
  assertInstanceOf(origins, Array);
  const [refused, allowed] = origins;
  assertJson(refused, before, "refused in deathmatch");
  assertJson(allowed, [1, 2, 300], "allowed outside it");
});

/** Runs a setpos, and frames until the client's player is at x y z */
async function setposSeen(
  x: number,
  y: number,
  z: number,
  angles: string,
): Promise<void> {
  await run(`setpos ${x} ${y} ${z} ${angles}`);
  const o = () => clEntities[cl.viewentity].origin;
  await framesUntil(
    () => o()[0] === x && o()[1] === y && o()[2] === z,
    500,
    "the client never saw the setpos",
  );
}

Deno.test("viewpos prints the player's position and angles (QS CL_Viewpos_f)", async () => {
  await setposSeen(40, -24, 320, "5 45 0");
  const o = clEntities[cl.viewentity].origin;
  const a = cl.viewangles;
  assertJson([o[0] | 0, o[1] | 0, o[2] | 0], [40, -24, 320], "client origin");
  assertJson(
    await run("viewpos"),
    `Viewpos: (40 -24 320) ${a[0] | 0} ${a[1] | 0} ${a[2] | 0}\n`,
    "output",
  );
});

Deno.test("tracepos prints where the view hits a wall (QS CL_Tracepos_f)", async () => {
  const origin = Array.from(rRefdef.vieworg);
  const forward = Array.from(vpn);
  try {
    await setposSeen(40, -24, 320, "0 0 0");
    vectorCopy(clEntities[cl.viewentity].origin, rRefdef.vieworg);
    vpn.set([0, 0, -1]);
    const down = /^Tracepos: \((-?\d+) (-?\d+) (-?\d+)\)\n$/.exec(
      await run("tracepos"),
    );
    assertExists(down, "hit");
    assertJson([+down[1], +down[2]], [40, -24], "straight down");
    assert(+down[3] < 320, "below the start");

    // a view origin in solid never sets C's endpos
    rRefdef.vieworg.set([100000, 100000, 100000]);
    assertJson(
      await run("tracepos"),
      "Tracepos: trace didn't hit anything\n",
    );
  } finally {
    rRefdef.vieworg.set(origin);
    vpn.set(forward);
  }
});

Deno.test("bindlist lists every binding and counts them (QS Key_Bindlist_f)", async () => {
  const saved = keyState.keybindings.slice();
  try {
    await run("unbindall");
    assertJson(await run("bindlist"), "0 bindings\n", "none");
    await run('bind F11 "echo hi"');
    await run("bind a +left");
    await run("bind KP_ENTER +jump");
    assertJson(
      await run("bindlist"),
      '   a "+left"\n   F11 "echo hi"\n   KP_ENTER "+jump"\n3 bindings\n',
      "three, the keypad's past 255",
    );
  } finally {
    for (let i = 0; i < saved.length; i++) keyState.keybindings[i] = saved[i];
  }
});

Deno.test("condump keeps the console text as condump.txt (QS Con_Dump_f)", async () => {
  const key = FILE_PREFIX + "condump.txt";
  try {
    await run("clear");
    await run("echo condump marker");
    assertJson(
      await run("condump"),
      "Dumped console text to condump.txt.\n",
      "output",
    );
    // leading blank lines skipped, trailing spaces (echo's) trimmed
    assertJson(localStorage.getItem(key), "condump marker\n", "text");
  } finally {
    localStorage.removeItem(key);
  }
});

Deno.test("writeconfig saves the config, and exec runs what it wrote", async () => {
  const saved = localStorage.getItem(CONFIG_KEY);
  const binding = keyState.keybindings[K_F11];
  try {
    await run('bind F11 "echo first"');
    assertJson(await run("writeconfig"), "Wrote config.cfg.\n", "default name");
    assert(
      localStorage.getItem(CONFIG_KEY)?.includes('bind "F11" "echo first"\n'),
      "saved config",
    );

    // Ironwail adds .cfg
    assertJson(await run("writeconfig MyKeys"), "Wrote MyKeys.cfg.\n", "named");
    const text = localStorage.getItem(FILE_PREFIX + "mykeys.cfg");
    assert(text?.includes('bind "F11" "echo first"\n'), "named file");
    assert(text?.includes('sensitivity "'), "archived cvars");

    await run('bind F11 "echo second"');
    await run("exec mykeys.cfg");
    assertJson(
      keyState.keybindings[K_F11],
      "echo first",
      "exec of the named file",
    );

    await run('bind F11 "echo second"');
    await run("exec config.cfg");
    assertJson(keyState.keybindings[K_F11], "echo first", "exec of the config");

    // names match in any case
    await run('bind F11 "echo upper"');
    await run("writeconfig CONFIG");
    await run('bind F11 "echo second"');
    await run("exec CONFIG.cfg");
    assertJson(keyState.keybindings[K_F11], "echo upper", "exec of CONFIG.cfg");

    // a written file runs in place of the game's own (LibreQuake ships this)
    await run('bind F11 "echo mine"');
    await run("writeconfig default_fte");
    await run('bind F11 "echo second"');
    await run("exec default_fte.cfg");
    assertJson(
      keyState.keybindings[K_F11],
      "echo mine",
      "over the game's file",
    );

    // the game's default.cfg is never replaced
    assertJson(
      await run("writeconfig default"),
      "Couldn't write default.cfg.\n",
      "default.cfg refused",
    );
    assertJson(
      localStorage.getItem(FILE_PREFIX + "default.cfg"),
      null,
      "nothing stored",
    );
  } finally {
    localStorage.removeItem(FILE_PREFIX + "mykeys.cfg");
    localStorage.removeItem(FILE_PREFIX + "default_fte.cfg");
    if (saved === null) localStorage.removeItem(CONFIG_KEY);
    else localStorage.setItem(CONFIG_KEY, saved);
    keyState.keybindings[K_F11] = binding;
  }
});

Deno.test("a remote stuffcmd can't write a file or move the player", async () => {
  const lines = ["writeconfig", "writeconfig evil", "condump"];
  const saved = localStorage.getItem(CONFIG_KEY);
  try {
    const before = storageSnapshot();
    for (const line of lines) stuffRemote(line);
    assertJson(storageSnapshot(), before, "nothing written");

    // the control: the player's own console writes with the same lines
    for (const line of lines) {
      localStorage.removeItem(CONFIG_KEY);
      const was = storageSnapshot();
      cmdExecuteString(line, srcCommand);
      assert(storageSnapshot() !== was, line + " writes locally");
    }

    const at = await origin();
    await output(() => stuffRemote("setpos 0 0 300"));
    await served();
    assertJson(await origin(), at, "remote setpos refused");
  } finally {
    for (const name of ["evil.cfg", "condump.txt"]) {
      localStorage.removeItem(FILE_PREFIX + name);
    }
    if (saved === null) localStorage.removeItem(CONFIG_KEY);
    else localStorage.setItem(CONFIG_KEY, saved);
    clDisconnect();
  }
});

// Last: the game directory stays mounted
Deno.test("writeconfig in a game directory writes that directory's files", async () => {
  const root = await Deno.makeTempDir();
  try {
    // an empty pak: the header, with no directory entries
    const pak = new Uint8Array([
      0x50,
      0x41,
      0x43,
      0x4B,
      12,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    await Deno.mkdir(root + "/MyMod");
    await Deno.writeFile(root + "/MyMod/pak0.pak", pak);
    await comAddGameDirectory(root + "/MyMod");
  } finally {
    await Deno.remove(root, { recursive: true });
  }

  const keys = [
    CONFIG_KEY,
    CONFIG_KEY + "_mymod",
    FILE_PREFIX + "mykeys.cfg",
    FILE_PREFIX + "mymod/mykeys.cfg",
  ];
  const saved = keys.map((key) => localStorage.getItem(key));
  try {
    for (const key of keys) localStorage.removeItem(key);
    await run("writeconfig");
    await run("writeconfig MyKeys");
    assertJson(
      keys.map((key) => localStorage.getItem(key) !== null),
      [false, true, false, true],
      "written keys",
    );
    assertJson(
      await run("writeconfig default"),
      "Couldn't write default.cfg.\n",
      "default.cfg still refused",
    );
  } finally {
    keys.forEach((key, i) => {
      if (saved[i] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, saved[i]);
    });
  }
});
