// host/ and server/commands/save.ts: save, load and autoload, and the nomonsters guards
// (Ironwail host_cmd.c): save is refused while the current map was spawned with
// nomonsters, and load turns the cvar off so the loaded game keeps its
// monsters.

import { handPack } from "../../support/hand_pack.ts";
import type { Edict } from "../../../src/vm/edict_mem.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertThrows,
} from "../../support/assert.ts";
import { fakeGameClient } from "../../support/host_fakes.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { HostError } from "../../../src/util/host_error.ts";
import { svUser } from "../../../src/server/state.ts";
import { saveDecode, saveEncode } from "../../../src/platform/save_store.ts";
import "../../support/host_commands_client.ts";
import { exec, output, printed } from "../../support/host_commands.ts";

const argsModule = await import("../../../src/console/args.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const cvar = await import("../../../src/console/cvar.ts");
const cvar_ns = await import("../../../src/console/cvar.ts");
const { hostShutdownServer } = await import("../../../src/host/abort.ts");
const pr_edict = await import("../../../src/vm/edict.ts");
const pr_init = await import("../../../src/vm/progs_init.ts");
const pr_text = await import("../../../src/vm/edict_text.ts");
const edict_mem = await import("../../../src/vm/edict_mem.ts");
const pr_strings = await import("../../../src/vm/progs_strings.ts");
const server_init = await import("../../../src/server/server_init.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const { saveSetGameDir } = await import(
  "../../../src/platform/save_names.ts"
);
const { comAddPack, comFindFile } = await import(
  "../../../src/fs/game_files.ts"
);
const server = await import("../../../src/server/state.ts");
const { NetSocket } = await import("../../../src/net/socket.ts");
const rules = await import("../../../src/sim/rules_cvars.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const { svc_setangle } = await import("../../../src/games/shared/protocol.ts");
const { gameClientState } = await import("../../../src/host/game_client.ts");

// map and load run here as in a server realm: a client's own server is its
// Worker (tests/host/commands/level_test.ts has that refusal)
client.cls.state = client_host.ca_dedicated;

if (cvar.cvarFindVar("nomonsters") === null) {
  cvar.cvarRegisterVariable(pr_edict.nomonsters);
}

// A usable save of a map that isn't there: load goes on to fetch it
const USABLE_SAVE = saveEncode(
  ["5", "c", ...new Array(16).fill("0"), "1", "nowhere", "0", ""].join("\n"),
);

/** Puts a .sav file's text in a slot */
const putSave = (slot: string, text: string) =>
  localStorage.setItem("quake_save_" + slot, saveEncode(text));

// A hand-written 2021 rerelease (version 6) save of start: the game directory
// on the line after the version, a rerelease-only field (fired_weapon), a $
// string and a } inside a quoted value. Named .txt: .gitignore drops *.sav.
const KEX_SAVE = Deno.readTextFileSync(
  new URL("./fixtures/kex_v6_start_sav.txt", import.meta.url),
);

Deno.test("savegame: map strips .bsp, the comment has no newlines, a } in a string loads, and spawn sends v_angle", async () => {
  const oldState = client.cls.state;
  const store = new Map<string, string>();
  const oldNavStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  let persistCalls = 0;
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: {
      persisted() {
        return Promise.resolve(false);
      },
      persist() {
        persistCalls++;
        return Promise.resolve(true);
      },
    },
  });
  using _storage = stubGlobal("localStorage", {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  });
  /** What storage has under key, which must be there */
  const stored = (key: string): string => {
    const text = store.get(key);
    assertExists(text, key);
    return text;
  };
  const decoded = (key: string): string => {
    const text = saveDecode(stored(key));
    assertExists(text, key);
    return text;
  };

  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_init.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
      cmd.cmdExecuteString("map start.bsp", cmd_state.srcCommand);
    });
    assertEqual(server.sv.active, true, "map start.bsp ran");
    assertEqual(server.sv.name, "start", "sv.name");

    // a level name with a newline, and a } inside an edict's string
    client.cl.levelname = "two\nlines";
    const player = edict_mem.prEdictNum(1);
    player.v.netname = pr_text.edNewString("a } b");
    player.v.v_angle[0] = 30;
    player.v.v_angle[1] = 90;
    player.v.angles[0] = -10;
    player.v.angles[1] = 90;
    const before = server.sv.numEdicts;
    server.sv.lightstyles[200] = "azaz"; // past the 64 fixed lines

    assertEqual(persistCalls, 0, "no persist request before a save");
    output(() => cmd.cmdExecuteString("save t1", cmd_state.srcCommand));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested after the first save");
    const lines = stored("quake_save_t1").split("\n");
    assertEqual(lines[1].startsWith("two_lines"), true, "comment: " + lines[1]);
    assertEqual(lines[2].length > 0, true, "spawn parms on the next line");
    assertEqual(
      decoded("quake_save_t1").split("\n").includes(
        'sv.lightstyles 200 "azaz"',
      ),
      true,
      "a style past 63 in the extended block",
    );

    client.cl.levelname = "";
    output(() => cmd.cmdExecuteString("save t2", cmd_state.srcCommand));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested only once");
    assertEqual(
      stored("quake_save_t2").split("\n")[1].startsWith("start_"),
      true,
      "map name fallback",
    );

    // another game directory neither sees nor overwrites id1's slot
    const id1T1 = store.get("quake_save_t1");
    saveSetGameDir("hipnotic");
    const refused = output(() =>
      cmd.cmdExecuteString("load t1", cmd_state.srcCommand)
    );
    assertEqual(refused.includes("couldn't open"), true, refused);
    client.cl.levelname = "another mod";
    output(() => cmd.cmdExecuteString("save t1", cmd_state.srcCommand));
    assertEqual(store.get("quake_save_t1"), id1T1, "id1's slot");
    assertEqual(store.has("quake_save:hipnotic:t1"), true, "hipnotic's slot");
    saveSetGameDir(null);

    output(() => cmd.cmdExecuteString("load t1", cmd_state.srcCommand));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.numEdicts, before, "every edict loaded");
    assertEqual(server.sv.lightstyles[200], "azaz", "style 200 loaded");
    assertEqual(server.sv.lightstyles[70], null, "an unset style stays unset");
    assertEqual(
      pr_strings.prGetString(edict_mem.prEdictNum(1).v.netname),
      "a } b",
      "netname",
    );

    // a broken file is a hostError, not a sysError
    store.set(
      "quake_save_bad",
      saveEncode(
        decoded("quake_save_t1").replace(/\n\{\n/, "\nx\n"),
      ),
    );
    output(() =>
      assertThrows(
        () => cmd.cmdExecuteString("load bad", cmd_state.srcCommand),
        /^Host_Error: First token isn't a brace/,
        "bad file",
      )
    );

    // spawn after a load sends the view angles, not the model's
    output(() => cmd.cmdExecuteString("load t1", cmd_state.srcCommand));
    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = edict_mem.prEdictNum(1);
    c.netconnection = Object.assign(new NetSocket(), { connecttime: 0 });
    svUser.svPlayer = c.edict;
    c.signon.stage = 1; // prespawn taken
    cmd.cmdExecuteString("spawn", cmd_state.srcClient, { client: c });
    const bytes = Array.from(c.message.data.subarray(0, c.message.cursize))
      .join(",");
    const want = [svc_setangle, 85, 21, 0, 64, 0, 0].join(","); // 30 and 90 degrees
    assertEqual(bytes.includes(want), true, "svc_setangle from v_angle");
  } finally {
    saveSetGameDir(null);
    hostShutdownServer(false);
    client.cls.state = oldState;
    if (oldNavStorage === undefined) {
      Reflect.deleteProperty(navigator, "storage");
    } else {
      Object.defineProperty(navigator, "storage", oldNavStorage);
    }
  }
});

