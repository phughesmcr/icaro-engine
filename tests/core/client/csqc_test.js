// CSQC's HUD set (cl_csqc.ts, after Ironwail): load and unload, the gates in
// sbar.ts and gl_screen_hud.ts, and what a program may do on a server that
// isn't the player's own (docs/design/csqc-design-2026-12.md). The programs are
// built by synthetic_progs.js; the engine runs headless.

import { assert, assertEqual } from "../../support/assert.js";
import { headlessInit, headlessMap } from "../../../src/app/headless_host.ts";
import { contentGame } from "../../../src/app/client_games.ts";
import { GD_BASE_MAPS } from "../../../gamedata/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.js";
import { parm, ProgsWriter } from "../../support/synthetic_progs.js";
import { TC_BindClient } from "../../support/client_bind.js";
import {
  cl_nocsqc,
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clCanUpdateCSQCView,
  clCSQCIsFull,
  clCSQCSignonBegun,
  clDrawCSQCHud,
  clHasCSQCHud,
  clLoadCSProgs,
  clLoadCSProgsFrom,
  clShutdownCSProgs,
  clUpdateCSQCView,
} from "../../../src/core/client/cl_csqc.ts";
import {
  csqcViewScale,
  VF_DRAWCROSSHAIR,
  VF_DRAWWORLD,
  VF_MIN_Y,
  VF_SIZE,
  VF_VIEWPORT,
} from "../../../src/core/client/cl_csqc_view.ts";
import { SIGNONS } from "../../../src/core/host/client_host.ts";
import { rRefdef } from "../../../src/core/draw/render.ts";
import { cl, cls } from "../../../src/core/client/client.ts";
import { comBlockChecksum } from "../../../src/core/common/mdfour.ts";
import {
  PROTOCOL_ICARO,
  PROTOCOL_VERSION,
} from "../../../src/core/common/protocol_defs.ts";
import { clState } from "../../../src/core/client/cl_state.ts";
import {
  clClearStuffText,
  clIcaro,
  clParseStuffText,
} from "../../../src/core/client/cl_parse.ts";
import {
  cbufExecute,
  cbufIsEmpty,
  cmdExecuteString,
  cmdFindCommand,
} from "../../../src/core/console/cmd.ts";
import { cmdState, srcCommand } from "../../../src/core/console/cmd_state.ts";
import {
  cvarFindVar,
  cvarRestoreServerChanges,
  cvarSet,
} from "../../../src/core/console/cvar.ts";
import { conSetAgentHook } from "../../../src/core/console/console.ts";
import { sv } from "../../../src/core/server/server.ts";
import { comAddVirtualFile, comLoadFile } from "../../../src/core/pak/pak.ts";
import { pr_checkextension } from "../../../src/core/progs/pr_builtins.ts";
import { clQcvm, qcvm, svQcvm } from "../../../src/core/progs/progs_state.ts";
import { PROGHEADER_CRC } from "../../../src/core/server/progdefs.ts";
import {
  K_ALT,
  K_ESCAPE,
  K_F10,
  K_F11,
  K_F12,
  key_console,
  key_game,
  key_menu,
} from "../../../src/platform/ports/input_port.ts";
import {
  keybindings,
  keyKeynumToString,
} from "../../../src/core/keys/key_tables.ts";
import { keyEvent } from "../../../src/core/keys/keys.ts";
import { inAttack } from "../../../src/core/client/cl_input.ts";
import { keyState } from "../../../src/core/keys/key_state.ts";
import {
  ev_function,
  OFS_RETURN,
  OP_ADD_F,
  OP_CALL0,
  OP_DONE,
  OP_RETURN,
  OP_STORE_F,
  OP_STORE_S,
  OP_STORE_V,
} from "../../../src/core/progs/pr_comp.ts";
import {
  sbarDraw,
  sbarGetFootprint,
  sbarIntermissionOverlay,
} from "../../../src/games/quake/sbar.ts";
import {
  scrHudLayoutChanged,
  scrHudLines,
} from "../../../src/games/quake/gl_screen_hud.ts";
import { sbarState } from "../../../src/games/quake/sbar_state.ts";
import { STAT_HEALTH } from "../../../src/games/quake/quakedef.ts";

// hostInit runs once per process; the tests share this host and run in order
await TD_WithBasePak((pak) => headlessInit(contentGame, { pak }));
await headlessMap(GD_BASE_MAPS.hub);
globalThis.window ??= { devicePixelRatio: 1 };

// builtin numbers the programs use; 999 is pfFixme
const BUILTINS = {
  error: 10,
  objerror: 11,
  ftos: 26,
  etos: 65,
  cprint: 338,
  print: 339,
  keynumtostring: 340,
  stringtokeynum: 341,
  getkeybind: 342,
  isdemo: 349,
  isserver: 350,
  serverkey: 354,
  findkeysforcommand: 521,
  break: 6,
  cvar: 45,
  localcmd: 46,
  cvar_set: 72,
  registercommand: 352,
  clearscene: 300,
  addentities: 301,
  setproperty: 303,
  renderscene: 304,
  getproperty: 309,
  fixme: 999,
};

const COUNTERS = [
  "n_init",
  "n_hud",
  "n_scores",
  "n_shutdown",
  "n_cmd",
  "n_print",
  "n_center",
  "n_damage",
  "n_input",
  "n_stuff",
  "n_update",
  "n_loading",
  "result",
];

