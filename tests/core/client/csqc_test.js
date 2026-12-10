// CSQC's HUD set (cl_csqc.ts, after Ironwail): load and unload, the gates in
// sbar.ts and gl_screen_hud.ts, and what a program may do on a server that
// isn't the player's own (docs/design/csqc-design-2026-12.md). The programs are
// built by synthetic_progs.js; the engine runs headless.

import { assert, assertEqual } from "../../support/assert.js";
import { headless_init, headless_map } from "../../../src/app/headless_host.ts";
import { contentGame } from "../../../src/app/client_games.ts";
import { GD_BASE_MAPS } from "../../../gamedata/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.js";
import { parm, ProgsWriter } from "../../support/synthetic_progs.js";
import { TC_BindClient } from "../../support/client_bind.js";
import {
  CL_CanDrawCSQCHud,
  CL_CanDrawCSQCScores,
  CL_DrawCSQCHud,
  CL_HasCSQCHud,
  CL_LoadCSProgs,
  CL_LoadCSProgsFrom,
  cl_nocsqc,
  CL_ShutdownCSProgs,
} from "../../../src/core/client/cl_csqc.ts";
import { cl, cls } from "../../../src/core/client/client.ts";
import { cl_state } from "../../../src/core/client/cl_state.ts";
import {
  CL_ClearStuffText,
  CL_ParseStuffText,
} from "../../../src/core/client/cl_parse.ts";
import {
  Cbuf_Execute,
  Cmd_ExecuteString,
  Cmd_FindCommand,
  src_command,
} from "../../../src/core/console/cmd.ts";
import { cmd_state } from "../../../src/core/console/cmd_state.ts";
import {
  Cvar_FindVar,
  Cvar_RestoreServerChanges,
  Cvar_Set,
} from "../../../src/core/console/cvar.ts";
import { Con_SetAgentHook } from "../../../src/core/console/console.ts";
import { COM_AddVirtualFile } from "../../../src/core/pak/pak.ts";
import { pr_checkextension } from "../../../src/core/progs/pr_builtins.ts";
import { cl_qcvm, qcvm, sv_qcvm } from "../../../src/core/progs/progs_state.ts";
import { PROGHEADER_CRC } from "../../../src/core/server/progdefs.ts";
import { K_F11, K_F12 } from "../../../src/platform/ports/input_port.ts";
import { key_menu } from "../../../src/core/keys/keys.ts";
import { keybindings } from "../../../src/core/keys/key_tables.ts";
import { key_state } from "../../../src/core/keys/key_state.ts";
import {
  ev_function,
  OFS_RETURN,
  OP_ADD_F,
  OP_CALL0,
  OP_DONE,
  OP_STORE_F,
  OP_STORE_S,
} from "../../../src/core/progs/pr_comp.ts";
import {
  Sbar_Draw,
  Sbar_GetFootprint,
  Sbar_IntermissionOverlay,
} from "../../../src/games/quake/sbar.ts";
import {
  SCR_HudLayoutChanged,
  SCR_HudLines,
} from "../../../src/games/quake/gl_screen_hud.ts";
import { sbar_state } from "../../../src/games/quake/sbar_state.ts";
import { STAT_HEALTH } from "../../../src/games/quake/quakedef.ts";

// Host_Init runs once per process; the tests share this host and run in order
await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
await headless_map(GD_BASE_MAPS.hub);
globalThis.window ??= { devicePixelRatio: 1 };

// builtin numbers the programs use; 999 is PF_Fixme
const BUILTINS = {
  etos: 65,
  break: 6,
  cvar: 45,
  localcmd: 46,
  cvar_set: 72,
  registercommand: 352,
  fixme: 999,
};

const COUNTERS = ["n_init", "n_hud", "n_scores", "n_shutdown", "result"];

/**
 * A program with the given CSQC functions, each a list of builtin calls
 * [ name, ...stringArgs ]. Each function counts its runs in a global; "result"
 * holds the last call's return.
 */