Deno.test("load refuses a save whose missing map has an unsafe name, before any fetch", () => {
  const parms = new Array(16).fill("0").join("\n");
  const save = (map: string) =>
    ["5", "comment", parms, "1", map, "0", ""].join("\n");
  try {
    putSave("evil", save("../../evil?x=1"));
    const out = exec("load evil\n");
    assertEqual(
      out.includes("Savegame has a bad map name: ../../evil?x=1\n"),
      true,
      out,
    );
    assertEqual(out.includes("Fetching"), false, "no fetch: " + out);
  } finally {
    localStorage.removeItem("quake_save_evil");
  }
});

Deno.test("load says it couldn't open a slot that doesn't decode", () => {
  const oldClient = gameClientState.client;
  let plaquesDown = 0;
  gameClientState.client = fakeGameClient({
    endLoadingPlaque: () => plaquesDown++,
  });
  try {
    localStorage.setItem("quake_save_bent", "5\ncomment\n0\n\u7fff\u7fff");
    const out = exec("load bent\n");
    assertEqual(out.includes("ERROR: couldn't open."), true, out);
    assertEqual(plaquesDown, 1, "the plaque a menu put up is down");
  } finally {
    gameClientState.client = oldClient;
    localStorage.removeItem("quake_save_bent");
  }
});