/**
 * A program with the given CSQC functions, each a list of builtin calls
 * [ name, ...args ], or { calls, returns } to return a float too. An arg is a
 * string constant, a number (an edict reference), { f } (a float), { prev }
 * (the last call's string return, or { prev: "f" } its float) or { arg: i, k,
 * f } (the function's own parm i: its string, or with f its float, k being
 * the component of a vector). Each function counts its runs in a global;
 * "result" holds the last call's return.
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
    CSQC_ConsoleCommand: "n_cmd",
    CSQC_Parse_Print: "n_print",
    CSQC_Parse_CenterPrint: "n_center",
    CSQC_Parse_Damage: "n_damage",
    CSQC_InputEvent: "n_input",
    CSQC_Parse_StuffCmd: "n_stuff",
    CSQC_UpdateView: "n_update",
    CSQC_UpdateViewLoading: "n_loading",
  };
  // the parms a function is called with, copied before a call overwrites them
  const incoming = w.global(null, 0, 12);

  for (const [fname, spec] of Object.entries(functions)) {
    const { calls, returns } = Array.isArray(spec) ? { calls: spec } : spec;
    const body = [[OP_ADD_F, ofs[counter[fname]], one, ofs[counter[fname]]]];
    for (let i = 0; i < 4; i++) {
      body.push([OP_STORE_V, parm(i), incoming + i * 3]);
    }
    for (const [name, ...args] of calls) {
      builtins[name] ??= w.builtin(name, BUILTINS[name]);
      args.forEach((arg, i) => {
        if (typeof arg === "object") {
          if ("arg" in arg) {
            body.push([
              arg.f === true ? OP_STORE_F : OP_STORE_S,
              incoming + arg.arg * 3 + (arg.k ?? 0),
              parm(i),
            ]);
          } else if ("f" in arg) {
            body.push([OP_STORE_F, w.float(arg.f), parm(i)]);
          } else if ("v" in arg) {
            const x = w.float(arg.v[0]);
            w.float(arg.v[1]);
            w.float(arg.v[2]);
            body.push([OP_STORE_V, x, parm(i)]);
          } else {
            body.push([
              arg.prev === "f" ? OP_STORE_F : OP_STORE_S,
              OFS_RETURN,
              parm(i),
            ]);
          }
          return;
        }
        // a number is passed as its int bits (an edict reference)
        const from = typeof arg === "number" ?
          w.int(arg) :
          w.stringConstant(arg);
        body.push([OP_STORE_S, from, parm(i)]);
      });
      body.push([OP_CALL0 + args.length, builtins[name]]);
      body.push([OP_STORE_F, OFS_RETURN, ofs.result]);
    }
    // OP_DONE returns what is at global 0: a return value needs OP_RETURN
    body.push(
      returns !== undefined ? [OP_RETURN, w.float(returns)] : [OP_DONE],
    );
    w.function(fname, {}, () => body);
  }

  return { data: w.build({ crc }), ofs };
}

/** Loads a program as csprogs.dat; returns the reader of its globals */
function load(functions) {
  const p = program(functions);
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
    "the program didn't load",
  );
  return (name) => clQcvm.prGlobalsFloat[p.ofs[name]];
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
  cmdExecuteString("developer 1", srcCommand);
  conSetAgentHook((txt) => lines.push(txt));
  try {
    fn();
  } finally {
    conSetAgentHook(null);
    cmdExecuteString("developer 0", srcCommand);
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
      cbufExecute();
    });
  try {
    const out = remote ? asRemote(run) : run();
    for (let i = before; i < cls.message.cursize; i++) {
      forwarded += String.fromCharCode(cls.message.data[i]);
    }
    return { out, forwarded };
  } finally {
    cls.message.cursize = before;
    clShutdownCSProgs();
  }
}

