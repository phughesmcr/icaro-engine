// setpos, viewpos, condump, bindlist and writeconfig (fidelity finding F13),
// against QuakeSpasm's host_cmd.c, cl_main.c, console.c and keys.c and
// Ironwail's host.c Host_WriteConfig_f. They run on a whole headless host, so
// registration and the trust flags are the real ones.

import { assert, assertJson } from "../../support/assert.js";
import {
  headless_frame,
  headless_init,
  headless_map,
} from "../../../src/app/headless_host.ts";
import { contentGame } from "../../../src/app/client_games.ts";
import { GD_MAPS } from "../../../gamedata/game_data.ts";
import {
  cbufAddServerText,
  cbufAddText,
  cbufExecute,
  cmdExecuteString,
} from "../../../src/core/console/cmd.ts";
import { srcClient, srcCommand } from "../../../src/core/console/cmd_state.ts";
import { conSetAgentHook } from "../../../src/core/console/console.ts";
import { cl, clEntities, cls } from "../../../src/core/client/client.ts";
import { clDisconnect } from "../../../src/core/client/cl_main.ts";
import {
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
  svs,
} from "../../../src/core/server/server.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { host_state } from "../../../src/core/host/host_state.ts";
import { K_F11 } from "../../../src/platform/ports/input_port.ts";
import { keybindings } from "../../../src/core/keys/key_tables.ts";
import { COM_AddGameDirectory } from "../../../src/core/pak/pak.ts";
import { r_refdef, vpn } from "../../../src/core/draw/render.ts";
import { vectorCopy } from "../../../src/core/common/mathlib.ts";

// Host_Init runs once per process; the tests share this host and run in order
await headless_init(contentGame);
await headless_map(GD_MAPS.level);

const CONFIG_KEY = "quake_config";
const FILE_PREFIX = "icaro_file_";

/** Runs fn and a few frames, returning what the console printed */
function output(fn, frames = 0) {
  let out = "";
  conSetAgentHook((txt) => out += txt);
  try {
    fn();
    cbufExecute();
    for (let i = 0; i < frames; i++) headless_frame();
  } finally {
    conSetAgentHook(null);
  }
  return out;
}

/** A console line, with the frames a forwarded command's reply needs */
const run = (line, frames = 0) =>
  output(() => cbufAddText(line + "\n"), frames);

/** The same line stuffed by a remote server */
function stuffRemote(line) {
  const saved = cls.netcon;
  cls.netcon = { address: "wss://host.example/room" };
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
    out.push([key, localStorage.getItem(key)]);
  }
  return JSON.stringify(out.sort());
}

const player = () => svs.clients[0].edict.v;
const origin = () => Array.from(player().origin);

Deno.test("setpos moves the player in noclip (QS Host_SetPos_f)", () => {
  const v = player();
  assertJson(v.movetype, MOVETYPE_WALK, "walking at the start");

  const out = run("setpos 10 20 300", 4);
  assert(out.includes("noclip ON\n"), "noclip message: " + out);
  assertJson(v.movetype, MOVETYPE_NOCLIP, "movetype");
  assertJson(origin(), [10, 20, 300], "origin");
  assertJson(Array.from(v.velocity), [0, 0, 0], "velocity");

  run("setpos -16 8.5 280 10 90 0", 4);
  assertJson(origin(), [-16, 8.5, 280], "origin with angles");
  assertJson(Math.round(cl.viewangles[1]), 90, "fixangle turns the view");

  const usage = run("setpos 1 2", 4);
  assert(
    usage.includes(
      "usage:\n   setpos <x> <y> <z>\n" +
        "   setpos <x> <y> <z> <pitch> <yaw> <roll>\ncurrent values:\n" +
        "   -16 8 280 ",
    ),
    "usage: " + usage,
  );
  assertJson(origin(), [-16, 8.5, 280], "usage moves nothing");
});