Deno.test("load reads a 2021 rerelease version 6 save, in LF or CRLF", async () => {
  const oldState = client.cls.state;
  const oldSkill = rules.skill.value;
  cvar_ns.cvarRegisterVariable(rules.skill); // hostInit's, so load can set it
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_init.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
    });
    for (
      const [label, text] of [
        ["LF", KEX_SAVE.replace('"serverflags" "0"', '"serverflags" "3"')],
        [
          "CRLF",
          KEX_SAVE.replace('"serverflags" "0"', '"serverflags" "3"')
            .replaceAll("\n", "\r\n"),
        ],
      ]
    ) {
      putSave("kex", text);
      server.sv.loadgame = false;
      server.svs.serverflags = 0; // the game before's
      const out = exec("load kex kex\n");
      assertEqual(out.includes("Savegame is version"), false, label + out);
      assertEqual(server.sv.active, true, label + ": map spawned");
      assertEqual(server.sv.loadgame, true, label + ": loaded");
      assertEqual(server.sv.name, "start", label + ": map name");
      assertEqual(server.sv.time, 12.5, label + ": time");
      assertEqual(
        server.svs.serverflags,
        3,
        label + ": the runes a restart keeps",
      );
      assertEqual(server.sv.numEdicts, 2, label + ": world and player");
      assertEqual(rules.skill.value, 2, label + ": skill");
      assertEqual(
        server.sv.lightstyles[1],
        "mmnmmommommnonmmonqnmmo",
        label + ": light style",
      );
      assertEqual(
        pr_strings.prGetString(edict_mem.prEdictNum(1).v.netname),
        "kex } player",
        label + ": netname",
      );
      assertEqual(
        edict_mem.prEdictNum(1).v.v_angle[0],
        10,
        label + ": v_angle",
      );
      assertEqual(
        server.svs.clients[0].spawnParms[2],
        4353,
        label + ": spawn parms after the game line",
      );
    }
  } finally {
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
    client.cls.state = oldState;
    cvar_ns.cvarSetValue("skill", oldSkill);
  }
});

Deno.test("load refuses a version 6 save of another game, and a wrong version under kex", () => {
  const oldClient = gameClientState.client;
  gameClientState.client = fakeGameClient({ endLoadingPlaque() {} });
  const kex = (game: string) =>
    KEX_SAVE.replace(/^6\nid1\n/, "6\n" + game + "\n");
  try {
    putSave("kex", kex("mg1"));
    assertEqual(
      exec("load kex\n").includes(
        'Savegame is for game "mg1": switch with "game mg1", then load it\n',
      ),
      true,
      "another game",
    );
    putSave("kex", kex("../x"));
    assertEqual(
      exec("load kex\n").includes('ERROR: mod "../x" is not installed.\n'),
      true,
      "a name that can't be a game directory",
    );
    putSave("kex", kex("ID1"));
    assertEqual(
      exec("load kex\n").includes("Savegame is for game"),
      false,
      "id1 in any case is the running game",
    );
    // a wrong version is refused, and the running game goes on
    putSave("kex", KEX_SAVE.replace(/^6/, "7"));
    assertEqual(
      exec("load kex\n").includes("ERROR: Savegame is version 7, not 5\n"),
      true,
      "version 7",
    );
    putSave("kex", KEX_SAVE.replace(/^6\nid1/, "5"));
    assertEqual(
      exec("load kex kex\n").includes(
        "ERROR: Savegame is version 5, not 6\n",
      ),
      true,
      "version 5 under kex",
    );
  } finally {
    gameClientState.client = oldClient;
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
  }
});