function program(functions, { crc = PROGHEADER_CRC } = {}) {
  const w = new ProgsWriter();
  const ofs = {};
  for (const name of COUNTERS) ofs[name] = w.global(name, 2);
  const one = w.float(1);
  const builtins = {};
  const counter = {
    CSQC_Init: "n_init",
    CSQC_DrawHud: "n_hud",
    CSQC_DrawScores: "n_scores",
    CSQC_Shutdown: "n_shutdown",
  };

  for (const [fname, calls] of Object.entries(functions)) {
    const body = [[OP_ADD_F, ofs[counter[fname]], one, ofs[counter[fname]]]];
    for (const [name, ...args] of calls) {
      builtins[name] ??= w.builtin(name, BUILTINS[name]);
      args.forEach((arg, i) => {
        // a number is passed as its int bits (an edict reference)
        const from = typeof arg === "number" ?
          w.int(arg) :
          w.stringConstant(arg);
        body.push([OP_STORE_S, from, parm(i)]);
      });
      body.push([OP_CALL0 + args.length, builtins[name]]);
      body.push([OP_STORE_F, OFS_RETURN, ofs.result]);
    }
    body.push([OP_DONE]);
    w.function(fname, {}, () => body);
  }

  return { data: w.build({ crc }), ofs };
}

/** Loads a program as csprogs.dat; returns the reader of its globals */
function load(functions) {
  const p = program(functions);
  assert(
    CL_LoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
    "the program didn't load",
  );
  return (name) => cl_qcvm.pr_globals_float[p.ofs[name]];
}

// Runs fn with the client on a remote connection (any socket but loopback).
// Nothing here runs a frame, so the fake socket is never used.
function asRemote(fn) {
  const saved = cls.netcon;
  cls.netcon = { address: "wss://host.example/room" };
  try {
    return fn();
  } finally {
    cls.netcon = saved;
  }
}

/** The console text of fn, refusals included */
function captured(fn) {
  const lines = [];
  Cmd_ExecuteString("developer 1", src_command);
  Con_SetAgentHook((txt) => lines.push(txt));
  try {
    fn();
  } finally {
    Con_SetAgentHook(null);
    Cmd_ExecuteString("developer 0", src_command);
  }
  return lines.join("");
}

/**
 * Loads a program whose CSQC_Init makes calls, and runs the command buffer,
 * all remote or not. Returns the console text and the bytes forwarded to the
 * server.
 */
function runInit(calls, remote) {
  const before = cls.message.cursize;
  let forwarded = "";
  const run = () =>
    captured(() => {
      load({ CSQC_Init: calls, CSQC_DrawHud: [] });
      Cbuf_Execute();
    });
  try {
    const out = remote ? asRemote(run) : run();
    for (let i = before; i < cls.message.cursize; i++) {
      forwarded += String.fromCharCode(cls.message.data[i]);
    }
    return { out, forwarded };
  } finally {
    cls.message.cursize = before;
    CL_ShutdownCSProgs();
  }
}

// What the engine's HUD draws, by call
const engineDraws = [];
TC_BindClient({
  Draw_Character: () => engineDraws.push("char"),
  Draw_CachePic: (name) => {
    engineDraws.push(name);
    return null;
  },
});

/** fn with the player dead, so the classic HUD draws the solo scoreboard */
function withHud({ health = 0, gametype = 0 }, fn) {
  const saved = [cl.stats[STAT_HEALTH], cl.gametype];
  cl.stats[STAT_HEALTH] = health;
  cl.gametype = gametype;
  engineDraws.length = 0;
  try {
    fn();
  } finally {
    [cl.stats[STAT_HEALTH], cl.gametype] = saved;
  }
}