// What the engine's HUD draws, by call
const engineDraws = [];
TC_BindClient({
  drawCharacter: () => engineDraws.push("char"),
  drawCachePic: (name) => {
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
  withHud({}, () => sbarDraw());
  assert(engineDraws.includes("char"), "the classic HUD didn't draw");

  const g = load({ CSQC_DrawHud: [], CSQC_DrawScores: [] });
  try {
    withHud({}, () => sbarDraw());
    assertEqual(g("n_hud"), 1, "CSQC_DrawHud runs");
    assertEqual(g("n_scores"), 1, "CSQC_DrawScores runs");
    assertEqual(engineDraws.length, 0, "engine draws");
    assert(qcvm === svQcvm, "the server's VM wasn't restored");

    keyState.keyDest = key_menu;
    try {
      withHud({}, () => sbarDraw());
    } finally {
      keyState.keyDest = 0;
    }
    assertEqual(g("n_hud"), 2, "CSQC_DrawHud under a menu");
    assertEqual(g("n_scores"), 1, "no CSQC_DrawScores under a menu");

    // no call while the server's progs run
    svQcvm.prDepth = 1;
    try {
      assert(clCanDrawCSQCHud() === false, "callable inside server QC");
      assert(clCanDrawCSQCScores() === false, "callable inside server QC");
    } finally {
      svQcvm.prDepth = 0;
    }
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc: without CSQC_DrawScores the engine draws deathmatch scores", () => {
  const g = load({ CSQC_DrawHud: [] });
  try {
    withHud({ gametype: 1 }, () => sbarDraw());
    assertEqual(g("n_hud"), 1, "CSQC_DrawHud runs");
    assert(
      engineDraws.includes("gfx/ranking.lmp"),
      "no scores: " + engineDraws,
    );

    withHud({ gametype: 1, health: 100 }, () => sbarDraw());
    assertEqual(engineDraws.length, 0, "scores while alive");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc: the intermission is CSQC_DrawScores' only if there is one", () => {
  withHud({}, () => sbarIntermissionOverlay());
  assert(engineDraws.includes("gfx/complete.lmp"), "no engine intermission");

  load({ CSQC_DrawHud: [] });
  try {
    withHud({}, () => sbarIntermissionOverlay());
    assert(engineDraws.includes("gfx/complete.lmp"), "no engine intermission");
  } finally {
    clShutdownCSProgs();
  }

  const g = load({ CSQC_DrawHud: [], CSQC_DrawScores: [] });
  try {
    withHud({}, () => sbarIntermissionOverlay());
    assertEqual(g("n_scores"), 1, "CSQC_DrawScores runs");
    assertEqual(engineDraws.length, 0, "engine draws");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc: the view is full height and the footprint empty with a HUD", () => {
  const footprint = () => sbarGetFootprint().filter((r) => r.w > 0).length;
  scrHudLines(100, 1);
  const lines = sbarState.sbLines;
  assert(lines > 0, "no status bar lines without a program");
  withHud({ health: 100 }, () => assert(footprint() > 0, "no footprint"));
  scrHudLayoutChanged();

  load({ CSQC_DrawHud: [] });
  try {
    assert(scrHudLayoutChanged(), "loading didn't change the layout");
    assert(scrHudLayoutChanged() === false, "changed twice");
    scrHudLines(100, 1);
    assertEqual(sbarState.sbLines, 0, "status bar lines");
    withHud({ health: 100 }, () => assertEqual(footprint(), 0, "footprint"));
  } finally {
    clShutdownCSProgs();
  }
  assert(scrHudLayoutChanged(), "unloading didn't change the layout");
  scrHudLines(100, 1);
  assertEqual(sbarState.sbLines, lines, "status bar lines after unload");
});

Deno.test("csqc: shutdown runs once and unloads", () => {
  const g = load({ CSQC_DrawHud: [], CSQC_Shutdown: [] });
  assertEqual(g("n_shutdown"), 0, "shutdown early");
  // the program's globals, still readable once the VM lets go of them; the
  // counters have the same offsets in every program
  const globals = clQcvm.prGlobalsFloat;
  const ran = () => globals[program({}).ofs.n_shutdown];
  clShutdownCSProgs();
  assertEqual(ran(), 1, "CSQC_Shutdown ran");
  assert(clQcvm.progs === null && clHasCSQCHud() === false, "still loaded");
  clShutdownCSProgs(); // safe with none
  assertEqual(ran(), 1, "CSQC_Shutdown ran once");
});

Deno.test("csqc: which file loads", () => {
  const hud = program({ CSQC_DrawHud: [] }).data;
  const scores = program({ CSQC_DrawScores: [] }).data;
  const neither = program({ CSQC_Init: [] }).data;
  const badCrc = program({ CSQC_DrawHud: [] }, { crc: 22390 }).data;
  const tried = (files) => {
    const read = [];
    const loaded = clLoadCSProgsFrom((f) => {
      read.push(f);
      return files[f] ?? null;
    });
    assertEqual(loaded, clHasCSQCHud(), "return value");
    clShutdownCSProgs();
    assert(clQcvm.progs === null, "left loaded");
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
    cmdExecuteString("unbind F12", srcCommand);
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
    clClearStuffText();
    const out = captured(() => {
      clParseStuffText("cmd say x\n\x02cmd say y\nbf;\x02cmd say z\n");
      cbufExecute();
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

Deno.test("csqc trust: a program's cmd lines wait for begin, the rest runs", () => {
  const before = cls.message.cursize;
  const savedSignon = cls.signon;
  const sent = () => {
    let text = "";
    for (let i = before; i < cls.message.cursize; i++) {
      text += String.fromCharCode(cls.message.data[i]);
    }
    return text;
  };
  const calls = [
    ["localcmd", 'bind F10 "impulse 7"\n'],
    ["localcmd", "cmd csqcping\n"],
    ["localcmd", "bf;cmd say b\n"],
  ];
  try {
    for (const remote of [false, true]) {
      cls.signon = 1;
      cls.message.cursize = before;
      const at = (fn) => remote ? asRemote(fn) : fn();
      at(() => {
        captured(() => {
          load({ CSQC_Init: calls, CSQC_DrawHud: [] });
          cbufExecute();
        });
        assertEqual(
          sent(),
          "",
          "a cmd line went before begin, remote " + remote,
        );
        if (remote === false) {
          assertEqual(keybindings[K_F10], "impulse 7", "a plain line was held");
        }

        cls.signon = 3;
        clCSQCSignonBegun();
        cbufExecute();
        const text = sent();
        const ping = text.indexOf("csqcping");
        assert(ping >= 0, "csqcping not sent after begin: " + text);
        assert(
          text.indexOf("say b") > ping,
          "held lines out of order: " + text,
        );

        // sent once; a later cmd goes at once
        cls.message.cursize = before;
        clCSQCSignonBegun();
        cbufExecute();
        assertEqual(sent(), "", "the held lines were sent twice");
        clShutdownCSProgs();
      });
      cmdExecuteString("unbind F10", srcCommand);
    }

    // a program unloaded before begin takes its held lines with it
    cls.signon = 1;
    cls.message.cursize = before;
    load({ CSQC_Init: calls, CSQC_DrawHud: [] });
    clShutdownCSProgs();
    cls.signon = 3;
    clCSQCSignonBegun();
    cbufExecute();
    assertEqual(sent(), "", "a held line outlived its program");
  } finally {
    cls.signon = savedSignon;
    cls.message.cursize = before;
    clShutdownCSProgs();
    cmdExecuteString("unbind F10", srcCommand);
  }
});

const withoutSize = (out) => out.replace(/^Programs occupy \d+K\.\n/, "");

/** Runs fn with the server's csprogs.dat identity and the stream's protocol set */
function withIdentity(
  { hash, size, demo = false, protocol = PROTOCOL_ICARO },
  fn,
) {
  const saved = [
    clIcaro.csprogsHash,
    clIcaro.csprogsSize,
    cls.demoplayback,
    cl.protocol,
  ];
  clIcaro.csprogsHash = hash;
  clIcaro.csprogsSize = size;
  cls.demoplayback = demo;
  cl.protocol = protocol;
  try {
    return fn();
  } finally {
    [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback, cl.protocol] =
      saved;
  }
}

Deno.test("csqc identity: the program is full only when it is the server's", () => {
  const init = [["ftos", { arg: 0, f: true }], ["print", { prev: "s" }]];
  const p = program({
    CSQC_Init: init,
    CSQC_DrawHud: [],
    CSQC_Parse_StuffCmd: [],
  });
  const bytes = new Uint8Array(p.data);
  const hash = comBlockChecksum(bytes);
  const size = bytes.length;
  const loaded = (identity) =>
    withIdentity(identity, () => {
      try {
        let out = "";
        out = captured(() =>
          clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null)
        );
        assert(
          clCSQCIsFull() === (clState.csqcParseStuffCmd !== null),
          "full matches the StuffCmd hook",
        );
        return `${withoutSize(out).trim()} ${clCSQCIsFull()}`;
      } finally {
        clShutdownCSProgs();
      }
    });

  assertEqual(loaded({ hash, size }), "1 true", "same program");
  assertEqual(loaded({ hash: hash ^ 1, size }), "0 false", "another hash");
  assertEqual(loaded({ hash, size: size + 1 }), "0 false", "another size");
  assertEqual(loaded({ hash: 0, size: 0 }), "0 false", "no identity");
  const demo = { hash: 0, size: 0, demo: true };
  assertEqual(
    loaded({ ...demo, protocol: PROTOCOL_VERSION }),
    "1 true",
    "a NetQuake demo has none to read",
  );
  assertEqual(loaded(demo), "0 false", "an Icaro demo is checked too");
  assertEqual(
    loaded({ hash, size, demo: true }),
    "1 true",
    "an Icaro demo of the same program",
  );
});

Deno.test("csqc identity: serverkey answers *csprogs and *csprogssize", () => {
  const ask = (
    key,
  ) => [["serverkey", key], ["print", { prev: "s" }], ["print", "|"]];
  const calls = [...ask("*csprogs"), ...ask("*csprogssize")];
  const run = (identity) =>
    withIdentity(identity, () => {
      try {
        return withoutSize(
          captured(() => load({ CSQC_Init: calls, CSQC_DrawHud: [] })),
        );
      } finally {
        clShutdownCSProgs();
      }
    });
  assertEqual(run({ hash: 0xdeadbeef, size: 4096 }), "0xdeadbeef|4096|");
  assertEqual(run({ hash: 0, size: 0 }), "||", "none");
});

Deno.test("csqc identity: stuffed lines nothing answers go to CSQC_Parse_StuffCmd", () => {
  const p = program({
    CSQC_DrawHud: [],
    CSQC_Parse_StuffCmd: [["print", "<"], ["print", { arg: 0 }], [
      "print",
      ">",
    ]],
  });
  const bytes = new Uint8Array(p.data);
  const identity = { hash: comBlockChecksum(bytes), size: bytes.length };
  const stuff = (id, text) =>
    withIdentity(id, () => {
      try {
        clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null);
        clClearStuffText();
        const out = captured(() => {
          clParseStuffText(text);
          cbufExecute();
        });
        return { out, calls: clQcvm.prGlobalsFloat[p.ofs.n_stuff] };
      } finally {
        clShutdownCSProgs();
      }
    });

  // known commands and cvars stay the engine's, the rest is the program's
  const full = stuff(
    identity,
    "bf\nzz_mod_cmd 1 2\nbf\nsv_gravity\n//zz_other\n",
  );
  assertEqual(full.calls, 2, "program calls");
  assert(full.out.includes("<zz_mod_cmd 1 2\n>"), full.out);
  assert(full.out.includes("<//zz_other\n>"), full.out);
  assert(!full.out.includes("<bf"), "a known command went to the program");

  // a program that isn't the server's never sees them
  const hudOnly = stuff({ hash: 0, size: 0 }, "zz_mod_cmd 1 2\n");
  assertEqual(hudOnly.calls, 0, "HUD-only program was called");
  assert(!hudOnly.out.includes("<"), hudOnly.out);

  // a line too long for a temp string goes on
  const long = stuff(identity, "zz_" + "x".repeat(2000) + "\n");
  assertEqual(long.calls, 0, "a long line reached the program");
});

Deno.test("csqc trust: local at load and at the call, or untrusted", () => {
  const binding = keybindings[K_F11];
  const calls = [["localcmd", "bind F11 quit\n"]];
  for (const remoteAtLoad of [true, false]) {
    const at = (remote, fn) => remote ? asRemote(fn) : fn();
    at(remoteAtLoad, () => load({ CSQC_DrawHud: calls }));
    try {
      at(!remoteAtLoad, () => {
        clDrawCSQCHud(false, false);
        cbufExecute();
      });
    } finally {
      clShutdownCSProgs();
    }
    assertEqual(keybindings[K_F11], binding, "remote at load " + remoteAtLoad);
  }
});

Deno.test("csqc trust: cvar_set", () => {
  const sensitivity = cvarFindVar("sensitivity");
  const skyfog = cvarFindVar("r_skyfog");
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
    assert(cmdState.cmdServerText === false, "flag left set");
    cvarRestoreServerChanges();
    assertEqual(skyfog.string, saved[1], "not put back");

    runInit(calls, false);
    assertEqual(sensitivity.string, "9", "local");
    cvarRestoreServerChanges();
    assertEqual(skyfog.string, "0.125", "a local change was undone");
  } finally {
    cvarSet("sensitivity", saved[0]);
    cvarSet("r_skyfog", saved[1]);
  }
});

Deno.test("csqc trust: registercommand takes no existing name", () => {
  const bind = cmdFindCommand("bind");
  cmdExecuteString('alias csqctest_alias "echo x"', srcCommand);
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
        assert(cmdFindCommand("csqctest_new") !== null, "not registered");
        for (const name of ["Bind", "SENSITIVITY", "csqctest_alias", "a b"]) {
          const found = cmdFindCommand(name);
          assert(found === null || found === bind, "registered " + name);
        }
        assertEqual(cmdFindCommand("bind"), bind, "bind replaced");
        const out = captured(() =>
          cmdExecuteString("csqctest_new", srcCommand)
        );
        assert(out.includes("gamecode not running"), out);
      } finally {
        clShutdownCSProgs();
      }
      assert(cmdFindCommand("csqctest_new") === null, "not removed");
    }
  } finally {
    cmdExecuteString("unalias csqctest_alias", srcCommand);
  }
});

Deno.test("csqc trust: break prints, and cvars read", () => {
  const out = runInit([["break"]], true).out;
  assert(out.includes("break statement"), out);

  const g = asRemote(() =>
    load({ CSQC_Init: [["cvar", "sensitivity"]], CSQC_DrawHud: [] })
  );
  try {
    assertEqual(g("result"), cvarFindVar("sensitivity").value, "cvar");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc: a client with no renderer, cl_nocsqc or no extensions loads none", () => {
  comAddVirtualFile(
    "csprogs.dat",
    new Uint8Array(program({ CSQC_DrawHud: [] }).data),
  );
  assert(clState.clRenderer === null, "headless has a renderer");
  clLoadCSProgs();
  assert(clQcvm.progs === null, "headless loaded a program");

  clState.clRenderer = {};
  try {
    for (const [cvar, off] of [[cl_nocsqc, "1"], [pr_checkextension, "0"]]) {
      const was = cvar.string;
      cvarSet(cvar.name, off);
      try {
        clLoadCSProgs();
        assert(clQcvm.progs === null, cvar.name + " didn't block");
      } finally {
        cvarSet(cvar.name, was);
      }
    }
    clLoadCSProgs();
    assert(clHasCSQCHud(), "the file wasn't loadable");
  } finally {
    clShutdownCSProgs();
    clState.clRenderer = null;
  }
});

Deno.test("csqc identity: a server hashes the csprogs.dat its map spawned with", async () => {
  // the virtual file above is in the search path, and the map spawns again
  await headlessMap(GD_BASE_MAPS.hub);
  const file = new Uint8Array(comLoadFile("csprogs.dat"));
  assertEqual(sv.csprogsSize, file.length, "size");
  assertEqual(sv.csprogsHash, comBlockChecksum(file), "hash");
});

// the join's clLoadCSProgs must not throw before prespawn is sent
Deno.test("csqc: an autocvar_ function global with a bad value still loads", () => {
  const w = new ProgsWriter();
  const ofs = w.global("autocvar_csqctest_badfn", ev_function);
  w.globals.push({ ofs, int: 99 });
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  const data = w.build({ crc: PROGHEADER_CRC });
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
    assertEqual(
      cvarFindVar("csqctest_badfn").string,
      "bad function 99",
      "the cvar's default",
    );
  } finally {
    clShutdownCSProgs();
  }
});

// last: a program error is a hostError, which disconnects
for (const where of ["CSQC_Init", "CSQC_DrawHud", "CSQC_Shutdown"]) {
  Deno.test(`csqc: an error in ${where} unloads the program`, async () => {
    await headlessMap(GD_BASE_MAPS.hub);
    assert(clQcvm.progs === null, "headless loaded a program at signon");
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
        if (where === "CSQC_DrawHud") sbarDraw();
        else clShutdownCSProgs();
      } catch (e) {
        thrown = e;
      }
    });
    assert(
      /Program error/.test(String(thrown)),
      "not a program error: " + thrown,
    );
    assert(clQcvm.progs === null && clHasCSQCHud() === false, "loaded");
    assert(cmdFindCommand("csqctest_error") === null, "command left");
    assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");
  });
}