Deno.test("a load that is refused leaves the running game as it was, and ends the plaque", () => {
  const oldClient = gameClientState.client;
  const oldDemonum = client.cls.demonum;
  const oldSkill = rules.skill.value;
  const registered = [];
  for (const v of [rules.deathmatch, rules.coop, rules.teamplay]) {
    if (cvar.cvarFindVar(v.name) === null) {
      cvar.cvarRegisterVariable(v);
      registered.push(v);
    }
  }
  const parms = new Array(16).fill("0").join("\n");
  const save = (version: number, map: string) =>
    [version, "comment", parms, "1", map, "0", ""].join("\n");
  let plaquesDown = 0;
  gameClientState.client = fakeGameClient({
    endLoadingPlaque: () => plaquesDown++,
  });
  try {
    cvar.cvarSetValue("nomonsters", 1);
    cvar.cvarSetValue("deathmatch", 1);
    cvar.cvarSetValue("coop", 1);
    cvar.cvarSetValue("teamplay", 1);
    client.cls.demonum = 3;
    localStorage.setItem("quake_save_bent", "5\ncomment\n0\n\u7fff\u7fff");
    putSave("old", save(4, "start"));
    putSave("evil", save(5, "../../evil?x=1").replace("\n1\n", "\n3\n"));
    cvar_ns.cvarRegisterVariable(rules.skill);
    cvar.cvarSetValue("skill", 1);
    for (const slot of ["bent", "old", "evil", "gone"]) {
      const out = exec("load " + slot + "\n");
      assertEqual(out.includes("Warning"), false, slot + ": " + out);
      assertEqual(pr_edict.nomonsters.value, 1, slot + ": nomonsters");
      for (const name of ["deathmatch", "coop", "teamplay"]) {
        assertEqual(cvar.cvarVariableValue(name), 1, slot + ": " + name);
      }
      assertEqual(client.cls.demonum, 3, slot + ": the demo loop");
      assertEqual(rules.skill.value, 1, slot + ": skill");
    }
    assertEqual(plaquesDown, 4, "the plaque is down after each");
    assertEqual(
      exec("load old\n").includes("ERROR: Savegame is version 4, not 5\n"),
      true,
      "says why",
    );
  } finally {
    gameClientState.client = oldClient;
    client.cls.demonum = oldDemonum;
    cvar.cvarSetValue("skill", oldSkill);
    for (const name of ["nomonsters", "deathmatch", "coop", "teamplay"]) {
      cvar.cvarSetValue(name, 0);
    }
    for (const slot of ["bent", "old", "evil"]) {
      localStorage.removeItem("quake_save_" + slot);
    }
  }
});

Deno.test("an autoload of a save of the wrong version prints an error and forgets the save", () => {
  try {
    putSave("kex", KEX_SAVE.replace(/^6/, "7"));
    server.sv.autoloading = true;
    server.sv.lastsave = "kex";
    printed.length = 0;
    cmd.cmdExecuteString("load kex", cmd_state.srcCommand);
    assertEqual(
      printed.join("").includes("ERROR: Savegame is version 7, not 5\n"),
      true,
      printed.join(""),
    );
    assertEqual(server.sv.lastsave, "", "invalidated");
  } finally {
    server.sv.autoloading = false;
    server.sv.lastsave = "";
    localStorage.removeItem("quake_save_kex");
  }
});

Deno.test("load clears the world, and clears and unlinks the map's edicts past the save's last one (Ironwail)", async () => {
  const oldState = client.cls.state;
  const oldSkill = rules.skill.value;
  cvar_ns.cvarRegisterVariable(rules.skill);
  const linked = (e: Edict) => e.area.prev !== null && e.area.prev !== e.area;
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_init.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    // control: the load spawns the same map, which has more edicts than the
    // save's two, some of them linked
    const mapEdicts = server.sv.numEdicts;
    const leftovers = () => {
      assertExists(server.sv.edicts);
      return server.sv.edicts.slice(2, mapEdicts);
    };
    assert(mapEdicts > 2, "start spawns more than the save's edicts");
    assert(leftovers().some(linked), "some are linked");
    assertEqual(edict_mem.prEdictNum(0).v.solid, 4, "world solid (SOLID_BSP)");

    // a world that saved no solid, which only a cleared world keeps
    putSave("kex", KEX_SAVE.replace('"solid" "4"\n', ""));
    output(() => cmd.cmdExecuteString("load kex kex", cmd_state.srcCommand));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.numEdicts, 2, "world and player");
    assertEqual(edict_mem.prEdictNum(0).v.solid, 0, "world cleared");
    assertEqual(
      pr_strings.prGetString(edict_mem.prEdictNum(0).v.classname),
      "worldspawn",
      "world parsed",
    );
    assertEqual(leftovers().length, mapEdicts - 2, "the same map spawned");
    for (const e of leftovers()) {
      assertEqual(linked(e), false, "edict " + e.index + " unlinked");
      assertEqual(e.v.classname, 0, "edict " + e.index + " cleared");
      assertEqual(e.v.solid, 0, "edict " + e.index + " solid");
    }

    // and one taken from past them again is zeroed whole, as Ironwail's
    // ED_Alloc does: what the map left outside its fields goes too
    const [left] = leftovers();
    left.baseline.modelindex = 5;
    left.baseline.origin[0] = 64;
    left.alpha = 3;
    left.sendinterval = true;
    const e = pr_edict.edAlloc();
    assertEqual(e, left, "the first leftover");
    assertEqual(e.baseline.modelindex, 0, "baseline model");
    assertEqual(e.baseline.origin[0], 0, "baseline origin");
    assertEqual(e.alpha, 0, "alpha");
    assertEqual(e.sendinterval, false, "sendinterval");

    // an empty block is a free edict
    putSave("kex", KEX_SAVE + "{\n}\n");
    output(() => cmd.cmdExecuteString("load kex kex", cmd_state.srcCommand));
    assertEqual(server.sv.numEdicts, 3, "world, player and the empty one");
    assertEqual(server.sv.edicts?.[2].free, true, "the empty block is free");

    // a damaged save whose block names a file that is no model is an error at
    // the console (Host_Error), not one that ends the program (Sys_Error)
    putSave(
      "kex",
      KEX_SAVE + "/*\n// QuakeSpasm extended savegame\n" +
        'sv.model_precache 9 "progs.dat"\n*/\n',
    );
    let error: unknown = null;
    output(() => {
      try {
        cmd.cmdExecuteString("load kex kex", cmd_state.srcCommand);
      } catch (e) {
        error = e;
      }
    });
    assert(error instanceof HostError, "a Host_Error: " + error);
  } finally {
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
    client.cls.state = oldState;
    cvar_ns.cvarSetValue("skill", oldSkill);
  }
});