Deno.test("csqc: Sbar_Draw is the program's with one, the engine's without", () => {
  withHud({}, () => Sbar_Draw());
  assert(engineDraws.includes("char"), "the classic HUD didn't draw");

  const g = load({ CSQC_DrawHud: [], CSQC_DrawScores: [] });
  try {
    withHud({}, () => Sbar_Draw());
    assertEqual(g("n_hud"), 1, "CSQC_DrawHud runs");
    assertEqual(g("n_scores"), 1, "CSQC_DrawScores runs");
    assertEqual(engineDraws.length, 0, "engine draws");
    assert(qcvm === sv_qcvm, "the server's VM wasn't restored");

    key_state.key_dest = key_menu;
    try {
      withHud({}, () => Sbar_Draw());
    } finally {
      key_state.key_dest = 0;
    }
    assertEqual(g("n_hud"), 2, "CSQC_DrawHud under a menu");
    assertEqual(g("n_scores"), 1, "no CSQC_DrawScores under a menu");

    // no call while the server's progs run
    sv_qcvm.pr_depth = 1;
    try {
      assert(CL_CanDrawCSQCHud() === false, "callable inside server QC");
      assert(CL_CanDrawCSQCScores() === false, "callable inside server QC");
    } finally {
      sv_qcvm.pr_depth = 0;
    }
  } finally {
    CL_ShutdownCSProgs();
  }
});

Deno.test("csqc: without CSQC_DrawScores the engine draws deathmatch scores", () => {
  const g = load({ CSQC_DrawHud: [] });
  try {
    withHud({ gametype: 1 }, () => Sbar_Draw());
    assertEqual(g("n_hud"), 1, "CSQC_DrawHud runs");
    assert(
      engineDraws.includes("gfx/ranking.lmp"),
      "no scores: " + engineDraws,
    );

    withHud({ gametype: 1, health: 100 }, () => Sbar_Draw());
    assertEqual(engineDraws.length, 0, "scores while alive");
  } finally {
    CL_ShutdownCSProgs();
  }
});

Deno.test("csqc: the intermission is CSQC_DrawScores' only if there is one", () => {
  withHud({}, () => Sbar_IntermissionOverlay());
  assert(engineDraws.includes("gfx/complete.lmp"), "no engine intermission");

  load({ CSQC_DrawHud: [] });
  try {
    withHud({}, () => Sbar_IntermissionOverlay());
    assert(engineDraws.includes("gfx/complete.lmp"), "no engine intermission");
  } finally {
    CL_ShutdownCSProgs();
  }

  const g = load({ CSQC_DrawHud: [], CSQC_DrawScores: [] });
  try {
    withHud({}, () => Sbar_IntermissionOverlay());
    assertEqual(g("n_scores"), 1, "CSQC_DrawScores runs");
    assertEqual(engineDraws.length, 0, "engine draws");
  } finally {
    CL_ShutdownCSProgs();
  }
});

Deno.test("csqc: the view is full height and the footprint empty with a HUD", () => {
  const footprint = () => Sbar_GetFootprint().filter((r) => r.w > 0).length;
  SCR_HudLines(100, 1);
  const lines = sbar_state.sb_lines;
  assert(lines > 0, "no status bar lines without a program");
  withHud({ health: 100 }, () => assert(footprint() > 0, "no footprint"));
  SCR_HudLayoutChanged();

  load({ CSQC_DrawHud: [] });
  try {
    assert(SCR_HudLayoutChanged(), "loading didn't change the layout");
    assert(SCR_HudLayoutChanged() === false, "changed twice");
    SCR_HudLines(100, 1);
    assertEqual(sbar_state.sb_lines, 0, "status bar lines");
    withHud({ health: 100 }, () => assertEqual(footprint(), 0, "footprint"));
  } finally {
    CL_ShutdownCSProgs();
  }
  assert(SCR_HudLayoutChanged(), "unloading didn't change the layout");
  SCR_HudLines(100, 1);
  assertEqual(sbar_state.sb_lines, lines, "status bar lines after unload");
});

Deno.test("csqc: shutdown runs once and unloads", () => {
  const g = load({ CSQC_DrawHud: [], CSQC_Shutdown: [] });
  assertEqual(g("n_shutdown"), 0, "shutdown early");
  // the program's globals, still readable once the VM lets go of them; the
  // counters have the same offsets in every program
  const globals = cl_qcvm.pr_globals_float;
  const ran = () => globals[program({}).ofs.n_shutdown];
  CL_ShutdownCSProgs();
  assertEqual(ran(), 1, "CSQC_Shutdown ran");
  assert(cl_qcvm.progs === null && CL_HasCSQCHud() === false, "still loaded");
  CL_ShutdownCSProgs(); // safe with none
  assertEqual(ran(), 1, "CSQC_Shutdown ran once");
});