Deno.test("csqc: a builtin given an edict there is none of is a program error", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  load({ CSQC_DrawHud: [["etos", 1 << 24]] });

  let thrown = null;
  captured(() => {
    try {
      clDrawCSQCHud(false, false);
    } catch (e) {
      thrown = e;
    }
  });
  assert(
    /Program error/.test(String(thrown)),
    "not a program error: " + thrown,
  );
  assert(clQcvm.progs === null && clHasCSQCHud() === false, "loaded");
  assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");
});

// a TypeError out of the interpreter is no hostError: the client stays
Deno.test("csqc: any other throw unloads too, and the next program runs", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  load({ CSQC_DrawHud: [["etos", 1]] });
  // the builtin table is shared by every program: put etos back
  const builtins = clQcvm.prBuiltins;
  const etos = builtins[BUILTINS.etos];
  builtins[BUILTINS.etos] = () => {
    throw new TypeError("from a builtin");
  };

  let thrown = null;
  try {
    clDrawCSQCHud(false, false);
  } catch (e) {
    thrown = e;
  } finally {
    builtins[BUILTINS.etos] = etos;
  }
  assert(thrown instanceof TypeError, "not a TypeError: " + thrown);
  assert(clQcvm.progs === null && clHasCSQCHud() === false, "loaded");
  assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");

  const g = load({ CSQC_DrawHud: [] });
  try {
    assertEqual(clQcvm.prDepth, 0, "stack depth kept");
    clDrawCSQCHud(false, false);
    assertEqual(g("n_hud"), 1, "the next program draws");
  } finally {
    clShutdownCSProgs();
  }
});