Deno.test("noclip and fly take 0 and 1, as in QuakeSpasm", () => {
  const v = player();
  for (
    const [command, movetype, name] of [
      ["noclip", MOVETYPE_NOCLIP, "noclip"],
      ["fly", MOVETYPE_FLY, "flymode"],
    ]
  ) {
    // 1 twice leaves it on, where a toggle would turn it off
    run(command + " 1", 4);
    const again = run(command + " 1", 4);
    assert(again.includes(name + " ON\n"), command + " 1: " + again);
    assertJson(v.movetype, movetype, command + " 1");
    run(command + " 0", 4);
    const off = run(command + " 0", 4);
    assert(off.includes(name + " OFF\n"), command + " 0: " + off);
    assertJson(v.movetype, MOVETYPE_WALK, command + " 0");
    const usage = run(command + " 1 2", 4);
    assert(usage.includes(command + " [value] : toggle"), "usage: " + usage);
    assertJson(v.movetype, MOVETYPE_WALK, command + " 1 2");
  }
});

Deno.test("ping prints WinQuake's columns", () => {
  const out = run("ping", 4);
  assert(/\n {0,3}\d+ \S/.test(out) && !out.includes("\n  0 "), out);
  assert(/\n[ \d]{3}\d /.test(out), "four-wide time: " + out);
});

Deno.test("name keeps Quake's high characters and drops control ones", () => {
  const client = svs.clients[0];
  const { name } = client;
  const oldClient = host_state.host_client;
  try {
    // as the server runs a client's own command
    host_state.host_client = client;
    output(() =>
      cmdExecuteString(
        'name "\xd0\x01l\x7fa\u0100\xa0\x8d"',
        srcClient,
      )
    );
    assertJson(client.name, "\xd0la\xa0\x8d", "name");
  } finally {
    client.name = name;
    host_state.host_client = oldClient;
  }
});

Deno.test("setpos follows the cheat commands' deathmatch rule", () => {
  const before = origin();
  const old = qcvm.prGlobalStruct.deathmatch;
  const oldClient = host_state.host_client;
  const oldPlayer = host_state.sv_player;
  try {
    qcvm.prGlobalStruct.deathmatch = 1;
    // run it as the server does a client's command: a frame's QuakeC would
    // put deathmatch back
    host_state.host_client = svs.clients[0];
    host_state.sv_player = svs.clients[0].edict;
    const command = () => cmdExecuteString("setpos 1 2 300", srcClient);
    output(command);
    assertJson(origin(), before, "refused in deathmatch");
    qcvm.prGlobalStruct.deathmatch = 0;
    output(command);
    assertJson(origin(), [1, 2, 300], "allowed outside it");
  } finally {
    qcvm.prGlobalStruct.deathmatch = old;
    host_state.host_client = oldClient;
    host_state.sv_player = oldPlayer;
  }
});

Deno.test("viewpos prints the player's position and angles (QS CL_Viewpos_f)", () => {
  run("setpos 40 -24 320 5 45 0", 8);
  const o = clEntities[cl.viewentity].origin;
  const a = cl.viewangles;
  assertJson([o[0] | 0, o[1] | 0, o[2] | 0], [40, -24, 320], "client origin");
  assertJson(
    run("viewpos"),
    `Viewpos: (40 -24 320) ${a[0] | 0} ${a[1] | 0} ${a[2] | 0}\n`,
    "output",
  );
});

Deno.test("tracepos prints where the view hits a wall (QS CL_Tracepos_f)", () => {
  const origin = Array.from(r_refdef.vieworg);
  const forward = Array.from(vpn);
  try {
    run("setpos 40 -24 320 0 0 0", 8);
    vectorCopy(clEntities[cl.viewentity].origin, r_refdef.vieworg);
    vpn.set([0, 0, -1]);
    const down = /^Tracepos: \((-?\d+) (-?\d+) (-?\d+)\)\n$/.exec(
      run("tracepos"),
    );
    assert(down !== null, "hit");
    assertJson([+down[1], +down[2]], [40, -24], "straight down");
    assert(+down[3] < 320, "below the start");

    // a view origin in solid never sets C's endpos
    r_refdef.vieworg.set([100000, 100000, 100000]);
    assertJson(run("tracepos"), "Tracepos: trace didn't hit anything\n");
  } finally {
    r_refdef.vieworg.set(origin);
    vpn.set(forward);
  }
});