Deno.test("csqc: which file loads", () => {
  const hud = program({ CSQC_DrawHud: [] }).data;
  const scores = program({ CSQC_DrawScores: [] }).data;
  const neither = program({ CSQC_Init: [] }).data;
  const badCrc = program({ CSQC_DrawHud: [] }, { crc: 22390 }).data;
  const tried = (files) => {
    const read = [];
    const loaded = CL_LoadCSProgsFrom((f) => {
      read.push(f);
      return files[f] ?? null;
    });
    assertEqual(loaded, CL_HasCSQCHud(), "return value");
    CL_ShutdownCSProgs();
    assert(cl_qcvm.progs === null, "left loaded");
    return `${loaded} ${read.join(" ")}`;
  };

  assertEqual(tried({ "csprogs.dat": hud }), "true csprogs.dat", "csprogs");
  const both = "csprogs.dat progs.dat";
  assertEqual(tried({ "progs.dat": hud }), "true " + both, "progs");
  assertEqual(
    tried({ "csprogs.dat": neither, "progs.dat": hud }),
    "true " + both,
    "csprogs without draw functions",
  );
  assertEqual(
    tried({ "csprogs.dat": scores, "progs.dat": hud }),
    "false csprogs.dat",
    "no CSQC_DrawHud",
  );
  assertEqual(tried({ "progs.dat": scores }), "false " + both, "scores only");
  assertEqual(tried({ "csprogs.dat": badCrc }), "false " + both, "bad crc");
});

Deno.test("csqc trust: localcmd on the player's own server runs as typed", () => {
  try {
    runInit([["localcmd", 'bind F12 "impulse 9"\n']], false);
    assertEqual(keybindings[K_F12], "impulse 9", "local bind");
  } finally {
    Cmd_ExecuteString("unbind F12", src_command);
  }
});

Deno.test("csqc trust: a remote server's localcmd is filtered, cmd allowed", () => {
  const binding = keybindings[K_F11];
  const refused = runInit([["localcmd", 'bind F11 "quit"\n']], true);
  assert(refused.out.includes("Server tried to bind"), refused.out);

  for (
    const [text, sent] of [
      ["cmd say hi\n", "say hi"],
      ["bf;bind F11 quit\n", ""],
      ["cmd say a;bind F11 quit\n", "say a"],
      ['cmd say "a;bind F11 quit"\n', "a;bind F11 quit"],
      ["CMD say b;cmd say c\n", "say c"],
    ]
  ) {
    const r = runInit([["localcmd", text]], true);
    assert(r.forwarded.includes(sent), `${text}: forwarded ${r.forwarded}`);
    assertEqual(r.forwarded === "", sent === "", text + " forwarded");
    assertEqual(keybindings[K_F11], binding, text + " rebound F11");
  }

  // a server's stuffcmd still may not use cmd, whatever it begins with
  const before = cls.message.cursize;
  asRemote(() => {
    CL_ClearStuffText();
    const out = captured(() => {
      CL_ParseStuffText("cmd say x\n\x02cmd say y\nbf;\x02cmd say z\n");
      Cbuf_Execute();
    });
    assert(out.includes("Server tried to"), out);
  });
  assertEqual(cls.message.cursize, before, "stuffed cmd was forwarded");
});

Deno.test("csqc trust: a remote server's localcmd runs whole lines only", () => {
  const half = runInit([["localcmd", "cmd say ha"]], true);
  assertEqual(half.forwarded, "", "an unfinished line ran");
  // dropped at unload, not joined to the next program's
  const next = runInit([["localcmd", "lf\n"]], true);
  assertEqual(next.forwarded, "", "a fragment outlived its program");

  const whole = runInit(
    [["localcmd", "cmd say ha"], ["localcmd", "lf\n"]],
    true,
  );
  assert(whole.forwarded.includes("say half"), whole.forwarded);
});