/**
 * Spawns next, then loads KEX_SAVE, made one of next, with `count` edicts: its
 * world and player, then info_nulls. Calls check with the map's edict count and the edicts its
 * spawn freed. `unspawnable` adds an entity with no spawn function to the
 * map, which its spawn frees ("No spawn function"), as a real map's spawn
 * frees what the skill or deathmatch inhibits.
 */
async function loadOverNext(
  count: (mapEdicts: number) => number,
  check: (mapEdicts: number, freed: number[]) => void,
  { unspawnable = false } = {},
): Promise<void> {
  let dropEnts = () => {};
  const oldState = client.cls.state;
  const oldSkill = rules.skill.value;
  cvar_ns.cvarRegisterVariable(rules.skill);
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_init.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
      cmd.cmdExecuteString("map next", cmd_state.srcCommand);
      if (unspawnable) {
        // a .ent with one entity more, which each load of the map reads
        const entities = server.sv.worldmodel?.entities;
        assertExists(entities);
        const ents = new TextEncoder().encode(
          entities +
            '{\n"classname" "no_such_spawn"\n}\n',
        );
        const pack = handPack({
          files: [{
            name: "maps/next.ent",
            filepos: 0,
            filelen: ents.length,
          }],
          data: ents.buffer,
        });
        comAddPack(pack);
        dropEnts = () => {
          pack.files = [];
          assertEqual(comFindFile("maps/next.ent"), null, "the .ent is gone");
        };
        cmd.cmdExecuteString("map next", cmd_state.srcCommand);
      }
    });
    const mapEdicts = server.sv.numEdicts;
    const { edicts } = server.sv;
    assertExists(edicts);
    const freed: number[] = [];
    for (let i = 2; i < mapEdicts; i++) {
      if (edicts[i].free) freed.push(i);
    }
    const extra = '{\n"classname" "info_null"\n"origin" "0 0 0"\n}\n';
    putSave(
      "kex",
      KEX_SAVE.replace("\nstart\n", "\nnext\n") +
        extra.repeat(count(mapEdicts) - 2),
    );
    output(() => cmd.cmdExecuteString("load kex kex", cmd_state.srcCommand));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.numEdicts, count(mapEdicts), "the save's edicts");
    check(mapEdicts, freed);
  } finally {
    dropEnts();
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
    client.cls.state = oldState;
    cvar_ns.cvarSetValue("skill", oldSkill);
  }
}

// no loaded edict is left free, so the next edAlloc appends
Deno.test("load of a save with more edicts than the map leaves none free, and the next ED_Alloc appends", async () => {
  await loadOverNext((mapEdicts) => mapEdicts + 3, (mapEdicts) => {
    assertEqual(pr_edict.edAlloc().index, mapEdicts + 3, "the next ED_Alloc");
  });
});