// The console, print, damage and key hooks (Quakespasm-Spiked's)

/** The engine runs `line` as the player typed it; returns the console text */
function typed(line, source = srcCommand) {
  return captured(() => cmdExecuteString(line, source));
}

Deno.test("csqc hooks: a registered command's line is the program's, else gamecode isn't running", () => {
  const calls = [["print", "[cmd "], ["print", { arg: 0 }], ["print", "]"]];
  const init = [["registercommand", "csqctest_a"]];
  const g = load({
    CSQC_Init: init,
    CSQC_DrawHud: [],
    CSQC_ConsoleCommand: { calls, returns: 1 },
  });
  try {
    assertEqual(typed("csqctest_a one two"), "[cmd csqctest_a one two]");
    assertEqual(g("n_cmd"), 1);
    // a line a client sent is never the program's
    assert(!typed("csqctest_a", 0).includes("[cmd"), "offered a client's line");
    assertEqual(g("n_cmd"), 1, "ran for a client's line");
  } finally {
    clShutdownCSProgs();
  }

  const g2 = load({
    CSQC_Init: init,
    CSQC_DrawHud: [],
    CSQC_ConsoleCommand: { calls: [], returns: 0 },
  });
  try {
    assert(
      typed("csqctest_a x").includes(
        'gamecode not running, cannot "csqctest_a"',
      ),
      "no refusal",
    );
    assertEqual(g2("n_cmd"), 1);
  } finally {
    clShutdownCSProgs();
  }
  // unloaded: the command is gone, and the hook with it
  assert(cmdFindCommand("csqctest_a") === null, "left registered");
});