Deno.test("csqc trust: local at load and at the call, or untrusted", () => {
  const binding = keybindings[K_F11];
  const calls = [["localcmd", "bind F11 quit\n"]];
  for (const remoteAtLoad of [true, false]) {
    const at = (remote, fn) => remote ? asRemote(fn) : fn();
    at(remoteAtLoad, () => load({ CSQC_DrawHud: calls }));
    try {
      at(!remoteAtLoad, () => {
        CL_DrawCSQCHud(false, false);
        Cbuf_Execute();
      });
    } finally {
      CL_ShutdownCSProgs();
    }
    assertEqual(keybindings[K_F11], binding, "remote at load " + remoteAtLoad);
  }
});

Deno.test("csqc trust: cvar_set", () => {
  const sensitivity = Cvar_FindVar("sensitivity");
  const skyfog = Cvar_FindVar("r_skyfog");
  const saved = [sensitivity.string, skyfog.string];
  const calls = [["cvar_set", "sensitivity", "9"], [
    "cvar_set",
    "r_skyfog",
    "0.125",
  ]];
  try {
    const r = runInit(calls, true);
    assertEqual(sensitivity.string, saved[0], "not SERVER_OK");
    assert(r.out.includes("Server tried to set sensitivity"), r.out);
    assertEqual(skyfog.string, "0.125", "SERVER_OK");
    assert(cmd_state.cmd_server_text === false, "flag left set");
    Cvar_RestoreServerChanges();
    assertEqual(skyfog.string, saved[1], "not put back");

    runInit(calls, false);
    assertEqual(sensitivity.string, "9", "local");
    Cvar_RestoreServerChanges();
    assertEqual(skyfog.string, "0.125", "a local change was undone");
  } finally {
    Cvar_Set("sensitivity", saved[0]);
    Cvar_Set("r_skyfog", saved[1]);
  }
});

Deno.test("csqc trust: registercommand takes no existing name", () => {
  const bind = Cmd_FindCommand("bind");
  Cmd_ExecuteString('alias csqctest_alias "echo x"', src_command);
  try {
    for (const remote of [false, true]) {
      const run = () =>
        load({
          CSQC_DrawHud: [],
          CSQC_Init: [
            "bind",
            "Bind",
            "SENSITIVITY",
            "csqctest_alias",
            "a b",
            "a;b",
            "",
            "csqctest_new",
          ].map((name) => ["registercommand", name]),
        });
      if (remote) asRemote(run);
      else run();
      try {
        assert(Cmd_FindCommand("csqctest_new") !== null, "not registered");
        for (const name of ["Bind", "SENSITIVITY", "csqctest_alias", "a b"]) {
          const found = Cmd_FindCommand(name);
          assert(found === null || found === bind, "registered " + name);
        }
        assertEqual(Cmd_FindCommand("bind"), bind, "bind replaced");
        const out = captured(() =>
          Cmd_ExecuteString("csqctest_new", src_command)
        );
        assert(out.includes("gamecode not running"), out);
      } finally {
        CL_ShutdownCSProgs();
      }
      assert(Cmd_FindCommand("csqctest_new") === null, "not removed");
    }
  } finally {
    Cmd_ExecuteString("unalias csqctest_alias", src_command);
  }
});

Deno.test("csqc trust: break prints, and cvars read", () => {
  const out = runInit([["break"]], true).out;
  assert(out.includes("break statement"), out);

  const g = asRemote(() =>
    load({ CSQC_Init: [["cvar", "sensitivity"]], CSQC_DrawHud: [] })
  );
  try {
    assertEqual(g("result"), Cvar_FindVar("sensitivity").value, "cvar");
  } finally {
    CL_ShutdownCSProgs();
  }
});

Deno.test("csqc: a client with no renderer, cl_nocsqc or no extensions loads none", () => {
  COM_AddVirtualFile(
    "csprogs.dat",
    new Uint8Array(program({ CSQC_DrawHud: [] }).data),
  );
  assert(cl_state.cl_renderer === null, "headless has a renderer");
  CL_LoadCSProgs();
  assert(cl_qcvm.progs === null, "headless loaded a program");

  cl_state.cl_renderer = {};
  try {
    for (const [cvar, off] of [[cl_nocsqc, "1"], [pr_checkextension, "0"]]) {
      const was = cvar.string;
      Cvar_Set(cvar.name, off);
      try {
        CL_LoadCSProgs();
        assert(cl_qcvm.progs === null, cvar.name + " didn't block");
      } finally {
        Cvar_Set(cvar.name, was);
      }
    }
    CL_LoadCSProgs();
    assert(CL_HasCSQCHud(), "the file wasn't loadable");
  } finally {
    CL_ShutdownCSProgs();
    cl_state.cl_renderer = null;
  }
});