// a loaded entity there isn't handed out again
Deno.test("load of a save that fills a slot the map's spawn freed takes it", async () => {
  await loadOverNext((mapEdicts) => mapEdicts, (mapEdicts, freed) => {
    assert(freed.length > 0, "next's spawn frees an edict");
    assert(
      server.sv.worldmodel?.entities?.includes("no_such_spawn"),
      "and so does the load's",
    );
    for (const i of freed) {
      assertEqual(server.sv.edicts?.[i].free, false, "slot " + i + " loaded");
    }
    assertEqual(pr_edict.edAlloc().index, mapEdicts, "the next ED_Alloc");
  }, { unspawnable: true });
});

Deno.test("load takes a version 6 save of the running game directories, joined by ;", async () => {
  const argv = comArgsState.comArgv;
  const { quakeContent } = await import("../../../src/games/quake/content.ts");
  // an unsafe map name stops the load just after the header
  const save = (game: string) =>
    KEX_SAVE.replace(/^6\nid1\n/, "6\n" + game + "\n")
      .replace("\nstart\n", "\n../evil\n");
  const passes = (game: string) => {
    putSave("kex", save(game));
    const out = exec("load kex\n");
    if (out.includes("Savegame has a bad map name: ../evil\n")) return true;
    assertEqual(
      out.includes('Savegame is for game "' + game + '"'),
      true,
      game + ": " + out,
    );
    return false;
  };
  try {
    argsModule.comSetContent(quakeContent); // its mission packs
    argsModule.comInitArgv(["quake", "-game", "mg1"]);
    assertEqual(passes("mg1"), true, "mg1 running");
    assertEqual(passes("id1"), false, "id1 under mg1");
    argsModule.comInitArgv(["quake", "-hipnotic", "-game", "quoth"]);
    assertEqual(passes("hipnotic;quoth"), true, "a mission pack and a mod");
    assertEqual(passes("quoth"), false, "the mod alone");
  } finally {
    localStorage.removeItem("quake_save_kex");
    argsModule.comSetContent(null);
    argsModule.comInitArgv(argv ?? []);
  }
});

Deno.test("save is refused while the map was spawned with nomonsters", () => {
  const oldActive = server.sv.active;
  const oldNomonsters = server.sv.nomonsters;
  try {
    server.sv.active = true;
    server.sv.nomonsters = true;
    assertEqual(
      output(() => cmd.cmdExecuteString("save t1", cmd_state.srcCommand)),
      'Can\'t save when using "nomonsters".\n',
      "refused",
    );
  } finally {
    server.sv.active = oldActive;
    server.sv.nomonsters = oldNomonsters;
  }
});

Deno.test("load turns nomonsters off before loading", () => {
  const oldDemonum = client.cls.demonum;
  using _storage = stubGlobal("localStorage", { getItem: () => USABLE_SAVE });
  try {
    cvar.cvarSetValue("nomonsters", 1);
    const text = output(() =>
      cmd.cmdExecuteString("load missing", cmd_state.srcCommand)
    );
    assertEqual(
      text.includes('\x02Warning: "nomonsters" disabled automatically.\n'),
      true,
      "warning: " + text,
    );
    assertEqual(pr_edict.nomonsters.value, 0, "cvar reset");

    // no warning when it is already off
    const again = output(() =>
      cmd.cmdExecuteString("load missing", cmd_state.srcCommand)
    );
    assertEqual(again.includes("nomonsters"), false, "no warning: " + again);
  } finally {
    cvar.cvarSetValue("nomonsters", 0);
    client.cls.demonum = oldDemonum;
  }
});

Deno.test("load resets deathmatch, coop and teamplay, as a single-player game", () => {
  const oldDemonum = client.cls.demonum;
  const registered = [];
  for (const v of [rules.deathmatch, rules.coop, rules.teamplay]) {
    if (cvar.cvarFindVar(v.name) === null) {
      cvar.cvarRegisterVariable(v);
      registered.push(v);
    }
  }
  using _storage = stubGlobal("localStorage", { getItem: () => USABLE_SAVE });
  try {
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      cvar.cvarSetValue(name, 1);
    }
    output(() => cmd.cmdExecuteString("load missing", cmd_state.srcCommand));
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      assertEqual(cvar.cvarVariableValue(name), 0, name + " reset");
    }
  } finally {
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      cvar.cvarSetValue(name, 0);
    }
    client.cls.demonum = oldDemonum;
  }
});