Deno.test("csqc hooks: input commands are offered first and +showscores is told", () => {
  const swallow = (returns) =>
    load({
      CSQC_DrawHud: [],
      CSQC_ConsoleCommand: { calls: [["print", { arg: 0 }]], returns },
    });

  let g = swallow(1);
  try {
    inAttack.state = 0;
    assert(typed("+attack 112").includes("+attack 112"), "not offered");
    assertEqual(inAttack.state & 1, 0, "+attack ran as well as the program");
    assertEqual(g("n_cmd"), 1);
  } finally {
    clShutdownCSProgs();
  }

  g = swallow(0);
  try {
    typed("+attack 112");
    assertEqual(inAttack.state & 1, 1, "+attack didn't run");
    typed("-attack 112");
    assertEqual(inAttack.state & 1, 0, "-attack didn't run");
    assertEqual(g("n_cmd"), 2);

    // Sbar_CSQCCommand: the name only, from the game's own command (the
    // engine's is the game's, so its effect isn't this test's to see)
    assertEqual(typed("+showscores"), "+showscores");
    assertEqual(typed("-showscores"), "-showscores");
    assertEqual(g("n_cmd"), 4);
  } finally {
    clShutdownCSProgs();
    inAttack.state = 0;
  }
  // without a program the commands are the engine's own
  typed("+attack 112");
  assertEqual(inAttack.state & 1, 1);
  typed("-attack 112");
});

Deno.test("csqc hooks: server print goes whole lines to CSQC_Parse_Print", () => {
  const printed = [
    ["print", "<"],
    ["print", { arg: 0 }],
    ["ftos", { arg: 1, f: true }],
    ["print", { prev: "s" }],
    ["print", ">"],
  ];
  const g = load({
    CSQC_DrawHud: [],
    CSQC_Parse_Print: printed,
  });
  try {
    const hook = clState.csqcParsePrint;
    assert(hook !== null, "no hook");
    assertEqual(captured(() => hook("hel")), "");
    assertEqual(g("n_print"), 0, "ran for half a line");
    assertEqual(captured(() => hook("lo\nwor")), "<hello\n2>");
    assertEqual(captured(() => hook("ld\r\x01a\n")), "<world\r2><\x01a\n3>");
    assertEqual(g("n_print"), 3);

    // text held when the program goes comes out as it was
    hook("tail");
    assertEqual(captured(() => clShutdownCSProgs()), "tail");
  } finally {
    clShutdownCSProgs();
  }
  assert(clState.csqcParsePrint === null, "hook left");
});

Deno.test("csqc hooks: centerprint and damage are the program's to take", () => {
  const g = load({
    CSQC_DrawHud: [],
    CSQC_Parse_CenterPrint: [["print", { arg: 0 }]],
    CSQC_Parse_Damage: {
      calls: [
        ["ftos", { arg: 0, f: true }],
        ["print", { prev: "s" }],
        ["print", "/"],
        ["ftos", { arg: 1, f: true }],
        ["print", { prev: "s" }],
        ["print", "/"],
        ["ftos", { arg: 2, k: 1, f: true }],
        ["print", { prev: "s" }],
      ],
      returns: 1,
    },
  });
  try {
    assertEqual(captured(() => clState.csqcParseCenterPrint("hi")), "hi");
    assertEqual(g("n_center"), 1);
    assertEqual(clState.csqcParseDamage(3, 4, 5, 6, 7), true);
  } finally {
    clShutdownCSProgs();
  }
  assert(clState.csqcParseCenterPrint === null, "hook left");
  assert(clState.csqcParseDamage === null, "hook left");

  // an answer of 0 leaves the hit to the engine
  load({
    CSQC_DrawHud: [],
    CSQC_Parse_Damage: { calls: [], returns: 0 },
  });
  try {
    assertEqual(clState.csqcParseDamage(1, 2, 3, 4, 5), false);
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc hooks: keys are offered to CSQC_InputEvent, never Escape or the console's", () => {
  const key = (down, k) => keyEvent(k, down);
  const g = load({
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 1 },
  });
  const savedDest = keyState.keyDest;
  const savedBinding = keybindings[113];
  const savedTilde = keybindings[96];
  try {
    keyState.keyDest = key_game;
    keybindings[113] = "echo csqctest_key";
    keybindings[96] = "toggleconsole";
    while (!cbufIsEmpty()) cbufExecute();

    key(true, 113);
    assertEqual(g("n_input"), 1, "a key down in the game");
    assert(cbufIsEmpty(), "the binding ran for a swallowed key");
    key(false, 113);
    assertEqual(g("n_input"), 2, "a key up");

    key(true, 96); // the console's key
    key(false, 96);
    assertEqual(g("n_input"), 2, "the console's key offered");
    key(true, K_ESCAPE);
    key(false, K_ESCAPE);
    assertEqual(g("n_input"), 2, "Escape offered");

    // only a release is offered outside the game
    keyState.keyDest = key_console;
    key(true, 113);
    assertEqual(g("n_input"), 2, "a key down in the console");
    key(false, 113);
    assertEqual(g("n_input"), 3);
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    keybindings[113] = savedBinding;
    keybindings[96] = savedTilde;
    while (!cbufIsEmpty()) cbufExecute();
  }
  assert(keyState.csqcKeyHook === null, "hook left");

  // a program that doesn't swallow it leaves the key to the engine
  const g2 = load({
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 0 },
  });
  try {
    keyState.keyDest = key_game;
    keybindings[113] = "echo csqctest_key";
    key(true, 113);
    assertEqual(g2("n_input"), 1);
    assert(!cbufIsEmpty(), "the binding didn't run");
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    keybindings[113] = savedBinding;
    key(false, 113);
    while (!cbufIsEmpty()) cbufExecute();
  }
});