Deno.test("bindlist lists every binding and counts them (QS Key_Bindlist_f)", () => {
  const saved = keybindings.slice();
  try {
    run("unbindall");
    assertJson(run("bindlist"), "0 bindings\n", "none");
    run('bind F11 "echo hi"');
    run("bind a +left");
    assertJson(
      run("bindlist"),
      '   a "+left"\n   F11 "echo hi"\n2 bindings\n',
      "two",
    );
  } finally {
    for (let i = 0; i < 256; i++) keybindings[i] = saved[i];
  }
});

Deno.test("condump keeps the console text as condump.txt (QS Con_Dump_f)", () => {
  const key = FILE_PREFIX + "condump.txt";
  try {
    run("clear");
    run("echo condump marker");
    assertJson(
      run("condump"),
      "Dumped console text to condump.txt.\n",
      "output",
    );
    // leading blank lines skipped, trailing spaces (echo's) trimmed
    assertJson(localStorage.getItem(key), "condump marker\n", "text");
  } finally {
    localStorage.removeItem(key);
  }
});

Deno.test("writeconfig saves the config, and exec runs what it wrote", () => {
  const saved = localStorage.getItem(CONFIG_KEY);
  const binding = keybindings[K_F11];
  try {
    run('bind F11 "echo first"');
    assertJson(run("writeconfig"), "Wrote config.cfg.\n", "default name");
    assert(
      localStorage.getItem(CONFIG_KEY).includes('bind "F11" "echo first"\n'),
      "saved config",
    );

    // Ironwail adds .cfg
    assertJson(run("writeconfig MyKeys"), "Wrote MyKeys.cfg.\n", "named");
    const text = localStorage.getItem(FILE_PREFIX + "mykeys.cfg");
    assert(text.includes('bind "F11" "echo first"\n'), "named file");
    assert(text.includes('sensitivity "'), "archived cvars");

    run('bind F11 "echo second"');
    run("exec mykeys.cfg");
    assertJson(keybindings[K_F11], "echo first", "exec of the named file");

    run('bind F11 "echo second"');
    run("exec config.cfg");
    assertJson(keybindings[K_F11], "echo first", "exec of the config");

    // names match in any case
    run('bind F11 "echo upper"');
    run("writeconfig CONFIG");
    run('bind F11 "echo second"');
    run("exec CONFIG.cfg");
    assertJson(keybindings[K_F11], "echo upper", "exec of CONFIG.cfg");

    // a written file runs in place of the game's own (LibreQuake ships this)
    run('bind F11 "echo mine"');
    run("writeconfig default_fte");
    run('bind F11 "echo second"');
    run("exec default_fte.cfg");
    assertJson(keybindings[K_F11], "echo mine", "over the game's file");

    // the game's default.cfg is never replaced
    assertJson(
      run("writeconfig default"),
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
    keybindings[K_F11] = binding;
  }
});

Deno.test("a remote stuffcmd can't write a file or move the player", () => {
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

    const at = origin();
    output(() => stuffRemote("setpos 0 0 300"), 4);
    assertJson(origin(), at, "remote setpos refused");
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
    await COM_AddGameDirectory(root + "/MyMod");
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
    run("writeconfig");
    run("writeconfig MyKeys");
    assertJson(
      keys.map((key) => localStorage.getItem(key) !== null),
      [false, true, false, true],
      "written keys",
    );
    assertJson(
      run("writeconfig default"),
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