// the join's CL_LoadCSProgs must not throw before prespawn is sent
Deno.test("csqc: an autocvar_ function global with a bad value still loads", () => {
  const w = new ProgsWriter();
  const ofs = w.global("autocvar_csqctest_badfn", ev_function);
  w.globals.push({ ofs, int: 99 });
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  const data = w.build({ crc: PROGHEADER_CRC });
  try {
    assert(
      CL_LoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
    assertEqual(
      Cvar_FindVar("csqctest_badfn").string,
      "bad function 99",
      "the cvar's default",
    );
  } finally {
    CL_ShutdownCSProgs();
  }
});

// last: a program error is a Host_Error, which disconnects
for (const where of ["CSQC_Init", "CSQC_DrawHud", "CSQC_Shutdown"]) {
  Deno.test(`csqc: an error in ${where} unloads the program`, async () => {
    await headless_map(GD_BASE_MAPS.hub);
    assert(cl_qcvm.progs === null, "headless loaded a program at signon");
    const functions = {
      CSQC_Init: [["registercommand", "csqctest_error"]],
      CSQC_DrawHud: [],
      CSQC_Shutdown: [],
    };
    functions[where].push(["fixme"]);

    let thrown = null;
    captured(() => {
      try {
        load(functions);
        if (where === "CSQC_DrawHud") Sbar_Draw();
        else CL_ShutdownCSProgs();
      } catch (e) {
        thrown = e;
      }
    });
    assert(
      /Program error/.test(String(thrown)),
      "not a program error: " + thrown,
    );
    assert(cl_qcvm.progs === null && CL_HasCSQCHud() === false, "loaded");
    assert(Cmd_FindCommand("csqctest_error") === null, "command left");
    assert(qcvm === sv_qcvm && sv_qcvm.pr_depth === 0, "VM state left");
  });
}

Deno.test("csqc: a builtin given an edict there is none of is a program error", async () => {
  await headless_map(GD_BASE_MAPS.hub);
  load({ CSQC_DrawHud: [["etos", 1 << 24]] });

  let thrown = null;
  captured(() => {
    try {
      CL_DrawCSQCHud(false, false);
    } catch (e) {
      thrown = e;
    }
  });
  assert(
    /Program error/.test(String(thrown)),
    "not a program error: " + thrown,
  );
  assert(cl_qcvm.progs === null && CL_HasCSQCHud() === false, "loaded");
  assert(qcvm === sv_qcvm && sv_qcvm.pr_depth === 0, "VM state left");
});

// a TypeError out of the interpreter is no Host_Error: the client stays
Deno.test("csqc: any other throw unloads too, and the next program runs", async () => {
  await headless_map(GD_BASE_MAPS.hub);
  load({ CSQC_DrawHud: [["etos", 1]] });
  // the builtin table is shared by every program: put etos back
  const builtins = cl_qcvm.pr_builtins;
  const etos = builtins[BUILTINS.etos];
  builtins[BUILTINS.etos] = () => {
    throw new TypeError("from a builtin");
  };

  let thrown = null;
  try {
    CL_DrawCSQCHud(false, false);
  } catch (e) {
    thrown = e;
  } finally {
    builtins[BUILTINS.etos] = etos;
  }
  assert(thrown instanceof TypeError, "not a TypeError: " + thrown);
  assert(cl_qcvm.progs === null && CL_HasCSQCHud() === false, "loaded");
  assert(qcvm === sv_qcvm && sv_qcvm.pr_depth === 0, "VM state left");

  const g = load({ CSQC_DrawHud: [] });
  try {
    assertEqual(cl_qcvm.pr_depth, 0, "stack depth kept");
    CL_DrawCSQCHud(false, false);
    assertEqual(g("n_hud"), 1, "the next program draws");
  } finally {
    CL_ShutdownCSProgs();
  }
});