Deno.test("csqc builtins: key names, bindings and server keys", () => {
  const saved = keybindings[113];
  keybindings[113] = "+csqctest";
  const results = [];
  const show = (name, ...args) => [
    [name, ...args],
    ["print", { prev: "s" }],
    ["print", "|"],
  ];
  const showf = (name, ...args) => [
    [name, ...args],
    ["ftos", { prev: "f" }],
    ["print", { prev: "s" }],
    ["print", "|"],
  ];
  try {
    const out = captured(() => {
      load({
        CSQC_DrawHud: [],
        CSQC_Init: [
          ["print", "^"], // after the load's own text
          ...show("keynumtostring", { f: 113 }),
          ...show("keynumtostring", { f: 132 }),
          ...showf("stringtokeynum", "alt"),
          ...showf("stringtokeynum", "nosuchkey"),
          ...show("getkeybind", { f: 113 }),
          ...show("findkeysforcommand", "+csqctest"),
          ...show("findkeysforcommand", "+csqctestnot"),
          ...show("serverkey", "maxclients"),
          ...show("serverkey", "nosuchkey"),
          ...showf("isdemo"),
          ["cprint", "csqctest centre"],
        ],
      });
    });
    results.push(...out.split("^")[1].split("|"));
  } finally {
    clShutdownCSProgs();
    keybindings[113] = saved;
  }
  assertEqual(results[0], "q");
  assertEqual(results[1], keyKeynumToString(K_ALT));
  assertEqual(results[2], "132"); // the program's number, not Icaro's
  assertEqual(results[3], "-1");
  assertEqual(results[4], "+csqctest");
  assertEqual(results[5], "113 -1"); // at least two keys, -1 pads
  assertEqual(results[6], "-1 -1");
  assertEqual(results[7], String(cl.maxclients));
  assertEqual(results[8], "");
  assertEqual(results[9], cls.demoplayback ? "1" : "0");
});

Deno.test("csqc builtins: objerror prints and the program carries on, error is a program error", () => {
  const g = load({
    CSQC_DrawHud: [],
    CSQC_Init: [["objerror", "csqctest oops"]],
  });
  try {
    assertEqual(g("n_init"), 1);
    assert(clHasCSQCHud(), "objerror unloaded the program");
  } finally {
    clShutdownCSProgs();
  }

  let thrown = null;
  const out = captured(() => {
    try {
      load({ CSQC_DrawHud: [], CSQC_Init: [["error", "csqctest boom"]] });
    } catch (e) {
      thrown = e;
    }
  });
  assert(
    /Program error/.test(String(thrown)),
    "not a program error: " + thrown,
  );
  assert(out.includes("csqctest boom"), out);
  assert(clQcvm.progs === null && clHasCSQCHud() === false, "still loaded");
  assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");
});

// the scene: CSQC_UpdateView and its builtins (cl_csqc_view.ts)

const NETQUAKE_DEMO = {
  hash: 0,
  size: 0,
  demo: true,
  protocol: PROTOCOL_VERSION,
};

/** fn with a fake renderer, logging what a frame hands it, and a live player */
function withRenderer(fn) {
  const log = [];
  const saved = [
    clState.clRenderer,
    clState.clNumvisedicts,
    cl.stats[STAT_HEALTH],
    cl.intermission,
    cls.signon,
  ];
  cls.signon = SIGNONS;
  clState.clRenderer = {
    session: { cancelWarmup() {} }, // clDisconnect, after a Host_Error
    feedback: { rFrameCount: 0 }, // a print redraws the screen
    beginView: () => {
      log.push("begin");
      return 0;
    },
    renderView: (frame) => {
      log.push({
        vrect: [
          rRefdef.vrect.x,
          rRefdef.vrect.y,
          rRefdef.vrect.width,
          rRefdef.vrect.height,
        ],
        scale: rRefdef.vrectScale,
        fov: [rRefdef.fovX, rRefdef.fovY],
        world: frame.drawworld,
        viewmodel: frame.drawviewmodel,
        n: frame.numvisedicts,
      });
    },
    endFrame: () => log.push("end"),
  };
  cl.stats[STAT_HEALTH] = 100;
  cl.intermission = 0;
  try {
    return fn(log);
  } finally {
    [clState.clRenderer, clState.clNumvisedicts, cl.stats[STAT_HEALTH]] = saved;
    cl.intermission = saved[3];
    cls.signon = saved[4];
    clShutdownCSProgs();
  }
}

const SCENE = [
  ["clearscene"],
  ["addentities", { f: 3 }],
  ["setproperty", { f: VF_SIZE }, { v: [200, 100, 0] }],
  ["setproperty", { f: VF_DRAWCROSSHAIR }, { f: 1 }],
  ["renderscene"],
];

Deno.test("csqc view: a full program's UpdateView draws the engine's scene", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const read = load({ CSQC_Init: [], CSQC_UpdateView: SCENE });
      clState.clNumvisedicts = 5;
      assert(clCanUpdateCSQCView(), "UpdateView can't run");
      clUpdateCSQCView();
      assertEqual(read("n_update"), 1, "UpdateView runs once");
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.length, 1, "one view: " + JSON.stringify(log));
      const view = views[0];
      const s = csqcViewScale();
      assertEqual(view.vrect[0], 0);
      assertEqual(view.vrect[2], Math.trunc(200 * s), "VF_SIZE x the scale");
      assertEqual(view.vrect[3], Math.trunc(100 * s));
      assertEqual(view.scale, 1, "the rectangle is in pixels");
      assert(
        view.fov[0] > view.fov[1] && view.fov[1] > 0 && view.fov[0] < 180,
        "a Hor+ fov: " + view.fov,
      );
      assertEqual(view.n, 5, "MASK_ENGINE: the relink's entities");
      assertEqual(view.viewmodel, true, "MASK_VIEWMODEL: the weapon");
      assertEqual(view.world, true);
      assertEqual(clState.clNumvisedicts, 5, "the engine's list is back");
    }));
});

Deno.test("csqc view: only the masks asked for are added, and a second renderscene is ignored", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const read = load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ["addentities", { f: 2 }],
          ["setproperty", { f: VF_VIEWPORT }, { v: [0, 0, 0] }, {
            v: [100, 50, 0],
          }],
          ["setproperty", { f: VF_DRAWWORLD }, { f: 0 }],
          ["getproperty", { f: VF_DRAWWORLD }],
          ["renderscene"],
          ["renderscene"],
        ],
      });
      clState.clNumvisedicts = 5;
      const out = captured(() => clUpdateCSQCView());
      assertEqual(read("result"), 0, "VF_DRAWWORLD reads back");
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.length, 1, "one view: " + JSON.stringify(log));
      assertEqual(views[0].n, 0, "no MASK_ENGINE, no engine entities");
      assertEqual(views[0].viewmodel, true);
      assertEqual(views[0].world, false, "VF_DRAWWORLD 0");
      assert(out.includes("only one view a frame"), out);
      assertEqual(out.split("only one view").length, 2, "said once");
    }));
});

Deno.test("csqc view: properties read back, and clearscene resets them", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer(() => {
      const read = load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ["setproperty", { f: VF_MIN_Y }, { f: 7 }],
          ["getproperty", { f: VF_MIN_Y }],
        ],
        CSQC_UpdateViewLoading: [
          ["clearscene"],
          ["getproperty", { f: VF_MIN_Y }],
        ],
      });
      clUpdateCSQCView();
      assertEqual(read("result"), 7, "VF_MIN_Y");
      assertEqual(read("n_loading"), 0);
      const saved = cls.signon;
      cls.signon = 2;
      try {
        clUpdateCSQCView();
      } finally {
        cls.signon = saved;
      }
      assertEqual(read("n_loading"), 1, "UpdateViewLoading until signon ends");
      assertEqual(read("n_update"), 1);
      assertEqual(read("result"), 0, "clearscene's defaults");
    }));
});

Deno.test("csqc view: a HUD-only program is never given the view, and one with no DrawHud needs to be full", () => {
  const p = program({ CSQC_Init: [], CSQC_DrawHud: [], CSQC_UpdateView: [] });
  withIdentity({ hash: 1, size: 1 }, () => {
    try {
      assert(clLoadCSProgsFrom(() => p.data), "didn't load");
      assertEqual(clCSQCIsFull(), false);
      assertEqual(clCanUpdateCSQCView(), false, "HUD-only");
      assertEqual(clState.csqcUpdateView, null);
    } finally {
      clShutdownCSProgs();
    }
  });
  const bare = program({ CSQC_Init: [], CSQC_UpdateView: [] });
  withIdentity({ hash: 1, size: 1 }, () => {
    assert(
      clLoadCSProgsFrom(() => bare.data) === false,
      "a program with only UpdateView isn't the server's",
    );
  });
  withIdentity(NETQUAKE_DEMO, () => {
    try {
      assert(clLoadCSProgsFrom(() => bare.data), "the server's own loads");
      assert(clCanUpdateCSQCView(), "and runs");
      assert(clState.csqcUpdateView !== null, "scrUpdateScreen's hook");
    } finally {
      clShutdownCSProgs();
    }
    assertEqual(clState.csqcUpdateView, null, "gone with the program");
  });
});

Deno.test("csqc view: an error in UpdateView unloads the program and the engine's list comes back", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer(() => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [["clearscene"], ["error", "csqcview boom"]],
      });
      clState.clNumvisedicts = 4;
      let thrown = null;
      const out = captured(() => {
        try {
          clUpdateCSQCView();
        } catch (e) {
          thrown = e;
        }
      });
      assert(/Program error/.test(String(thrown)), "thrown: " + thrown);
      assert(out.includes("csqcview boom"), out);
      assertEqual(clState.clNumvisedicts, 4, "the relink's list");
      assert(clQcvm.progs === null, "unloaded");
      assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");
    }));
});
