// CSQC's HUD set (program.ts, after Ironwail): load and unload, the gates in
// status_bar.ts and status_hud.ts, and what a program may do on a server that
// isn't the player's own. The programs are
// built by synthetic_progs.ts; the engine runs headless.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
  assertNear,
} from "../../support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { nextTask } from "../../support/worker_frames.ts";
import { fakeViewRenderer } from "../../support/fake_view_renderer.ts";
import { edict } from "../../support/csqc_vm.ts";
import { makeSocket } from "../../support/make_socket.ts";
import { makeModel } from "../../support/render_fakes.ts";
import { required } from "../../support/required.ts";
import { evalOnServer } from "../../support/server_eval.ts";
import { stubWindow } from "../../support/stub_window.ts";
import {
  parm,
  ProgsWriter,
  type Statement,
} from "../../support/synthetic_progs.ts";
import type { RenderFrame } from "../../../src/platform/ports/view_port.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
import {
  csdlForget,
  csdlPhase,
  csdlStart,
} from "../../../src/client/net/csprogs_download.ts";
import {
  csprogsCacheInstall,
  csprogsCachePort,
} from "../../../src/platform/ports/csprogs_cache_port.ts";
import {
  cl_nocsqc,
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clCanUpdateCSQCView,
  clCsprogsDownloadFrame,
  clCSQCIsFull,
  clCSQCSignonBegun,
  clDrawCSQCHud,
  clHasCSQCHud,
  clLoadCSProgs,
  clLoadCSProgsFrom,
  clShutdownCSProgs,
  clUpdateCSQCView,
  csqcIsDownloaded,
  csqcIsPageGame,
  csqcPauseWish,
} from "../../../src/client/csqc/program.ts";
import {
  csqcView,
  csqcViewAdd,
  csqcViewAddEntities,
  csqcViewBeginFrame,
  csqcViewBindTarget,
  csqcViewClearScene,
  csqcViewEndFrame,
  csqcViewRender,
  csqcViewScale,
  MASK_ENGINE,
  VF_ANGLES,
  VF_ANGLES_X,
  VF_CL_VIEWANGLES,
  VF_CL_VIEWANGLES_Y,
  VF_CL_VIEWANGLES_Z,
  VF_DRAWCROSSHAIR,
  VF_DRAWWORLD,
  VF_MIN,
  VF_MIN_Y,
  VF_ORIGIN,
  VF_SIZE,
  VF_SKYROOM_CAMERA,
  VF_VIEWPORT,
} from "../../../src/client/csqc/view.ts";
import {
  csqcTargetClear,
  VF_RT_DESTCOLOUR0,
} from "../../../src/client/csqc/target.ts";
import { drawCachePicQC } from "../../../src/ui/pics.ts";
import { PICFLAG_NOLOAD } from "../../../src/platform/ports/draw_flags.ts";
import {
  csqcSkinCount,
  csqcSkinOf,
  SKIN_RGB,
} from "../../../src/client/csqc/skin.ts";
import { SIGNONS } from "../../../src/host/client_port.ts";
import { rRefdef } from "../../../src/render/frontend/refdef.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { angleVectors } from "../../../src/sim/mathlib.ts";
import { cl, cls, clVisedicts } from "../../../src/client/session.ts";
import { EFLAGS_VIEWMODEL } from "../../../src/sim/limits.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import { comBlockChecksum } from "../../../src/util/mdfour.ts";
import {
  clc_icaro_ext,
  clc_stringcmd,
  clcfte_qcrequest,
  CSQC_ENT_REMOVE,
  PEXT2_REPLACEMENTDELTAS,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  svc_icaro_teleport,
  svc_setangle,
  svc_stufftext,
  svc_temp_entity,
  svc_updatecolors,
  svc_updatename,
  svcdp_csqcentities,
  svcfte_cgamepacket,
} from "../../../src/net/protocol/protocol_defs.ts";
import { clFte } from "../../../src/client/net/fte.ts";
import {
  msgBeginReading,
  msgReadByte,
  msgState,
} from "../../../src/net/msg_read.ts";
import { SizeBuf } from "../../../src/net/sizebuf.ts";
import { ca_connected } from "../../../src/host/client_port.ts";
import { clState } from "../../../src/client/client_state.ts";
import {
  csqcLocNearest,
  csqcLocParse,
} from "../../../src/client/csqc/location.ts";
import { csqcInput } from "../../../src/client/csqc/input.ts";
import { prPtrGetU8 } from "../../../src/vm/pointer.ts";

import { csqcHostcacheSetSource } from "../../../src/client/csqc/host_cache.ts";
import { clFrame } from "../../../src/client/frame.ts";
import {
  clAcknowledgeMove,
  clGetFrame,
  clResetPrediction,
  clStoreCommand,
} from "../../../src/client/predict/prediction.ts";
import { storageRegisterSettings } from "../../../src/platform/ports/storage_port.ts";
import { shellPort } from "../../../src/platform/ports/shell_port.ts";
import {
  csqcFontClear,
  csqcFontDraw,
  csqcFontFind,
  csqcFontLoad,
  csqcFontSetBackend,
  csqcFontWidth,
} from "../../../src/client/csqc/font.ts";
import { d2dBeginFrame } from "../../../src/ui/draw2d.ts";
import { clSetProtocol } from "../../../src/client/net/parse/message.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import {
  clClearStuffText,
  clParseStuffText,
} from "../../../src/client/net/parse/stufftext.ts";
import {
  cbufExecute,
  cbufIsEmpty,
  cmdExecuteString,
  cmdFindCommand,
  cmdFromServer,
} from "../../../src/console/cmd.ts";
import {
  type CmdSource,
  srcClient,
  srcCommand,
} from "../../../src/console/cmd_state.ts";
import {
  cvarFindVar,
  cvarRestoreServerChanges,
  cvarSet,
  cvarVariableString,
} from "../../../src/console/cvar.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { Client, sv, svs } from "../../../src/server/state.ts";
import {
  svCsqcActive,
  svCsqcSnapshot,
  svCsqcWriteEntities,
} from "../../../src/server/csqc.ts";
import {
  svExecuteUserCommand,
  svReadQcRequest,
} from "../../../src/server/client_messages.ts";
import { serverState } from "../../support/server_state.ts";
import { addStoredPak } from "../../support/stored_pak.ts";
import { prAllocEdicts, prLoadProgs } from "../../../src/vm/progs_init.ts";
import { prExtfields } from "../../../src/vm/edict.ts";
import { hostEnableCsqcF } from "../../../src/server/commands/cheats.ts";
import { prInitBuiltins } from "../../../src/server/builtins/server_builtins.ts";
import {
  clQcvm,
  prGlobalStruct,
  prProfile,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../../../src/vm/progs.ts";
import { prSetStringsData } from "../../../src/vm/progs_strings.ts";
import {
  comAddVirtualFile,
  comFindFile,
  comLoadFile,
} from "../../../src/fs/game_files.ts";
import { pr_checkextension } from "../../../src/vm/progs_init.ts";
import {
  prClientQcextensions,
  prQcextensions,
} from "../../../src/vm/builtins/extensions.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { netMessage } from "../../../src/net/framing.ts";
import { clParseServerMessage } from "../../../src/client/net/parse/message.ts";
import { edAlloc, edFindFunctionIndex, edFree } from "../../../src/vm/edict.ts";
import { prExecuteProgram } from "../../../src/vm/exec.ts";
import { type Edict, prEdictToProg } from "../../../src/vm/edict_mem.ts";
import {
  K_ALT,
  K_ESCAPE,
  K_F10,
  K_F11,
  K_F12,
  K_MOUSE1,
  K_SHIFT,
  key_console,
  key_game,
  key_menu,
} from "../../../src/platform/key_codes.ts";
import {
  KEY_BINDMAPS,
  keyKeynumToString,
} from "../../../src/console/keys/tables.ts";
import { keyEvent, keyOfferTouch } from "../../../src/console/keys/keys.ts";
import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
} from "../../../src/ui/canvas.ts";
import { d8to24table } from "../../../src/platform/vid_state.ts";
import { inWebPort } from "../../../src/platform/ports/in_web_port.ts";
import { inAttack } from "../../../src/client/input.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import {
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
  ev_void,
  OFS_PARM0,
  OFS_RETURN,
  OP_ADD_F,
  OP_CALL0,
  OP_CALL2,
  OP_DONE,
  OP_RETURN,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_S,
  OP_STORE_V,
} from "../../../src/vm/opcodes.ts";
import {
  sbarDraw,
  sbarGetFootprint,
  sbarIntermissionOverlay,
} from "../../../src/games/quake/status_bar.ts";
import {
  scrHudLayoutChanged,
  scrHudLines,
} from "../../../src/games/quake/status_hud.ts";
import { sbarState } from "../../../src/games/quake/status_bar_state.ts";
import { STAT_HEALTH } from "../../../src/games/quake/constants.ts";
import { withWorkletSound } from "../../support/fake_audio.ts";
import { csqcListener } from "../../../src/client/csqc/effects.ts";
import { sReverbPicked, sReverbSelect } from "../../../src/audio/reverb.ts";
import { sStreamQueued } from "../../../src/audio/stream.ts";

// hostInit runs once per process; the tests share this host and run in order
// the server runs in its Worker, with the dev entry, whose eval reads and
// writes what the server holds
await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, {
    pak,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../../../apps/headless/dev/server_worker_entry.ts",
      import.meta.url,
    ),
    menuPorts: null,
  })
);
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

stubWindow({ devicePixelRatio: 1 });

// builtin numbers the programs use; 999 is pfFixme. A name that isn't here is
// bound by name, as one with 0 is
const BUILTINS: Record<string, number> = {
  error: 10,
  objerror: 11,
  ftos: 26,
  etos: 65,
  cprint: 338,
  getentitytoken: 355,
  print: 339,
  keynumtostring: 340,
  stringtokeynum: 341,
  getkeybind: 342,
  setkeybind: 630,
  getbindmaps: 631,
  setbindmaps: 632,
  isdemo: 349,
  SetListener: 351,
  isserver: 350,
  serverkey: 354,
  findkeysforcommand: 521,
  fopen: 110,
  fclose: 111,
  fgets: 112,
  fputs: 113,
  search_begin: 444,
  search_getsize: 446,
  break: 6,
  cvar: 45,
  localcmd: 46,
  setpause: 531,
  cvar_set: 72,
  registercommand: 352,
  spawn: 14,
  sendevent: 359,
  readbyte: 360,
  readchar: 361,
  readshort: 362,
  readlong: 363,
  readcoord: 364,
  readangle: 365,
  readstring: 366,
  readfloat: 367,
  readentitynum: 368,
  num_for_edict: 512,
  ReadPicture: 501,
  clearscene: 300,
  addentities: 301,
  setproperty: 303,
  setcustomskin: 376,
  loadcustomskin: 377,
  applycustomskin: 378,
  releasecustomskin: 379,
  renderscene: 304,
  getproperty: 309,
  strtrim: 0,
  digest_hex: 639,
  callfunction: 605,
  isfunction: 607,
  checkbuiltin: 0,
  builtin_find: 100,
  registercvar: 93,
  buf_create: 460,
  bufstr_add: 468,
  bufstr_get: 466,
  checkextension: 99,
  fixme: 999,
  // by name: no number of their own
  queueaudio: 0,
  getqueuedaudiotime: 0,
  setup_reverb: 0,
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
  "n_ent",
  "n_entrm",
  "n_event",
  "n_spawn",
  "n_temp",
  "n_world",
  "n_pinfo",
  "n_sinfo",
  "n_render",
  "n_gamecmd",
  "n_setang",
  "n_link",
  "result",
];
// the return value of the nth call of a function, whatever function it is in
const RESULTS = 10;

/** What a call passes to a builtin: a string, an edict reference, or: */
type Arg =
  | string
  | number
  /** a float */
  | { f: number }
  /** a vector */
  | { v: readonly [number, number, number] }
  /** the last call's return, as a string or a float */
  | { prev: "s" | "f" }
  /** a float global of the program */
  | { global: string }
  | { self: true }
  /**
   * the function's own parm `arg`: its string, or with `f` its float, `k`
   * being the component of a vector
   */
  | { arg: number; f?: true; k?: number };

type Call = [builtin: string, ...args: Arg[]];

interface FunctionSpec {
  calls: Call[];
  /** The float the function returns */
  returns?: number;
  /** Leaves the last call's entity in self, as CSQC_Ent_Spawn must */
  selfFromLast?: boolean;
}

/** A program's CSQC functions: what each calls, by its name */
type Functions = Record<string, Call[] | FunctionSpec>;

/** Reads a float global of the loaded program */
type Reader = (name: string) => number;

/**
 * A program with the given CSQC functions. Each counts its runs in a global;
 * "result" holds the last call's return.
 */
function program(functions: Functions, { crc = PROGHEADER_CRC } = {}) {
  const w = new ProgsWriter();
  const ofs: Record<string, number> = {};
  for (const name of COUNTERS) ofs[name] = w.global(name, 2);
  const one = w.float(1);
  const builtins: Record<string, number> = {};
  const counter: Record<string, string> = {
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
    CSQC_Ent_Update: "n_ent",
    CSQC_Ent_Remove: "n_entrm",
    CSQC_Parse_Event: "n_event",
    CSQC_Ent_Spawn: "n_spawn",
    CSQC_Parse_TempEntity: "n_temp",
    CSQC_WorldLoaded: "n_world",
    CSQC_PlayerInfoChanged: "n_pinfo",
    CSQC_ServerInfoChanged: "n_sinfo",
    CSQC_RendererRestarted: "n_render",
    GameCommand: "n_gamecmd",
    CSQC_Parse_SetAngles: "n_setang",
    CSQC_ConsoleLink: "n_link",
  };
  for (let i = 0; i < RESULTS; i++) ofs["r" + i] = w.global("r" + i, 2, 3);
  for (const name of ["clientcommandframe", "servercommandframe"]) {
    ofs[name] = w.global(name, ev_float);
  }
  ofs.view_angles = w.global("view_angles", ev_vector, 3);
  // the parms a function is called with, copied before a call overwrites them
  const incoming = w.global(null, 0, 12);
  ofs.incoming = incoming;

  for (const [fname, spec] of Object.entries(functions)) {
    const { calls, returns, selfFromLast = false }: FunctionSpec =
      Array.isArray(spec) ? { calls: spec } : spec;
    const body: Statement[] = [[
      OP_ADD_F,
      ofs[counter[fname]],
      one,
      ofs[counter[fname]],
    ]];
    for (let i = 0; i < 4; i++) {
      body.push([OP_STORE_V, parm(i), incoming + i * 3]);
    }
    let callNumber = 0;
    for (const [name, ...args] of calls) {
      builtins[name] ??= w.builtin(name, BUILTINS[name] ?? 0);
      args.forEach((arg, i) => {
        if (typeof arg === "object") {
          if ("arg" in arg) {
            body.push([
              arg.f === true ? OP_STORE_F : OP_STORE_S,
              incoming + arg.arg * 3 + (arg.k ?? 0),
              parm(i),
            ]);
          } else if ("self" in arg) {
            body.push([OP_STORE_ENT, 28, parm(i)]);
          } else if ("global" in arg) {
            body.push([OP_STORE_F, ofs[arg.global], parm(i)]);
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
      if (callNumber < RESULTS) {
        body.push([OP_STORE_V, OFS_RETURN, ofs["r" + callNumber]]);
      }
      callNumber++;
    }
    // CSQC_Ent_Spawn's entity is self
    if (selfFromLast) body.push([OP_STORE_ENT, OFS_RETURN, 28]);
    // OP_DONE returns what is at global 0: a return value needs OP_RETURN
    body.push(
      returns !== undefined ? [OP_RETURN, w.float(returns)] : [OP_DONE],
    );
    w.function(fname, {}, () => body);
  }

  return { data: w.build({ crc }), ofs };
}

type Program = ReturnType<typeof program>;

/** Loads a program as csprogs.dat; returns the reader of its globals */
function load(functions: Functions): Reader {
  const p = program(functions);
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
    "the program didn't load",
  );
  return (name) => clQcvm.prGlobalsFloat[p.ofs[name]];
}

// Runs fn with the client on a remote connection (any socket but loopback).
// Nothing here runs a frame, so the fake socket is never used.
function asRemote<T>(fn: () => T): T {
  const saved = cls.netcon;
  cls.netcon = makeSocket({ address: "wss://host.example/room" });
  try {
    return fn();
  } finally {
    cls.netcon = saved;
  }
}

/** Runs fn; returns its result and the console text, refusals included */
function withConsole<T>(fn: () => T): { result: T; out: string } {
  const lines: string[] = [];
  cmdExecuteString("developer 1", srcCommand);
  conSetAgentHook((txt) => lines.push(txt));
  try {
    const result = fn();
    return { result, out: lines.join("") };
  } finally {
    conSetAgentHook(null);
    cmdExecuteString("developer 0", srcCommand);
  }
}

/** The console text of fn */
const captured = (fn: () => void): string => withConsole(fn).out;

/**
 * Loads a program whose CSQC_Init makes calls, and runs the command buffer,
 * all remote or not. Returns the console text and the bytes forwarded to the
 * server.
 */
function runInit(calls: Call[], remote: boolean) {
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
const engineDraws: string[] = [];
TC_BindClient({
  drawCharacter: () => engineDraws.push("char"),
  drawCachePic: (name: string) => {
    engineDraws.push(name);
    return null;
  },
});

/** fn with the player dead, so the classic HUD draws the solo scoreboard */
function withHud(
  { health = 0, gametype = 0 }: { health?: number; gametype?: number },
  fn: () => void,
) {
  const saved = [cl.stats[STAT_HEALTH], cl.gametype] as const;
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
  const badCrc = program({ CSQC_DrawHud: [] }, { crc: 54730 }).data;
  const tried = (files: Record<string, ArrayBuffer>) => {
    const read: string[] = [];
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
    assertEqual(keyState.keybindings[K_F12], "impulse 9", "local bind");
  } finally {
    cmdExecuteString("unbind F12", srcCommand);
  }
});

/** Loads a program as clLoadCSProgsFrom does, with its provenance given */
function loadFrom(
  functions: Functions,
  downloaded: boolean,
  own: boolean,
  file = "csprogs.dat",
): Reader {
  const p = program(functions);
  assert(
    clLoadCSProgsFrom((f) => f === file ? p.data : null, downloaded, own),
    "the program didn't load",
  );
  return (name) => clQcvm.prGlobalsFloat[p.ofs[name]];
}

Deno.test("csqc Escape: the page's own game's program is offered every one, any other program's the first of a row", () => {
  const savedDest = keyState.keyDest;
  const esc = () => {
    keyEvent(K_ESCAPE, true);
    keyEvent(K_ESCAPE, false);
  };
  const offered = (
    functions: Functions,
    downloaded: boolean,
    own: boolean,
    file?: string,
    presses = 2,
  ) => {
    // another key, so that no Escape is "in a row" with an earlier test's
    keyState.keyDest = key_game;
    keyEvent(97, true);
    keyEvent(97, false);
    const g = loadFrom(functions, downloaded, own, file);
    try {
      const dests: string[] = [];
      for (let i = 0; i < presses; i++) {
        esc();
        dests.push(keyState.keyDest === key_game ? "game" : "menu");
        keyState.keyDest = key_game;
      }
      return g("n_input") + " " + dests.join();
    } finally {
      clShutdownCSProgs();
      keyState.keyDest = savedDest;
    }
  };
  const takes: Functions = {
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 1 },
  };
  const declines: Functions = {
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 0 },
  };
  // each press is a down and a release the program hears: 2 per press it took
  assertEqual(
    offered(takes, false, true),
    "4 game,game",
    "own: both, and the game stays",
  );
  // not own: the first only; the second is the engine's menu
  assertEqual(offered(takes, false, false), "2 game,menu", "the usual rule");
  // the proofs of origin: a downloaded program, or one from progs.dat, is never own
  assertEqual(offered(takes, true, true), "2 game,menu", "downloaded");
  assertEqual(
    offered(takes, false, true, "progs.dat"),
    "2 game,menu",
    "progs.dat",
  );
  // a program that declines still gets the engine's menu
  assertEqual(
    offered(declines, false, true, "csprogs.dat", 1),
    "1 menu",
    "declined",
  );
  // the key's flag goes with the program
  loadFrom(takes, false, true);
  assertEqual(keyState.csqcKeyOwn, true, "set while it runs");
  clShutdownCSProgs();
  assertEqual(keyState.csqcKeyOwn, false, "and gone with it");
  // Shift+Escape is the console's, for any program, and never offered
  const g = loadFrom(takes, false, true);
  try {
    keyState.keyDest = key_game;
    keyEvent(K_SHIFT, true);
    keyEvent(K_ESCAPE, true);
    keyEvent(K_ESCAPE, false);
    keyEvent(K_SHIFT, false);
    assertEqual(
      keyState.keyDest,
      key_console,
      "Shift+Escape opens the console",
    );
    assertEqual(g("n_input"), 2, "only Shift's press and release were offered");
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
  }
});

Deno.test("csqc Escape: only the page's game directory, with the site's file, is the page's own game", () => {
  const doc = (content: string | null) => {
    const meta: Partial<Element> = { getAttribute: () => content };
    const page: Partial<Document> = {
      querySelector: () => content === null ? null : meta as Element,
    };
    return page as Document;
  };
  assertEqual(csqcIsPageGame(doc("Mine"), "mine"), true, "named by the page");
  assertEqual(
    csqcIsPageGame(doc("mine"), "other"),
    false,
    "a link's or added game",
  );
  assertEqual(
    csqcIsPageGame(doc(null), "mine"),
    false,
    "a page built for no game",
  );
  assertEqual(
    csqcIsPageGame(doc("mine"), null),
    false,
    "a file nobody can vouch for",
  );
  assertEqual(csqcIsPageGame(undefined, "mine"), false, "no page");
});

Deno.test("csqc setpause compares with the request in flight, then the client's state", () => {
  const was = cl.paused;
  const before = cls.message.cursize;
  const g = load({ CSQC_DrawHud: [] });
  /** the program's setpause(v): what the server is sent, or "" */
  const ask = (v: number) => {
    const start = cls.message.cursize;
    prSwitchQCVM(clQcvm);
    try {
      clQcvm.prGlobalsFloat[OFS_PARM0] = v;
      clQcvm.prBuiltins[531]();
    } finally {
      prSwitchQCVM(null);
    }
    cbufExecute();
    let sent = "";
    for (let i = start; i < cls.message.cursize; i++) {
      sent += String.fromCharCode(cls.message.data[i]);
    }
    cls.message.cursize = start;
    const at = sent.indexOf("setpause ");
    return at === -1 ? "" : sent[at + 9];
  };
  /** the server's svc_setpause */
  const answer = (v: number) => {
    cl.paused = v;
    clState.csqcSetpause?.(v);
  };
  const asks = (...vs: number[]) =>
    vs.map(ask).join(",").replace(/,+/g, ",").replace(/^,|,$/g, "");
  try {
    assert(g !== null, "loaded");
    cl.paused = 0;
    answer(0);
    assertEqual(asks(1, 1), "1", "twice");
    assertEqual(asks(0), "0", "closed before the answer: a 0 follows the 1");
    assertEqual(asks(0), "", "and once");
    answer(0);
    assertEqual(asks(1, 0, 1), "1,0,1", "open, close, open before any answer");
    answer(1);
    assertEqual(asks(1), "", "paused already");
    assertEqual(asks(7), "", "any non-zero is 1");
    assertEqual(csqcPauseWish(), 1, "the wish, though nothing was sent");
    assertEqual(asks(0), "0", "unpause once");
    assertEqual(csqcPauseWish(), 0, "the wish follows the program");
    assertEqual(asks(0), "");
    answer(0);
    // an answer to what it asked keeps the wish; one nothing explains (the
    // player's pause key) ends a stale one
    assertEqual(asks(1), "1");
    answer(1);
    assertEqual(csqcPauseWish(), 1, "answered as asked");
    answer(0);
    assertEqual(csqcPauseWish(), -1, "the player's own unpause");
    answer(0);
    // the player's own PAUSE key paused, then unpaused, between
    assertEqual(asks(1), "1");
    answer(1);
    answer(0); // the key
    assertEqual(asks(1), "1", "asked again after the player's unpause");
    answer(1);
    // a refusal is no answer, and isn't repeated each frame
    answer(0);
    assertEqual(asks(1, 1, 1, 1), "1", "a refused request is sent once");
    assertEqual(csqcPauseWish(), 1, "the wish of a refused request");
    // the program going clears the request in flight and the wish
    clShutdownCSProgs();
    assertEqual(csqcPauseWish(), -1, "gone with the program");
    cl.paused = 0;
    load({ CSQC_DrawHud: [] });
    assertEqual(asks(1), "1", "a new program asks afresh");
    // a demo's pause is the player's
    const demo = cls.demoplayback;
    cls.demoplayback = true;
    try {
      answer(0);
      assertEqual(asks(1), "", "demo");
    } finally {
      cls.demoplayback = demo;
    }
  } finally {
    clShutdownCSProgs();
    cl.paused = was;
    cls.message.cursize = before;
  }
});

Deno.test("csqc trust: a remote server's localcmd is filtered, cmd allowed", () => {
  const binding = keyState.keybindings[K_F11];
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
    assertEqual(keyState.keybindings[K_F11], binding, text + " rebound F11");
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
  const calls: Call[] = [
    ["localcmd", 'bind F10 "impulse 7"\n'],
    ["localcmd", "cmd csqcping\n"],
    ["localcmd", "bf;cmd say b\n"],
  ];
  try {
    for (const remote of [false, true]) {
      cls.signon = 1;
      cls.message.cursize = before;
      const at = (fn: () => void) => remote ? asRemote(fn) : fn();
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
          assertEqual(
            keyState.keybindings[K_F10],
            "impulse 7",
            "a plain line was held",
          );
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

const withoutSize = (out: string) =>
  out.replace(/^Programs occupy \d+K\.\n/, "");

/** The server's csprogs.dat, and the stream it is told in */
interface Identity {
  hash: number;
  size: number;
  demo?: boolean;
  protocol?: number;
}

/** Runs fn with the server's csprogs.dat identity and the stream's protocol set */
function withIdentity<T>(
  { hash, size, demo = false, protocol = PROTOCOL_ICARO }: Identity,
  fn: () => T,
): T {
  const saved = [
    clIcaro.csprogsHash,
    clIcaro.csprogsSize,
    cls.demoplayback,
    cl.protocol,
  ] as const;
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
  const init: Call[] = [["ftos", { arg: 0, f: true }], ["print", {
    prev: "s",
  }]];
  const p = program({
    CSQC_Init: init,
    CSQC_DrawHud: [],
    CSQC_Parse_StuffCmd: [],
  });
  const bytes = new Uint8Array(p.data);
  const hash = comBlockChecksum(bytes);
  const size = bytes.length;
  const loaded = (identity: Identity) =>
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
    key: string,
  ): Call[] => [["serverkey", key], ["print", { prev: "s" }], ["print", "|"]];
  const calls: Call[] = [...ask("*csprogs"), ...ask("*csprogssize")];
  const run = (identity: Identity) =>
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
  const stuff = (id: Identity, text: string) =>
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
  const binding = keyState.keybindings[K_F11];
  const calls: Call[] = [["localcmd", "bind F11 quit\n"]];
  for (const remoteAtLoad of [true, false]) {
    const at = (remote: boolean, fn: () => void) =>
      remote ? asRemote(fn) : fn();
    at(remoteAtLoad, () => load({ CSQC_DrawHud: calls }));
    try {
      at(!remoteAtLoad, () => {
        clDrawCSQCHud(false, false);
        cbufExecute();
      });
    } finally {
      clShutdownCSProgs();
    }
    assertEqual(
      keyState.keybindings[K_F11],
      binding,
      "remote at load " + remoteAtLoad,
    );
  }
});

Deno.test("csqc trust: cvar_set", () => {
  const sensitivity = required(cvarFindVar("sensitivity"));
  const skyfog = required(cvarFindVar("r_skyfog"));
  const saved = [sensitivity.string, skyfog.string];
  const calls: Call[] = [
    ["cvar_set", "sensitivity", "9"],
    ["cvar_set", "r_skyfog", "0.125"],
  ];
  try {
    const r = runInit(calls, true);
    assertEqual(sensitivity.string, saved[0], "not SERVER_OK");
    assert(r.out.includes("Server tried to set sensitivity"), r.out);
    assertEqual(skyfog.string, "0.125", "SERVER_OK");
    assert(cmdFromServer() === false, "flag left set");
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
    assertEqual(g("result"), cvarFindVar("sensitivity")?.value, "cvar");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc: a client with no renderer, cl_nocsqc or no extensions loads none", async () => {
  const csprogs = new Uint8Array(program({ CSQC_DrawHud: [] }).data);
  comAddVirtualFile("csprogs.dat", csprogs);
  // and the server's, in its Worker, for the maps that spawn after
  await evalOnServer(serverWorker, async (load, bytes) => {
    const { comAddVirtualFile } = await load("src/fs/game_files.ts");
    comAddVirtualFile("csprogs.dat", new Uint8Array(bytes));
  }, Array.from(csprogs));
  assert(clState.clRenderer === null, "headless has a renderer");
  clLoadCSProgs();
  assert(clQcvm.progs === null, "headless loaded a program");

  clState.clRenderer = fakeViewRenderer({});
  try {
    for (
      const [cvar, off] of [
        [cl_nocsqc, "1"],
        [pr_checkextension, "0"],
      ] as const
    ) {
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

/** The size and hash of the csprogs.dat the server spawned with */
const serverCsprogs = () =>
  evalOnServer(serverWorker, async (load) => {
    const { sv } = await load("src/server/state.ts");
    return { size: sv.csprogsSize, hash: sv.csprogsHash };
  });

Deno.test("csqc identity: a server hashes the csprogs.dat its map spawned with", async () => {
  // the virtual file above is in the search path, and the map spawns again
  await headlessMap(GD_BASE_MAPS.hub);
  const file = new Uint8Array(required(comLoadFile("csprogs.dat")));
  const { size, hash } = await serverCsprogs();
  assertEqual(size, file.length, "size");
  assertEqual(hash, comBlockChecksum(file), "hash");
});

Deno.test("csqc download: a client with none of the server's program gets it over the connection and runs it as the server's code", async () => {
  // the virtual csprogs.dat above is the server's: the hello names it
  await headlessMap(GD_BASE_MAPS.hub);
  const file = new Uint8Array(required(comLoadFile("csprogs.dat")));
  assertEqual(clIcaro.csprogsSize, file.length, "the hello's size");
  const saved = {
    get: csprogsCachePort.get,
    put: csprogsCachePort.put,
    renderer: clState.clRenderer,
  };
  const puts: [hash: number, size: number, data: Uint8Array][] = [];
  csprogsCacheInstall({
    ...csprogsCachePort,
    get: () => Promise.resolve(null),
    put: (hash, size, data) => {
      puts.push([hash, size, data]);
      return Promise.resolve();
    },
  });
  try {
    clShutdownCSProgs();
    csdlForget();
    assert(!csqcIsDownloaded(), "nothing loaded yet");
    csdlStart();
    // frames of a client with no renderer, which can't load it (as at signon)
    for (let i = 0; i < 500 && csdlPhase() !== "ready"; i++) {
      headlessFrame();
      await nextTask();
    }
    assertEqual(csdlPhase(), "ready", "the program never came");
    assert(!csqcIsDownloaded(), "loaded with no renderer");
    // a page's stored pak, whose model the program may precache at once
    await addStoredPak([["progs/__csdl.mdl", new Uint8Array(1)]]);
    clState.clRenderer = fakeViewRenderer({});
    clCsprogsDownloadFrame();
    assert(!csqcIsDownloaded(), "loaded before the models came");
    for (let i = 0; i < 100 && !csqcIsDownloaded(); i++) {
      await nextTask();
      clCsprogsDownloadFrame();
    }
    assert(comFindFile("progs/__csdl.mdl") !== null, "the model is held");
    assert(csqcIsDownloaded(), "not loaded once it could be");
    assert(clCSQCIsFull(), "the server's program runs as the server's own");
    assertEqual(puts.length, 1, "kept in the cache");
    const { hash } = await serverCsprogs();
    assertEqual(puts[0][0], hash >>> 0, "by the hello's hash");
    assertEqual(puts[0][2].join(), file.join(), "the file the server hashed");
  } finally {
    clShutdownCSProgs();
    csdlForget();
    csprogsCacheInstall({
      ...csprogsCachePort,
      get: saved.get,
      put: saved.put,
    });
    clState.clRenderer = saved.renderer;
  }
});

Deno.test("csqc download: a server refuses an identity that isn't the program it spawned with", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const saved = [clIcaro.csprogsHash, csprogsCachePort.get] as const;
  csprogsCacheInstall({
    ...csprogsCachePort,
    get: () => Promise.resolve(null),
  });
  // why the client gave up: the server's refusal, not a program it sent
  const printed: string[] = [];
  conSetAgentHook((txt) => printed.push(txt));
  try {
    clShutdownCSProgs();
    csdlForget();
    clIcaro.csprogsHash = (clIcaro.csprogsHash ^ 1) >>> 0; // not the server's
    csdlStart();
    const phases: string[] = [];
    for (let i = 0; i < 500 && phases.at(-1) !== "idle"; i++) {
      headlessFrame();
      await nextTask();
      phases.push(csdlPhase());
    }
    assert(phases.includes("receiving"), "it asked: " + phases.join());
    assertEqual(phases.at(-1), "idle", "and was refused, not left waiting");
    assert(!csqcIsDownloaded(), "nothing loaded");
    const why = printed.join("");
    assert(why.includes("csprogs.dat download: the server won't send it"), why);
  } finally {
    conSetAgentHook(null);
    clIcaro.csprogsHash = saved[0];
    csprogsCacheInstall({ ...csprogsCachePort, get: saved[1] });
    csdlForget();
  }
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
      cvarFindVar("csqctest_badfn")?.string,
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
    const functions: Record<string, Call[]> = {
      CSQC_Init: [["registercommand", "csqctest_error"]],
      CSQC_DrawHud: [],
      CSQC_Shutdown: [],
    };
    functions[where].push(["fixme"]);

    let thrown: unknown = null;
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

  let thrown: unknown = null;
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

  let thrown: unknown = null;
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
function typed(line: string, source: CmdSource = srcCommand) {
  return captured(() => cmdExecuteString(line, source));
}

Deno.test("csqc hooks: a registered command's line is the program's, else gamecode isn't running", () => {
  const calls: Call[] = [["print", "[cmd "], ["print", { arg: 0 }], [
    "print",
    "]",
  ]];
  const init: Call[] = [["registercommand", "csqctest_a"]];
  const g = load({
    CSQC_Init: init,
    CSQC_DrawHud: [],
    CSQC_ConsoleCommand: { calls, returns: 1 },
  });
  try {
    assertEqual(typed("csqctest_a one two"), "[cmd csqctest_a one two]");
    assertEqual(g("n_cmd"), 1);
    // a line a client sent is never the program's
    assert(
      !typed("csqctest_a", srcClient).includes("[cmd"),
      "offered a client's line",
    );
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
  const swallow = (returns: number) =>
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
  const printed: Call[] = [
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
    assertExists(hook, "no hook");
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
    assertEqual(
      captured(() => required(clState.csqcParseCenterPrint)("hi")),
      "hi",
    );
    assertEqual(g("n_center"), 1);
    assertEqual(required(clState.csqcParseDamage)(3, 4, 5, 6, 7), true);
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
    assertEqual(required(clState.csqcParseDamage)(1, 2, 3, 4, 5), false);
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc hooks: keys are offered to CSQC_InputEvent, never the console's", () => {
  const key = (down: boolean, k: number) => keyEvent(k, down);
  const g = load({
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 1 },
  });
  const savedDest = keyState.keyDest;
  const savedBinding = keyState.keybindings[113];
  const savedTilde = keyState.keybindings[96];
  try {
    keyState.keyDest = key_game;
    keyState.keybindings[113] = "echo csqctest_key";
    keyState.keybindings[96] = "toggleconsole";
    while (!cbufIsEmpty()) cbufExecute();

    key(true, 113);
    assertEqual(g("n_input"), 1, "a key down in the game");
    assert(cbufIsEmpty(), "the binding ran for a swallowed key");
    key(false, 113);
    assertEqual(g("n_input"), 2, "a key up");

    key(true, 96); // the console's key
    key(false, 96);
    assertEqual(g("n_input"), 2, "the console's key offered");

    // only a release is offered outside the game
    keyState.keyDest = key_console;
    key(true, 113);
    assertEqual(g("n_input"), 2, "a key down in the console");
    key(false, 113);
    assertEqual(g("n_input"), 3);
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    keyState.keybindings[113] = savedBinding;
    keyState.keybindings[96] = savedTilde;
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
    keyState.keybindings[113] = "echo csqctest_key";
    key(true, 113);
    assertEqual(g2("n_input"), 1);
    assert(!cbufIsEmpty(), "the binding didn't run");
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    keyState.keybindings[113] = savedBinding;
    key(false, 113);
    while (!cbufIsEmpty()) cbufExecute();
  }
});

Deno.test("csqc hooks: the program may take Escape once, and the next in a row opens the menu", () => {
  const g = load({
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 1 },
  });
  const savedDest = keyState.keyDest;
  try {
    keyState.keyDest = key_game;
    keyEvent(K_ESCAPE, true);
    assertEqual(g("n_input"), 1, "the press is offered");
    assertEqual(keyState.keyDest, key_game, "taken: no menu");
    keyEvent(K_ESCAPE, false);
    assertEqual(g("n_input"), 2, "and its release");
    // another key between: the next Escape is offered again
    keyEvent(113, true);
    keyEvent(113, false);
    keyEvent(K_ESCAPE, true);
    keyEvent(K_ESCAPE, false);
    assertEqual(g("n_input"), 6, "offered after another key");
    assertEqual(keyState.keyDest, key_game);
    // so does a finger the program was offered
    keyOfferTouch(true, 1);
    keyOfferTouch(false, 1);
    keyEvent(K_ESCAPE, true);
    keyEvent(K_ESCAPE, false);
    assertEqual(g("n_input"), 10, "offered after a tap");
    assertEqual(keyState.keyDest, key_game);
    // a second in a row isn't offered: the engine's own
    keyEvent(K_ESCAPE, true);
    keyEvent(K_ESCAPE, false);
    assertEqual(g("n_input"), 10, "the second in a row isn't offered");
    assert(keyState.keyDest !== key_game, "it opened the menu");
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    while (!cbufIsEmpty()) cbufExecute();
  }
});

Deno.test("csqc hooks: a key press gives CSQC_InputEvent the character it types", () => {
  const g = load({
    CSQC_DrawHud: [],
    CSQC_InputEvent: { calls: [], returns: 1 },
  });
  const savedDest = keyState.keyDest;
  const savedShift = keyState.shiftDown;
  // the second parameter's x, as FTEQW's CSQC_KeyPress sets it
  const unicode = () => clQcvm.prGlobalsFloat[OFS_PARM0 + 6];
  try {
    keyState.keyDest = key_game;
    keyEvent(110, true);
    assertEqual(g("n_input"), 1);
    assertEqual(unicode(), 110, "'n'");
    keyEvent(110, false);
    assertEqual(unicode(), 0, "a release types nothing");
    keyState.shiftDown = true;
    keyEvent(110, true);
    assertEqual(unicode(), 78, "shift 'n' is 'N'");
    keyEvent(110, false);
    keyState.shiftDown = false;
    keyEvent(K_MOUSE1, true);
    assertEqual(unicode(), 0, "a mouse button types nothing");
    keyEvent(K_MOUSE1, false);
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    keyState.shiftDown = savedShift;
    while (!cbufIsEmpty()) cbufExecute();
  }
});

Deno.test("csqc builtins: key names, bindings and server keys", () => {
  const saved = keyState.keybindings[113];
  keyState.keybindings[113] = "+csqctest";
  const results: string[] = [];
  const show = (name: string, ...args: Arg[]): Call[] => [
    [name, ...args],
    ["print", { prev: "s" }],
    ["print", "|"],
  ];
  const showf = (name: string, ...args: Arg[]): Call[] => [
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
    keyState.keybindings[113] = saved;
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

Deno.test("csqc builtins: setkeybind writes the program's own layer, which unloads with it", () => {
  const savedBind = keyState.keybindings[113];
  keyState.keybindings[113] = "+csqcplayer";
  try {
    const show = (name: string, ...args: Arg[]): Call[] => [
      [name, ...args],
      ["print", { prev: "s" }],
      ["print", "|"],
    ];
    const g = load({
      CSQC_DrawHud: [],
      CSQC_Init: [
        ["setkeybind", { f: 113 }, "+csqcprogram"], // r0
        ["setkeybind", { f: 100 }, "+csqcmap2", { f: 2 }], // r1
        ["setkeybind", { f: 27 }, "quit"], // r2: Escape
        ["setkeybind", { f: 101 }, "x", { f: 0 }, { f: 1 }], // r3: modifier
        ["setkeybind", { f: 102 }, "y", { f: 99 }], // r4: map 0
        ["getbindmaps"], // r5
        ["setbindmaps", { v: [2, 99, 0] }], // r6
        ...show("getkeybind", { f: 113 }),
        ...show("getkeybind", { f: 100 }, { f: 2 }),
      ],
    });
    assertEqual(g("r0"), 1);
    assertEqual(g("r1"), 1);
    assertEqual(g("r2"), 0, "Escape cannot be bound");
    assertEqual(g("r3"), 0, "a modifier is not supported");
    assertEqual(g("r4"), 1, "a map out of range is map 0");
    assertEqual(g("r5"), 0, "getbindmaps' first map");
    assertEqual(keyState.keyLayers[0][113], "+csqcprogram");
    assertEqual(keyState.keyLayers[2][100], "+csqcmap2");
    assertEqual(keyState.keyLayers[0][102], "y");
    assertEqual(keyState.keyLayers[0][27], null);
    assertEqual(keyState.keyLayers[0][101], null);
    assertEqual(
      keyState.keybindings[113],
      "+csqcplayer",
      "the player's bind is kept",
    );
    assertEqual(
      keyState.keyLayerMaps.join(),
      "2,0",
      "setbindmaps: 99 is map 0",
    );
    assertEqual(keyState.keyLayers.length, KEY_BINDMAPS);
  } finally {
    clShutdownCSProgs();
    keyState.keybindings[113] = savedBind;
  }
  assertEqual(
    keyState.keyLayers[0][113],
    null,
    "the layer unloads with the program",
  );
  assertEqual(keyState.keyLayers[2][100], null);
  assertEqual(
    keyState.keyLayerMaps.join(),
    "0,1",
    "the bind maps are the default",
  );
  assertEqual(keyState.keybindings[113], savedBind);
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

  let thrown: unknown = null;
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

Deno.test("csqc builtins: objerror and error print self, objerror frees it and keeps the world", () => {
  load({ CSQC_DrawHud: [["objerror", "csqctest oops"]], CSQC_Init: [] });
  try {
    const run = (ed: Edict) => {
      prSwitchQCVM(clQcvm);
      try {
        prGlobalStruct().self = prEdictToProg(ed);
        prExecuteProgram(edFindFunctionIndex("CSQC_DrawHud"));
      } finally {
        prSwitchQCVM(null);
      }
    };
    prSwitchQCVM(clQcvm);
    const ent = edAlloc();
    const world = edict(0);
    prSwitchQCVM(null);
    const out = captured(() => run(ent));
    assert(out.includes("OBJECT ERROR") && out.includes("csqctest oops"), out);
    assert(out.includes("EDICT 1"), "self: " + out);
    assertEqual(ent.free, true, "self was freed");
    captured(() => run(world));
    assertEqual(world.free, false, "the world stays");
    assert(clHasCSQCHud(), "objerror unloaded the program");
  } finally {
    clShutdownCSProgs();
  }

  let thrown: unknown = null;
  const out = captured(() => {
    try {
      load({ CSQC_DrawHud: [], CSQC_Init: [["error", "csqctest boom"]] });
    } catch (e) {
      thrown = e;
    }
  });
  assert(/Program error/.test(String(thrown)), "not a program error");
  assert(out.includes("csqctest boom"), out);
  assert(out.includes("EDICT 0"), "self dumped: " + out);
});

// audio: queueaudio, getqueuedaudiotime and setup_reverb (audio.ts)

/** A string whose bytes are those of a typed array, as a program holds them */
function bytesString(array: Float32Array<ArrayBuffer>) {
  return String.fromCharCode(...new Uint8Array(array.buffer));
}

Deno.test("csqc audio: queueaudio's codes", () => {
  const g = load({
    CSQC_DrawHud: [],
    CSQC_Init: [
      ["queueaudio", 8000, 1, -16, "abcd", 2],
      ["queueaudio", 0, 1, -16, "abcd", 2],
      ["queueaudio", 8000, 3, -16, "abcd", 2],
      ["queueaudio", 8000, 1, 24, "abcd", 2],
      ["getqueuedaudiotime"],
    ],
  });
  try {
    // with no sound running the audio plays to no one, as if it played
    assertEqual(g("r0"), 1);
    assertEqual(g("r1"), -1);
    assertEqual(g("r2"), -1);
    assertEqual(g("r3"), -2);
    assertEqual(g("r4"), 0);
  } finally {
    clShutdownCSProgs();
  }
});

// each error shuts the server down, so each is a test that maps first
const BAD_POINTERS: Call[] = [
  ["queueaudio", 8000, 1, -16, 0x7fffff, 2],
  ["queueaudio", 8000, 1, -16, -1, 2],
  ["setup_reverb", { f: 3 }, 0x7fffff, 108],
  ["setup_reverb", { f: 3 }, "abcd", 0x7fffff],
  ["setup_reverb", { f: 3 }, "abcd", -4],
];
for (const call of BAD_POINTERS) {
  Deno.test(`csqc audio: ${call[0]} refuses a pointer outside the program ${JSON.stringify(call.slice(1))}`, async () => {
    await headlessMap(GD_BASE_MAPS.hub);
    let thrown: unknown = null;
    const out = captured(() => {
      try {
        load({ CSQC_DrawHud: [], CSQC_Init: [call] });
      } catch (e) {
        thrown = e;
      }
    });
    assert(/Program error/.test(String(thrown)), `${call[0]}: ${thrown}`);
    assert(/invalid pointer/.test(out), `${call[0]}: ${out}`);
    assert(clQcvm.progs === null, "still loaded");
  });
}

Deno.test("csqc audio: queued audio reaches the stream and a program's reverb is its own", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const reverb = new Float32Array(27);
  reverb.set([1, 0, 0.3, 0, 0, 1.5, 1, 0, 0.5, 0.01, 0, 0, 0, 1, 0.01]);
  await withWorkletSound(async (ctx) => {
    const g = load({
      CSQC_DrawHud: [],
      CSQC_Init: [
        ["queueaudio", 8000, 1, 8, "\x80\xc0\x40\x80", 4],
        ["setup_reverb", { f: 3 }, bytesString(reverb), 108],
        [
          "SetListener",
          { v: [1, 2, 3] },
          { v: [1, 0, 0] },
          { v: [0, -1, 0] },
          { v: [0, 0, 1] },
          { f: 3 },
        ],
      ],
    });
    try {
      assertEqual(g("r0"), 1);
      assertEqual(csqcListener.reverb, 3);
      assertEqual(csqcListener.defined, true);

      await new Promise((resolve) => setTimeout(resolve, 0));
      const node = ctx.workletNodes.find((n) => n.name === "icaro-snd-stream");
      assertExists(node, "no stream");
      assertEqual(node.messages.length, 1);
      assertEqual(node.messages[0].chunk?.data.length, 8);
      assertEqual(node.messages[0].chunk?.data[2], 0.5);
      assertEqual(sStreamQueued(), 4 / 8000);

      // the slot the program set up is heard when the listener names it
      sReverbSelect(csqcListener.reverb);
      assertEqual(sReverbPicked(), 3);
    } finally {
      clShutdownCSProgs();
    }
    // and all of it goes with the program
    assertEqual(csqcListener.reverb, 0);
    assertEqual(sStreamQueued(), 0);
    sReverbSelect(3);
    assertEqual(sReverbPicked(), 0);
  });
});

// the scene: CSQC_UpdateView and its builtins (view.ts)

const NETQUAKE_DEMO = {
  hash: 0,
  size: 0,
  demo: true,
  protocol: PROTOCOL_VERSION,
};

/** What the renderer is told of a view */
const drawnView = (frame: RenderFrame) => ({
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
  weapon: Array.from(frame.viewent.origin),
  weaponAngles: Array.from(frame.viewent.angles),
  /** the scene's first entity */
  entity: Array.from(frame.visedicts[0]?.origin ?? []),
  eye: Array.from(rRefdef.vieworg),
  eyeAngles: Array.from(rRefdef.viewangles),
  n: frame.numvisedicts,
  before: frame.viewsdrawn,
  spin: Array.from(frame.skyspin).join(),
  target: frame.viewtarget === null ?
    null :
    frame.viewtarget.width + "x" + frame.viewtarget.height,
  sky: frame.skycameraon ? Array.from(frame.skycamera).join() : "off",
});

type RenderLog = ("begin" | "end" | ReturnType<typeof drawnView>)[];

/** fn with a fake renderer, logging what a frame hands it, and a live player */
function withRenderer<T>(fn: (log: RenderLog) => T): T {
  const log: RenderLog = [];
  const saved = [
    clState.clRenderer,
    clState.clNumvisedicts,
    cl.stats[STAT_HEALTH],
    cl.intermission,
    cls.signon,
  ] as const;
  cls.signon = SIGNONS;
  clState.clRenderer = fakeViewRenderer({
    session: { cancelWarmup() {} }, // clDisconnect, after a Host_Error
    // a print redraws the screen
    feedback: {
      rOrigin: new Float32Array(3),
      vpn: new Float32Array(3),
      vright: new Float32Array(3),
      vup: new Float32Array(3),
      rFrameCount: 0,
      gpuStatus: 0,
      gpuSamples: 0,
      gpuTotalMs: 0,
    },
    beginView: () => {
      log.push("begin");
      return 0;
    },
    renderView: (frame) => void log.push(drawnView(frame)),
    endFrame: () => void log.push("end"),
  });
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

const SCENE: Call[] = [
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

Deno.test("csqc view: only the masks asked for are added", () => {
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
        ],
      });
      clState.clNumvisedicts = 5;
      clUpdateCSQCView();
      assertEqual(read("result"), 0, "VF_DRAWWORLD reads back");
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.length, 1, "one view: " + JSON.stringify(log));
      assertEqual(views[0].n, 0, "no MASK_ENGINE, no engine entities");
      assertEqual(views[0].viewmodel, true);
      assertEqual(views[0].world, false, "VF_DRAWWORLD 0");
      assertEqual(views[0].before, 0, "the first view of the frame");
    }));
});

Deno.test("csqc view: a scene without the weapon's mask has none, after one that had it", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [...SCENE, ["clearscene"], ["renderscene"]],
      });
      clUpdateCSQCView();
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.map((v) => v.viewmodel).join(), "true,false");
    }));
});

Deno.test("csqc view: a view into a render target has the weapon if its mask was added", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ["addentities", { f: 2 }],
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "cam", { f: 1 }, {
            v: [128, 64, 0],
          }],
          ["renderscene"],
          ["clearscene"],
          ["renderscene"],
        ],
      });
      clUpdateCSQCView();
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.map((v) => v.target).join(), "128x64,128x64");
      assertEqual(views.map((v) => v.viewmodel).join(), "true,false");
      csqcTargetClear();
    }));
});

Deno.test("csqc view: the weapon is held in front of the program's view, not the player's", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ["addentities", { f: 2 }],
          ["renderscene"],
          ["setproperty", { f: VF_ORIGIN }, { v: [100, 200, 300] }],
          ["setproperty", { f: VF_ANGLES }, { v: [0, 90, 0] }],
          ["renderscene"],
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "cam", { f: 1 }, {
            v: [128, 64, 0],
          }],
          ["renderscene"],
        ],
      });
      cl.viewent.origin.fill(0);
      const angles = new Float32Array(cl.viewangles);
      cl.viewangles.fill(0);
      clUpdateCSQCView();
      cl.viewangles.set(angles);
      const [own, ...moved] = log.filter((e) => typeof e === "object");
      assertEqual(moved.length, 2);
      const at = own.weapon.map((x, i) => x - own.eye[i]);
      assert(Math.hypot(...at) > 0.01, "the weapon isn't at the eye: " + at);
      const want = [100 - at[1], 200 + at[0], 300 + at[2]]; // a quarter turn
      for (const view of moved) {
        want.forEach((x, i) =>
          assert(
            Math.abs(view.weapon[i] - x) < 1e-3,
            view.target + ": " + view.weapon + ", not " + want,
          )
        );
        assertEqual(view.weaponAngles[1] - own.weaponAngles[1], 90, "yaw");
      }
      assert(
        own.weapon.every((x, i) => Math.abs(cl.viewent.origin[i] - x) < 1e-3),
        "the engine's weapon is back",
      );
      csqcTargetClear();
    }));
});

/** What each view of `frames` runs of a program drew, looking along +x */
// The player is off the ground, so that the eye isn't still climbing out of the
// stair smoothing: how far it climbs a view is the time of the last frame that
// ran here, and how far it has got is the views earlier tests drew.
function weaponViews(calls: Call[], frames = 1, before?: (n: number) => void) {
  return withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      load({ CSQC_Init: [], CSQC_UpdateView: calls });
      const saved = [cl.viewangles, cl.velocity, cl.punchangle] as const;
      const values = saved.map((v) => new Float32Array(v));
      const { paused, onground } = cl;
      try {
        cl.onground = false;
        for (const v of saved) v.fill(0);
        cl.viewent.origin.fill(0);
        for (let n = 0; n < frames; n++) {
          hostTiming.hostFramecount++;
          before?.(n);
          clUpdateCSQCView();
        }
        return log.filter((e) => typeof e === "object");
      } finally {
        saved.forEach((v, i) => v.set(values[i]));
        cl.paused = paused;
        cl.onground = onground;
      }
    }));
}

function nearAll(actual: number[], want: number[], what: string): void {
  assertEqual(actual.length, want.length, what);
  want.forEach((x, i) =>
    assert(
      Math.abs(actual[i] - x) < 1e-3,
      what + ": " + actual + ", not " + want,
    )
  );
}

Deno.test("csqc view: the weapon has the pitch, yaw and roll of the angles the program set", () => {
  const [own, tilted] = weaponViews([
    ["clearscene"],
    ["addentities", { f: 2 }],
    ["renderscene"],
    ["setproperty", { f: VF_ANGLES }, { v: [30, 90, 20] }],
    ["renderscene"],
  ]);
  nearAll(tilted.weaponAngles, [-30, 90, 20], "a pitch is backward");
  // at the same place in the view: ahead, right and up of the eye
  const axes = [0, 1, 2].map(() => new Float32Array(3));
  const inView = (view: typeof own) => {
    angleVectors(view.eyeAngles, axes[0], axes[1], axes[2]);
    return axes.map((axis) =>
      axis.reduce((sum, x, i) => sum + x * (view.weapon[i] - view.eye[i]), 0)
    );
  };
  nearAll(inView(tilted), inView(own), "the weapon in the view");
});

Deno.test("csqc view: the weapon takes a pitch or a roll set alone", () => {
  const [pitched, rolled] = weaponViews([
    ["clearscene"],
    ["addentities", { f: 2 }],
    ["setproperty", { f: VF_ANGLES }, { v: [30, 0, 0] }],
    ["renderscene"],
    ["setproperty", { f: VF_ANGLES }, { v: [0, 0, 20] }],
    ["renderscene"],
  ]);
  nearAll(pitched.weaponAngles, [-30, 0, 0], "pitch alone");
  nearAll(rolled.weaponAngles, [0, 0, 20], "roll alone");
});

Deno.test("csqc view: plain angles in place of a rolled and kicked view don't tilt the weapon", () => {
  const kick = cvarVariableString("v_gunkick");
  cvarSet("v_gunkick", "1");
  try {
    const [own, plain] = weaponViews(
      [
        ["clearscene"],
        ["addentities", { f: 2 }],
        ["renderscene"],
        ["setproperty", { f: VF_ANGLES }, { v: [0, 0, 0] }],
        ["renderscene"],
      ],
      1,
      () => {
        cl.velocity.set([0, -400, 0]);
        cl.punchangle.set([-4, 0, 0]);
      },
    );
    nearAll(own.eyeAngles, [-4, 0, own.eyeAngles[2]], "kicked");
    assert(Math.abs(own.eyeAngles[2]) > 1, "rolled: " + own.eyeAngles);
    nearAll(own.weaponAngles, [0, 0, 0], "id's weapon doesn't tilt");
    nearAll(plain.weaponAngles, [0, 0, 0], "nor does it in a plain view");
  } finally {
    cvarSet("v_gunkick", kick);
  }
});

Deno.test("csqc view: a moved view drawn twice while paused holds the weapon in the same place", () => {
  const views = weaponViews(
    [
      ["clearscene"],
      ["addentities", { f: 2 }],
      ["setproperty", { f: VF_ORIGIN }, { v: [100, 200, 300] }],
      ["setproperty", { f: VF_ANGLES }, { v: [0, 90, 0] }],
      ["renderscene"],
    ],
    3,
    (n) => cl.paused = n > 0 ? 1 : 0,
  );
  assertEqual(views.length, 3);
  for (const view of views.slice(1)) {
    nearAll(view.weapon, views[0].weapon, "the weapon's place");
    nearAll(view.weaponAngles, views[0].weaponAngles, "its angles");
  }
});

Deno.test("csqc view: while paused clearscene gives the player's view, not the last view drawn", () => {
  const views = weaponViews(
    [
      ["clearscene"],
      ["setproperty", { f: VF_ORIGIN }, { v: [100, 200, 300] }],
      ["setproperty", { f: VF_ANGLES }, { v: [0, 90, 0] }],
      ["renderscene"],
      ["clearscene"],
      ["renderscene"],
    ],
    2,
    (n) => cl.paused = n,
  );
  assertEqual(views.length, 4);
  const [, player, camera, paused] = views;
  nearAll(camera.eye, [100, 200, 300], "the program's camera");
  nearAll(paused.eye, player.eye, "the player's eye");
  nearAll(paused.eyeAngles, player.eyeAngles, "the player's angles");
});

Deno.test("csqc view: while paused clearscene follows the aim, and the pitch doesn't drift", () => {
  const saved = [cl.onground, cl.nodrift, cl.idealpitch, cl.pitchvel] as const;
  const { demoplayback } = cls;
  const { hostFrametime } = hostTiming;
  hostTiming.hostFrametime = 0.05;
  try {
    const [before, after] = weaponViews(
      [["clearscene"], ["renderscene"]],
      2,
      (n) => {
        cl.paused = 1;
        cls.demoplayback = false; // a demo's view never drifts
        cl.onground = true;
        cl.nodrift = false;
        cl.idealpitch = -20;
        cl.pitchvel = 500;
        cl.viewangles[1] = 45 * n;
      },
    );
    nearAll(after.eyeAngles, [0, 45, 0], "the aim");
    nearAll(before.eyeAngles, [0, 0, 0], "and the one before");
  } finally {
    [cl.onground, cl.nodrift, cl.idealpitch, cl.pitchvel] = saved;
    cls.demoplayback = demoplayback;
    hostTiming.hostFrametime = hostFrametime;
  }
});

Deno.test("csqc view: the weapon's mask draws none for a dead player or the chase camera", () => {
  const calls: Call[] = [
    ["clearscene"],
    ["addentities", { f: 2 }],
    ["renderscene"],
  ];
  const shown = (before: () => void) =>
    weaponViews(calls, 1, before).map((v) => v.viewmodel).join();
  assertEqual(shown(() => {}), "true", "alive");
  assertEqual(shown(() => cl.stats[STAT_HEALTH] = 0), "false", "dead");
  const chase = cvarVariableString("chase_active");
  cvarSet("chase_active", "1");
  try {
    assertEqual(shown(() => {}), "false", "chase_active 1");
  } finally {
    cvarSet("chase_active", chase);
  }
});

Deno.test("csqc view: a view into a render target places RF_VIEWMODEL entities by the view", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const saved = clVisedicts[0];
      const gun = new Entity();
      gun.eflags = EFLAGS_VIEWMODEL;
      gun.origin.set([8, 2, -3]);
      csqcViewClearScene(320, 200);
      csqcView.origin.set([100, 200, 300]);
      csqcView.angles.fill(0);
      try {
        clVisedicts[0] = gun;
        clState.clNumvisedicts = 1;
        csqcViewBindTarget("cam", true, 1, 128, 64);
        csqcViewRender(() => {});
        const views = log.filter((e) => typeof e === "object");
        assertEqual(views.length, 1);
        assertEqual(views[0].target, "128x64");
        assertEqual(views[0].entity.join(), "108,202,297", "by the view");
        assertEqual(gun.origin.join(), "8,2,-3", "and put back");
      } finally {
        clVisedicts[0] = saved;
        csqcViewBindTarget("", false, 0, 0, 0);
        csqcTargetClear();
      }
    }));
});

Deno.test("csqc view: an RF_VIEWMODEL entity is placed by the view before the engine's entities, or without them", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const count = clState.clNumvisedicts;
      const saved = clVisedicts.slice(0, 4);
      const gun = new Entity();
      gun.eflags = EFLAGS_VIEWMODEL;
      gun.origin.set([8, 2, -3]);
      const world = new Entity();
      world.origin.set([1, 2, 3]);
      try {
        clVisedicts[0] = world;
        clVisedicts[1] = new Entity();
        clState.clNumvisedicts = 2;
        csqcViewBeginFrame();
        for (const mask of [MASK_ENGINE, 0]) {
          csqcViewClearScene(320, 200);
          csqcViewAdd(gun);
          csqcViewAddEntities(mask);
          csqcView.origin.set([100, 200, 300]);
          csqcView.angles.fill(0);
          csqcViewRender(() => {});
        }
        csqcViewEndFrame();
        const views = log.filter((e) => typeof e === "object");
        assertEqual(
          views.map((v) => v.entity.join()).join(" "),
          "108,202,297 108,202,297",
          "by the view, with the engine's entities and without",
        );
        assertEqual(gun.origin.join(), "8,2,-3", "and put back");
        assertEqual(world.origin.join(), "1,2,3", "the engine's stays");
      } finally {
        saved.forEach((e, i) => clVisedicts[i] = e);
        clState.clNumvisedicts = count;
      }
    }));
});

Deno.test("csqc view: each renderscene draws a view, told how many came before, up to four a frame", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const view = (x: number): Call[] => [
        ["clearscene"],
        ["setproperty", { f: VF_MIN }, { v: [x, 0, 0] }],
        ["setproperty", { f: VF_SIZE }, { v: [50, 50, 0] }],
        ["renderscene"],
      ];
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ...view(0),
          ...view(60),
          ...view(120),
          ...view(180),
          ...view(240),
          ...view(300),
        ],
      });
      const out = captured(() => clUpdateCSQCView());
      const views = log.filter((e) => typeof e === "object");
      assertEqual(
        views.length,
        4,
        "a frame draws four: " + JSON.stringify(log),
      );
      assertEqual(views.map((v) => v.before).join(), "0,1,2,3");
      const s = csqcViewScale();
      assertEqual(views[2].vrect[0], Math.trunc(120 * s), "its own rectangle");
      assert(out.includes("only 4 views a frame"), out);
      assertEqual(out.split("only 4 views").length, 2, "said once");
      clUpdateCSQCView();
      assertEqual(
        log.filter((e) => typeof e === "object").length,
        8,
        "the next frame draws four more",
      );
      assertEqual(
        clFrame.viewsdrawn,
        0,
        "the frame's count is reset at its end",
      );
    }));
});

Deno.test("csqc view: VF_SKYROOM_CAMERA reaches the frame, and clearscene and the frame's end drop it", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const read = load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ["setproperty", { f: VF_SKYROOM_CAMERA }, { v: [100, 200, 300] }, {
            v: [0, 0, 1],
          }, { f: 45 }],
          ["getproperty", { f: VF_SKYROOM_CAMERA }],
          ["renderscene"],
          ["clearscene"],
          ["getproperty", { f: VF_SKYROOM_CAMERA }],
          ["renderscene"],
        ],
      });
      clUpdateCSQCView();
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views[0].sky, "100,200,300", "the first view has the camera");
      assertEqual(views[0].spin, "0,0,1,45", "and its turn");
      assertEqual(read("result"), 0, "a cleared scene reads zero");
      assertEqual(views[1].sky, "off", "clearscene drops it");
      assertEqual(clFrame.skycameraon, false, "and so does the frame's end");
    }));
});

Deno.test("csqc view: VF_RT_DESTCOLOUR0 draws views into a named target that is a pic, until it is unbound", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          // the 4-argument form makes the target
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "cam", { f: 1 }, {
            v: [128, 64, 0],
          }],
          ["renderscene"],
          // a name that was never made binds nothing: no view
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "nope"],
          ["renderscene"],
          // the name alone finds it again
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "cam"],
          ["renderscene"],
          ["setproperty", { f: VF_RT_DESTCOLOUR0 }, ""],
          ["renderscene"],
        ],
      });
      clUpdateCSQCView();
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.length, 3, "the unbound name drew nothing");
      assertEqual(views[0].target, "128x64", "into the target");
      assertEqual(views[0].before, 0, "a target's view is not a screen view");
      assertEqual(views[1].target, "128x64", "found by name");
      assertEqual(views[2].target, null, "back on the screen");
      assertEqual(views[2].before, 0, "the first screen view");
      assertEqual(views[0].vrect.join(), "0,0,128,64", "its whole area");

      const pic = drawCachePicQC("cam");
      assertExists(pic, "the target is a pic by name");
      assertEqual(pic.width + "x" + pic.height, "128x64");
      assertExists(pic.image?.tex?.target, "on a page of its own");
      assertEqual(clFrame.viewtarget, null, "the frame's end drops it");

      csqcTargetClear();
      assertEqual(drawCachePicQC("cam", PICFLAG_NOLOAD), null, "unloaded");
    }));
});

Deno.test("csqc view: only four views a frame are drawn into targets, and a target is at most 2048 a side", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer((log) => {
      const scene: Call[] = [
        ["setproperty", { f: VF_RT_DESTCOLOUR0 }, "big", { f: -1 }, {
          v: [5000, 10, 0],
        }],
        ["renderscene"],
      ];
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [
          ["clearscene"],
          ...scene,
          ...scene,
          ...scene,
          ...scene,
          ...scene,
        ],
      });
      clUpdateCSQCView();
      const views = log.filter((e) => typeof e === "object");
      assertEqual(views.length, 4, "the fifth is refused");
      assertEqual(views[0].target, "2048x10");
      csqcTargetClear();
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

Deno.test("csqc view: only the server's program may set the player's aim", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const p = program({
    CSQC_Init: [],
    CSQC_DrawHud: [
      ["setproperty", { f: VF_CL_VIEWANGLES }, { v: [10, 20, 0] }],
      ["setproperty", { f: VF_CL_VIEWANGLES_Y }, { f: 30 }],
      ["setproperty", { f: VF_CL_VIEWANGLES_Z }, { f: 40 }],
      ["setproperty", { f: VF_ANGLES_X }, { f: 5 }],
    ],
  });
  const bytes = new Uint8Array(p.data);
  const server = { hash: comBlockChecksum(bytes), size: bytes.length };
  const saved = cl.viewangles.slice();
  const drawn = (identity: Identity) =>
    withIdentity(identity, () => {
      cl.viewangles.fill(0);
      csqcView.angles.fill(0);
      try {
        assert(clLoadCSProgsFrom(() => p.data), "didn't load");
        const out = captured(() => clDrawCSQCHud(false, false));
        return { out, aim: [...cl.viewangles], scene: csqcView.angles[0] };
      } finally {
        clShutdownCSProgs();
        cl.viewangles.set(saved);
      }
    });

  const simple = drawn({ hash: server.hash ^ 1, size: server.size });
  assertJson(simple.aim, [0, 0, 0], "a HUD-only program can't turn the player");
  assert(
    simple.out.includes(
      `PF_setproperty(${VF_CL_VIEWANGLES}): not allowed to access game properties`,
    ) &&
      simple.out.includes(
        `PF_setproperty(${VF_CL_VIEWANGLES_Y}): not allowed to access game properties`,
      ) &&
      simple.out.includes(
        `PF_setproperty(${VF_CL_VIEWANGLES_Z}): not allowed to access game properties`,
      ),
    simple.out,
  );
  assertEqual(simple.scene, 5, "but may turn its own scene");

  const full = drawn(server);
  assertJson(full.aim, [10, 30, 40], "the server's program can");
  assertEqual(full.scene, 5);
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

Deno.test("csqc view: only the server's program is given the player's aim in view_angles", () => {
  const p = program({ CSQC_Init: [], CSQC_DrawHud: [] });
  const bytes = new Uint8Array(p.data);
  const server = { hash: comBlockChecksum(bytes), size: bytes.length };
  const saved = cl.viewangles.slice();
  const seen = (identity: Identity) =>
    withIdentity(identity, () => {
      cl.viewangles.set([12.5, 80, -3]);
      try {
        assert(clLoadCSProgsFrom(() => p.data), "didn't load");
        clDrawCSQCHud(false, false);
        const at = p.ofs.view_angles;
        return [...clQcvm.prGlobalsFloat.subarray(at, at + 3)];
      } finally {
        clShutdownCSProgs();
        cl.viewangles.set(saved);
      }
    });

  // the server's first, so the HUD-only load can't keep its aim
  assertJson(seen(server), [12.5, 80, -3], "the server's program");
  assertJson(
    seen({ hash: server.hash ^ 1, size: server.size }),
    [0, 0, 0],
    "a HUD-only program",
  );
});

Deno.test("csqc view: an error in UpdateView unloads the program and the engine's list comes back", () => {
  withIdentity(NETQUAKE_DEMO, () =>
    withRenderer(() => {
      load({
        CSQC_Init: [],
        CSQC_UpdateView: [["clearscene"], ["error", "csqcview boom"]],
      });
      clState.clNumvisedicts = 4;
      let thrown: unknown = null;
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

// CSQC's network side (net.ts): entity updates, events, sendevent

const SVC_NOP = 1;

/** Bytes of a sized svcdp_csqcentities list, then an svc_nop to resync on */
function sizedList(
  entries: { num: number; remove?: boolean; payload?: number[] }[],
) {
  const out = [svcdp_csqcentities];
  for (const { num, remove, payload = [] } of entries) {
    const word = num | (remove === true ? CSQC_ENT_REMOVE : 0);
    out.push(word & 0xff, word >> 8);
    if (remove !== true) {
      out.push(payload.length & 0xff, payload.length >> 8, ...payload);
    }
  }
  out.push(0, 0, SVC_NOP);
  return out;
}

const text = (s: string) => [...s].map((c) => c.charCodeAt(0)).concat(0);

/** Parses bytes as a server message; returns how far the reader got */
function parseMessage(bytes: number[], protocol = PROTOCOL_ICARO, pext2 = 0) {
  const saved = [
    netMessage.data,
    netMessage.maxsize,
    netMessage.cursize,
  ] as const;
  const savedCommon = msgState.netMessage;
  try {
    assert(clSetProtocol(protocol, 0, pext2), "protocol");
    msgState.netMessage = netMessage;
    netMessage.data = new Uint8Array(bytes);
    netMessage.maxsize = bytes.length;
    netMessage.cursize = bytes.length;
    msgBeginReading();
    clParseServerMessage();
    return msgState.msgReadCount;
  } finally {
    [netMessage.data, netMessage.maxsize, netMessage.cursize] = saved;
    msgState.netMessage = savedCommon;
    clSetProtocol(PROTOCOL_ICARO, 0);
  }
}

/** Reads the globals and parms of the program withFull loaded */
interface FullProgram {
  f: Reader;
  i: Reader;
  /** The first parm CSQC_Ent_Update was last called with */
  isnew: () => number;
  /** Parm k of the function's last call (a vector takes three) */
  parm: (k: number) => number;
}

/** Loads `functions` as the server's own csprogs.dat (full) and runs body */
function withFull<T>(functions: Functions, body: (g: FullProgram) => T): T {
  const p = program(functions);
  const bytes = new Uint8Array(p.data);
  return withIdentity(
    { hash: comBlockChecksum(bytes), size: bytes.length },
    () => {
      assert(
        clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
        "the program didn't load",
      );
      assert(clCSQCIsFull(), "full");
      try {
        return body({
          f: (name) => clQcvm.prGlobalsFloat[p.ofs[name]],
          i: (name) => clQcvm.prGlobalsInt[p.ofs[name]],
          isnew: () => clQcvm.prGlobalsFloat[p.ofs.incoming],
          parm: (k) => clQcvm.prGlobalsFloat[p.ofs.incoming + k],
        });
      } finally {
        clShutdownCSProgs();
      }
    },
  );
}

Deno.test("csqc net: a sized update runs CSQC_Ent_Update with isnew and reads what the server wrote", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const update: Call[] = [
    ["readbyte"],
    ["readshort"],
    ["readstring"],
    ["print", { prev: "s" }],
  ];
  withFull(
    { CSQC_Ent_Update: update, CSQC_Init: [], CSQC_DrawHud: [] },
    (g) => {
      const payload = [7, 0x34, 0x12, ...text("hi")];
      const first = sizedList([{ num: 5, payload }]);
      const out = captured(() =>
        assertEqual(parseMessage(first), first.length, "read to the end")
      );
      assertEqual(g.isnew(), 1, "new");
      assertEqual(g.f("r0"), 7, "byte");
      assertEqual(g.f("r1"), 0x1234, "short");
      assert(out.includes("hi"), "string: " + out);
      parseMessage(sizedList([{ num: 5, payload }]));
      assertEqual(g.isnew(), 0, "the second update is not new");
      assertEqual(g.f("n_ent"), 2, "two updates");
    },
  );
});

Deno.test("csqc net: CSQC_Ent_Update sees the move the server has just acknowledged", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const frame = (name: string): Call[] => [
    ["ftos", { global: name }],
    ["print", { prev: "s" }],
    ["print", " "],
  ];
  const update: Call[] = [
    ...frame("servercommandframe"),
    ...frame("clientcommandframe"),
  ];
  withFull(
    { CSQC_Ent_Update: update, CSQC_Init: [], CSQC_DrawHud: [] },
    () => {
      const move = {
        msec: 0,
        angles: new Float32Array(3),
        forwardmove: 0,
        sidemove: 0,
        upmove: 0,
        buttons: 0,
      };
      clResetPrediction();
      try {
        for (let i = 0; i < 5; i++) clStoreCommand(move, 0); // moves 0 to 4
        // no draw call between the ack and the update: both are one message's
        clAcknowledgeMove(3, 0);
        const out = captured(() => parseMessage(sizedList([{ num: 5 }])));
        assert(out.includes("3 5 "), out);
      } finally {
        clResetPrediction();
      }
    },
  );
});

Deno.test("csqc net: an update read short or long leaves the next entry and svc intact", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  withFull(
    { CSQC_Ent_Update: [["readbyte"]], CSQC_Init: [], CSQC_DrawHud: [] },
    (g) => {
      const short = sizedList([
        { num: 5, payload: [1, 2, 3] },
        { num: 6, payload: [9, 8, 7] },
      ]);
      assertEqual(parseMessage(short), short.length, "short");
      assertEqual(g.f("n_ent"), 2, "both ran");
      assertEqual(g.f("r0"), 9, "the second began at its own bytes");
    },
  );
  const long: Call[] = [["readbyte"], ["readshort"], ["readshort"]];
  withFull({ CSQC_Ent_Update: long, CSQC_Init: [], CSQC_DrawHud: [] }, (g) => {
    const bytes = sizedList([
      { num: 5, payload: [1] },
      { num: 6, payload: [2, 0, 0, 0, 0] },
    ]);
    assertEqual(parseMessage(bytes), bytes.length, "long");
    assertEqual(g.f("n_ent"), 2, "both ran");
    assertEqual(g.f("r0"), 2, "the second began at its own bytes");
  });
});

Deno.test("csqc net: a remove runs CSQC_Ent_Remove once, and the entity is new again afterwards", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const fns: Functions = {
    CSQC_Ent_Update: [],
    CSQC_Ent_Remove: [],
    CSQC_Init: [],
    CSQC_DrawHud: [],
  };
  withFull(fns, (g) => {
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    parseMessage(sizedList([{ num: 5, remove: true }]));
    assertEqual(g.f("n_entrm"), 1, "removed");
    parseMessage(sizedList([{ num: 5, remove: true }]));
    parseMessage(sizedList([{ num: 9, remove: true }]));
    assertEqual(g.f("n_entrm"), 1, "not twice, and not for one never seen");
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.isnew(), 1, "new again");
  });
  // no CSQC_Ent_Remove: the engine frees it, as QSS does
  withFull({
    CSQC_Ent_Update: fns.CSQC_Ent_Update,
    CSQC_Init: [],
    CSQC_DrawHud: [],
  }, (g) => {
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    parseMessage(sizedList([{ num: 5, remove: true }]));
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.isnew(), 1, "new again");
    assertEqual(g.f("n_ent"), 2, "ran twice");
  });
});

Deno.test("csqc net: an entity the program freed is new at its next update", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const fns: Functions = {
    CSQC_Ent_Update: [],
    CSQC_Init: [],
    CSQC_DrawHud: [],
  };
  withFull(fns, (g) => {
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    prSwitchQCVM(clQcvm);
    try {
      const table = clQcvm.edictTable;
      let freed = 0;
      for (const ed of required(table.edicts).slice(0, table.numEdicts)) {
        if (ed.free === false && ed.index > 0) {
          edFree(ed);
          freed++;
        }
      }
      assertEqual(freed, 1, "the entity was found");
    } finally {
      prSwitchQCVM(null);
    }
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.isnew(), 1, "new");
  });
});

Deno.test("csqc net: CSQC_Ent_Spawn's entity is the one updated", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const fns: Functions = {
    CSQC_Ent_Spawn: { calls: [["spawn"]], selfFromLast: true },
    CSQC_Ent_Update: [],
    CSQC_Init: [],
    CSQC_DrawHud: [],
  };
  withFull(fns, (g) => {
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.f("n_spawn"), 1, "spawned");
    assertEqual(g.f("n_ent"), 1, "updated");
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.f("n_spawn"), 1, "not spawned again");
  });
});

Deno.test("csqc net: a program that is not the server's takes no entities", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  load({ CSQC_Ent_Update: [], CSQC_Init: [], CSQC_DrawHud: [] });
  try {
    assert(clState.csqcEntUpdate === null, "no update hook");
    const bytes = sizedList([{ num: 5, payload: [1, 2] }]);
    assertEqual(parseMessage(bytes), bytes.length, "the list is skipped");
    // the unsized form has no length to skip by
    let thrown: unknown = null;
    try {
      parseMessage(
        [svcdp_csqcentities, 5, 0, 1, 0, 0, SVC_NOP],
        PROTOCOL_RMQ,
        1,
      );
    } catch (e) {
      thrown = e;
    }
    assert(/unable to parse/.test(String(thrown)), "" + thrown);
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc net: the unsized form is read by the program alone", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const update: Call[] = [["readbyte"], ["readstring"]];
  withFull(
    { CSQC_Ent_Update: update, CSQC_Init: [], CSQC_DrawHud: [] },
    (g) => {
      const bytes = [
        svcdp_csqcentities,
        5,
        0,
        42,
        ...text("ab"),
        6,
        0,
        43,
        ...text("cd"),
        0,
        0,
        SVC_NOP,
      ];
      assertEqual(parseMessage(bytes, PROTOCOL_RMQ, 1), bytes.length, "read");
      assertEqual(g.f("n_ent"), 2, "two updates");
      assertEqual(g.f("r0"), 43, "byte");

      // FTE's replacement deltas: a number past 14 bits has a byte more
      const saved = clFte.pext2;
      clFte.pext2 = PEXT2_REPLACEMENTDELTAS;
      try {
        const wide = [
          svcdp_csqcentities,
          0x20,
          0x0e | 0x40,
          1,
          44,
          ...text("ef"), // 20000
          0,
          0,
          SVC_NOP,
        ];
        assertEqual(parseMessage(wide, PROTOCOL_RMQ, 1), wide.length, "wide");
        assertEqual(g.f("r0"), 44, "wide update");
      } finally {
        clFte.pext2 = saved;
      }
    },
  );
});

Deno.test("csqc net: CSQC_Parse_Event reads its own message, and a client with none can't go on", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const event: Call[] = [["readbyte"], ["readstring"]];
  const bytes = [svcfte_cgamepacket, 42, ...text("ev"), SVC_NOP];
  const g = load({ CSQC_Parse_Event: event, CSQC_Init: [], CSQC_DrawHud: [] });
  try {
    assertEqual(parseMessage(bytes), bytes.length, "read to the end");
    assertEqual(g("n_event"), 1, "the program's event");
    assertEqual(g("r0"), 42, "its byte");
  } finally {
    clShutdownCSProgs();
  }
  let thrown: unknown = null;
  try {
    parseMessage(bytes);
  } catch (e) {
    thrown = e;
  }
  assert(/Missing or incompatible CSQC/.test(String(thrown)), "" + thrown);
});

Deno.test("csqc net: the read builtins are a program error outside an update or event", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  load({ CSQC_DrawHud: [["readbyte"]], CSQC_Init: [] });
  let thrown: unknown = null;
  const out = captured(() => {
    try {
      clDrawCSQCHud(false, false);
    } catch (e) {
      thrown = e;
    }
  });
  assert(/Program error/.test(String(thrown)), "" + thrown);
  assert(/readbyte is not valid at this time/.test(out), out);
  assert(clQcvm.progs === null, "unloaded");
});

/** The bytes a call to clLoadCSProgsFrom or fn put in the connection's message */
function sent(fn: () => void): number[] {
  const before = cls.message.cursize;
  try {
    fn();
    return Array.from(cls.message.data.subarray(before, cls.message.cursize));
  } finally {
    cls.message.cursize = before;
  }
}

Deno.test("csqc net: sendevent writes the event, and one sent before signon is over waits for begin", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const calls: Call[] = [
    ["sendevent", "say", "sf", "hi", { f: 2 }],
  ];
  const saved = [cls.state, cls.signon, cls.demoplayback] as const;
  cls.state = ca_connected;
  cls.demoplayback = false;
  try {
    load({ CSQC_Init: [], CSQC_DrawHud: calls });
    cls.signon = SIGNONS;
    const bytes = sent(() => clDrawCSQCHud(false, false));
    const want = [
      clcfte_qcrequest,
      ev_string,
      ...text("hi"),
      ev_float,
      0,
      0,
      0x00,
      0x40, // 2.0 as a float32
      ev_void,
      ...text("say"),
    ];
    assertEqual(bytes.join(), want.join(), "the event");

    cls.signon = SIGNONS - 2;
    assertEqual(sent(() => clDrawCSQCHud(false, false)).length, 0, "held");
    cls.signon = SIGNONS;
    assertEqual(sent(() => clCSQCSignonBegun()).join(), want.join(), "sent");
    assertEqual(sent(() => clCSQCSignonBegun()).length, 0, "once");
  } finally {
    [cls.state, cls.signon, cls.demoplayback] = saved;
    clShutdownCSProgs();
  }
});

Deno.test("csqc net: a type this VM has no value for sends nothing", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const saved = [cls.state, cls.signon, cls.demoplayback] as const;
  cls.state = ca_connected;
  cls.demoplayback = false;
  cls.signon = SIGNONS;
  try {
    load({ CSQC_Init: [], CSQC_DrawHud: [["sendevent", "x", "F", { f: 1 }]] });
    assertEqual(sent(() => clDrawCSQCHud(false, false)).length, 0, "nothing");
  } finally {
    [cls.state, cls.signon, cls.demoplayback] = saved;
    clShutdownCSProgs();
  }
});

Deno.test("csqc net: a full program asks for the server's entities after CSQC_Init, and another doesn't", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const saved = [cls.state, cls.demoplayback] as const;
  cls.state = ca_connected;
  cls.demoplayback = false;
  try {
    const asked = (identity: (p: Program) => Identity) =>
      sent(() => {
        const p = program({ CSQC_Init: [], CSQC_DrawHud: [] });
        withIdentity(identity(p), () => {
          clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null);
          clShutdownCSProgs();
        });
      });
    const bytesOf = (p: Program) => new Uint8Array(p.data);
    const same = (p: Program) => ({
      hash: comBlockChecksum(bytesOf(p)),
      size: bytesOf(p).length,
    });
    const want = [clc_stringcmd, ...text("enablecsqc")].join();
    assertEqual(asked(same).join(), want, "full");
    assertEqual(asked(() => ({ hash: 1, size: 1 })).length, 0, "not full");
  } finally {
    [cls.state, cls.demoplayback] = saved;
  }
});

Deno.test("csqc net: self is the same edict at each update of an entity, and another entity's is another", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const fns: Functions = {
    CSQC_Ent_Update: [["num_for_edict", { self: true }]],
    CSQC_Init: [],
    CSQC_DrawHud: [],
  };
  withFull(fns, (g) => {
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    const first = g.f("r0");
    assert(first > 0, "an edict of its own: " + first);
    parseMessage(sizedList([{ num: 5, payload: [] }]));
    assertEqual(g.f("r0"), first, "the same edict");
    parseMessage(sizedList([{ num: 6, payload: [] }]));
    assert(g.f("r0") !== first, "another entity, another edict");
  });
});

Deno.test("csqc net: a program error in CSQC_Ent_Update unloads the program, and the message is an error", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const fns: Functions = {
    CSQC_Ent_Update: [["error", "boom"]],
    CSQC_Init: [],
    CSQC_DrawHud: [],
  };
  let thrown: unknown = null;
  withFull(fns, () => {
    captured(() => {
      try {
        parseMessage(
          sizedList([{ num: 5, payload: [] }, { num: 6, payload: [] }]),
        );
      } catch (e) {
        thrown = e;
      }
    });
  });
  assert(/Program error/.test(String(thrown)), "" + thrown);
  assert(clQcvm.progs === null, "unloaded");
  assert(qcvm === svQcvm && svQcvm.prDepth === 0, "VM state left");
  assert(clState.csqcEntUpdate === null, "the hook is gone");
});

Deno.test("csqc net: a sendevent carries six values, the most a call has", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const saved = [cls.state, cls.signon, cls.demoplayback] as const;
  cls.state = ca_connected;
  cls.demoplayback = false;
  cls.signon = SIGNONS;
  try {
    const call: Call = ["sendevent", "n", "ffffffs"];
    for (let i = 0; i < 6; i++) call.push({ f: i });
    load({ CSQC_Init: [], CSQC_DrawHud: [call] });
    const bytes = sent(() => clDrawCSQCHud(false, false));
    // the command, six floats of a type byte and four bytes, the end, the name
    assertEqual(bytes.length, 1 + 6 * 5 + 1 + 2, bytes.join());
    assertEqual(bytes[bytes.length - 3], ev_void, "ended after six");
  } finally {
    [cls.state, cls.signon, cls.demoplayback] = saved;
    clShutdownCSProgs();
  }
});

Deno.test("csqc net: CSQC_Parse_TempEntity takes the message by returning true, and else the engine reads it from the type byte", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const TE_WIZSPIKE = 0;
  // the type byte and a position of three 32-bit coordinates
  const message = [
    svc_temp_entity,
    TE_WIZSPIKE,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  const taken = load({
    CSQC_Parse_TempEntity: { calls: [["readbyte"]], returns: 1 },
    CSQC_DrawHud: [],
    CSQC_Init: [],
  });
  try {
    // the program read the type only: what is left is the program's to have read
    const bytes = [svc_temp_entity, 9, SVC_NOP];
    assertEqual(parseMessage(bytes), bytes.length, "taken");
    assertEqual(taken("n_temp"), 1, "the program ran");
  } finally {
    clShutdownCSProgs();
  }
  const declined = load({
    CSQC_Parse_TempEntity: { calls: [["readbyte"]], returns: 0 },
    CSQC_DrawHud: [],
    CSQC_Init: [],
  });
  try {
    const bytes = [...message, SVC_NOP];
    assertEqual(parseMessage(bytes), bytes.length, "declined, engine's read");
    assertEqual(declined("n_temp"), 1, "the program ran first");
  } finally {
    clShutdownCSProgs();
  }
});

// The whole chain in one process: the client's program asks for entities
// (enablecsqc), the server's real writer sends a SendEntity entity, the
// client's CSQC_Ent_Update reads it, and sendevent reaches CSEv_ping_f.

const E2E_CRC = 5927;
const E2E_FIELDS = 128;
const E2E_MSG_ENTITY = 5;

/** A server progs: SendEntity writes 7 and 9 to MSG_ENTITY, CSEv_ping_f calls hook #1 */
function e2eServerProgs() {
  const p = new ProgsWriter();
  p.field("SendEntity", ev_function, 110);
  p.field("SendFlags", ev_float, 111);
  p.field("pvsflags", ev_float, 112);
  const hook = p.builtin("hook", 1);
  const writeByte = p.builtin("WriteByte", 52);
  const dest = p.float(E2E_MSG_ENTITY);
  const seven = p.float(7);
  const nine = p.float(9);
  const one = p.float(1);
  const send = p.function("send", {}, () => [
    [OP_STORE_F, dest, parm(0)],
    [OP_STORE_F, seven, parm(1)],
    [OP_CALL2, writeByte],
    [OP_STORE_F, dest, parm(0)],
    [OP_STORE_F, nine, parm(1)],
    [OP_CALL2, writeByte],
    [OP_RETURN, one],
  ]);
  p.function("CSEv_ping_f", {}, () => [[OP_CALL0, hook], [OP_DONE]]);
  return { data: p.build({ crc: E2E_CRC, entityfields: E2E_FIELDS }), send };
}

/** Runs body with the headless server's progs and edicts replaced by a synthetic one */
function withE2eServer(
  body: (server: {
    client: Client;
    progs: ReturnType<typeof e2eServerProgs>;
    pings: number[];
  }) => void,
) {
  const saved = {
    sv: serverState.sv,
    svs: serverState.svs,
    crc: prProfile.headerCrc,
    fields: Object.assign({}, sv),
    maxclients: svs.maxclients,
    clients: svs.clients,
    builtins: qcvm.prBuiltins,
  };
  const pings: number[] = [];
  prProfile.headerCrc = E2E_CRC;
  try {
    const progs = e2eServerProgs();
    prLoadProgs(progs.data);
    prInitBuiltins();
    qcvm.prBuiltins = qcvm.prBuiltins.slice();
    qcvm.prBuiltins[1] = () => pings.push(qcvm.prGlobalsFloat[OFS_PARM0]);
    sv.edicts = prAllocEdicts(8, E2E_FIELDS);
    sv.numEdicts = sv.maxEdicts = 8;
    sv.state = 1;
    sv.time = 1;
    svs.maxclients = 1;
    const client = new Client();
    client.edict = sv.edicts[1];
    client.spawned = true;
    client.message = new SizeBuf();
    client.message.data = new Uint8Array(512);
    client.message.maxsize = 512;
    svs.clients = [client];
    for (let e = 2; e < 8; e++) {
      sv.edicts[e].numLeafs = 1;
      sv.edicts[e].leafnums[0] = 0;
    }
    prSetStringsData(new Uint8Array(4096));
    body({ client, progs, pings });
  } finally {
    Object.assign(sv, saved.fields);
    serverState.sv = saved.sv;
    serverState.svs = saved.svs;
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    prProfile.headerCrc = saved.crc;
    qcvm.prBuiltins = saved.builtins;
    prExtfields.SendEntity = -1;
    prExtfields.SendFlags = -1;
    prExtfields.pvsflags = -1;
  }
}

/** Loads `functions` as csprogs.dat; returns the reader of its globals */
function loadWith(functions: Functions, downloaded = false) {
  const p = program(functions);
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null, downloaded),
    "the program didn't load",
  );
  return {
    g: (name: string) => clQcvm.prGlobalsFloat[p.ofs[name]],
    parm: (k: number) => clQcvm.prGlobalsFloat[p.ofs.incoming + k],
  };
}

Deno.test("csqc info: a program learns of the renderer and the world after CSQC_Init, and of a player or the server changing", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const { result: g, out } = withConsole(() =>
    loadWith({
      CSQC_Init: [["print", "I"]],
      CSQC_DrawHud: [],
      CSQC_RendererRestarted: [["print", { arg: 0 }]],
      CSQC_WorldLoaded: [["print", "W"]],
      CSQC_PlayerInfoChanged: [],
      CSQC_ServerInfoChanged: [],
    })
  );
  try {
    assert(out.includes("IIcaroW"), "init, renderer, world in order: " + out);
    assertEqual(g.g("n_render"), 1);
    assertEqual(g.g("n_world"), 1);

    required(clState.csqcPlayerInfoChanged)(3);
    assertEqual(g.g("n_pinfo"), 1, "player info");
    assertEqual(g.parm(0), 3, "the player's slot");

    // the engine's own changes of a name and of colours are told too
    parseMessage([svc_updatename, 0, ...text("zed")], PROTOCOL_ICARO);
    assertEqual(g.g("n_pinfo"), 2, "a name");
    assertEqual(g.parm(0), 0);
    parseMessage([svc_updatecolors, 0, 0x4d], PROTOCOL_ICARO);
    assertEqual(g.g("n_pinfo"), 3, "colours");

    clCSQCSignonBegun();
    assertEqual(g.g("n_sinfo"), 1, "server info");

    // a later rule change is told once the client has joined, not before
    const signon = cls.signon;
    try {
      cls.signon = SIGNONS - 1;
      parseMessage([svc_stufftext, ...text("//svi rule 1\n")], PROTOCOL_ICARO);
      assertEqual(g.g("n_sinfo"), 1, "not before joining");
      cls.signon = SIGNONS;
      parseMessage([svc_stufftext, ...text("//svi rule 2\n")], PROTOCOL_ICARO);
      assertEqual(g.g("n_sinfo"), 2, "a rule changed");
    } finally {
      cls.signon = signon;
    }
  } finally {
    clShutdownCSProgs();
  }
  assert(clState.csqcPlayerInfoChanged === null, "hook left");
  assert(clState.csqcServerInfoChanged === null, "hook left");

  // a program without them is not in the way
  loadWith({ CSQC_DrawHud: [] });
  try {
    assert(clState.csqcPlayerInfoChanged === null, "no hook");
    clCSQCSignonBegun();
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc info: cl_cmd is the program's GameCommand while it is loaded", () => {
  assert(cmdFindCommand("cl_cmd") === null, "not before");
  loadWith({
    CSQC_DrawHud: [],
    GameCommand: [["print", { arg: 0 }]],
  });
  try {
    const out = captured(() => cmdExecuteString("cl_cmd hello world"));
    assert(out.includes("hello world"), out);
  } finally {
    clShutdownCSProgs();
  }
  assert(cmdFindCommand("cl_cmd") === null, "removed at unload");
  loadWith({ CSQC_DrawHud: [] });
  try {
    assert(cmdFindCommand("cl_cmd") === null, "none without GameCommand");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc info: getlocaluserinfo and setlocaluserinfo keep to keys the player could set", () => {
  const saved = ["_cl_name", "topcolor", "bottomcolor", "_cl_rate"].map((n) =>
    [n, cvarVariableString(n)] as const
  );
  const set = (key: string, value: string): Call => [
    "setlocaluserinfo",
    { f: 0 },
    key,
    value,
  ];
  try {
    cmdExecuteString('name "Original"', srcCommand);
    cmdExecuteString("color 3 5", srcCommand);
    const read = (key: string) => {
      loadWith({
        CSQC_DrawHud: [],
        CSQC_Parse_CenterPrint: [
          ["getlocaluserinfo", { f: 0 }, key],
          ["print", { prev: "s" }],
        ],
      });
      try {
        return captured(() => required(clState.csqcParseCenterPrint)("x"));
      } finally {
        clShutdownCSProgs();
      }
    };
    assertEqual(read("name"), "Original");
    assertEqual(read("topcolor"), "3");
    assertEqual(read("bottomcolor"), "5");
    assertEqual(read("*ip"), "", "no star key");

    const change = (calls: Call[], downloaded = false) => {
      loadWith(
        { CSQC_DrawHud: [], CSQC_Parse_CenterPrint: calls },
        downloaded,
      );
      try {
        return captured(() => required(clState.csqcParseCenterPrint)("x"));
      } finally {
        clShutdownCSProgs();
      }
    };
    change([set("NAME", "Zed"), set("topcolor", "9"), set("bottomcolor", "2")]);
    assertEqual(cvarVariableString("_cl_name"), "Zed", "case folded");
    assertEqual(cvarVariableString("topcolor"), "9", "top colour");
    assertEqual(cvarVariableString("bottomcolor"), "2", "bottom colour");

    // a value that would carry a second command stays one name
    change([set("name", 'a"; quit; "b')]);
    const name = cvarVariableString("_cl_name");
    assert(!name.includes(";") && !name.includes('"'), name);

    // keys it must not set
    const refused = change([
      set("*ip", "1.2.3.4"),
      set("*client", "x"),
      set("team", "red"),
      set("password", "hunter2"),
      set("spectator", "1"),
      set('name"', "evil"),
      set("name\\x", "evil"),
    ]);
    assert(refused.includes("can't be set"), refused);
    assert(!cvarVariableString("_cl_name").includes("evil"), "name kept");
    assertEqual(cvarVariableString("topcolor"), "9", "colours kept");

    // a downloaded program may set nothing
    const before = [
      cvarVariableString("_cl_name"),
      cvarVariableString("topcolor"),
    ];
    const denied = change(
      [set("name", "Hacked"), set("topcolor", "1"), set("rate", "1000")],
      true,
    );
    assert(denied.includes("can't be set"), denied);
    assertJson(
      [cvarVariableString("_cl_name"), cvarVariableString("topcolor")],
      before,
      "a downloaded program changed the player's info",
    );
  } finally {
    for (const [n, v] of saved) cvarSet(n, v);
  }
});

Deno.test("csqc info: clipboard_set works only for a key press, and setwindowcaption is capped and put back", () => {
  const savedPort = [shellPort.setClipboard, shellPort.setTitle] as const;
  const copied: string[] = [];
  const titles: (string | null)[] = [];
  shellPort.setClipboard = (t) => (copied.push(t), true);
  shellPort.setTitle = (t) => void titles.push(t);
  const savedDest = keyState.keyDest;
  try {
    keyState.keyDest = key_game;
    loadWith({
      CSQC_DrawHud: [],
      CSQC_InputEvent: {
        calls: [["clipboard_set", "from a key"]],
        returns: 1,
      },
      CSQC_Parse_CenterPrint: [
        ["clipboard_set", "no gesture"],
        ["clipboard_set", "x".repeat(20000)],
        ["setwindowcaption", "A\u0001B" + "c".repeat(100)],
      ],
    });
    const out = captured(() => required(clState.csqcParseCenterPrint)("x"));
    assertJson(copied, [], "nothing copied outside a key press");
    assert(out.includes("only from a key press"), out);
    assertEqual(titles.length, 1, "caption");
    assertEqual(titles[0]?.length, 64, "capped");
    assert(
      titles[0]?.startsWith("AB"),
      "control character dropped: " + titles[0],
    );

    keyEvent(113, true);
    assertJson(copied, ["from a key"], "copied for a key press");
    keyEvent(113, false);
    assertJson(copied, ["from a key"], "a release is not a gesture");

    clShutdownCSProgs();
    assertEqual(titles[titles.length - 1], null, "the title put back");
  } finally {
    clShutdownCSProgs();
    keyState.keyDest = savedDest;
    [shellPort.setClipboard, shellPort.setTitle] = savedPort;
  }

  // a program that set no caption leaves the title alone
  titles.length = 0;
  shellPort.setTitle = (t) => void titles.push(t);
  try {
    loadWith({ CSQC_DrawHud: [] });
    clShutdownCSProgs();
    assertJson(titles, [], "untouched");
  } finally {
    shellPort.setTitle = savedPort[1];
  }
});

Deno.test("csqc info: CSQC_Parse_SetAngles can keep the engine from setting the view, for the server's own program", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const angles = (
    g: FullProgram,
  ) => [g.parm(0), g.parm(1), g.parm(2), g.parm(3)];
  const savedAngles = Float32Array.from(cl.viewangles);
  const turn = [svc_setangle, 64, 0, 0]; // 90 degrees of pitch
  const run = (returns: number) => {
    cl.viewangles.set([1, 2, 3]);
    return withFull(
      {
        CSQC_Init: [],
        CSQC_DrawHud: [],
        CSQC_Parse_SetAngles: { calls: [], returns },
      },
      (g) => {
        parseMessage(turn, PROTOCOL_VERSION);
        return {
          view: Array.from(cl.viewangles),
          seen: angles(g),
          n: g.f("n_setang"),
        };
      },
    );
  };
  try {
    const { view, seen, n } = run(1);
    assertJson(view, [1, 2, 3], "the program set the view");
    assertJson(seen, [90, 0, 0, 0], "angles and wasdelta");
    assertEqual(n, 1);
    assertJson(run(0).view, [90, 0, 0], "the engine set the view");

    // a program that is not the server's has no say
    cl.viewangles.set([1, 2, 3]);
    const g = loadWith({
      CSQC_DrawHud: [],
      CSQC_Parse_SetAngles: { calls: [], returns: 1 },
    });
    try {
      assert(clState.csqcParseSetAngles === null, "no hook");
      parseMessage(turn, PROTOCOL_VERSION);
      assertEqual(g.g("n_setang"), 0, "not called");
      assertJson(Array.from(cl.viewangles), [90, 0, 0]);
    } finally {
      clShutdownCSProgs();
    }
  } finally {
    cl.viewangles.set(savedAngles);
  }
});

Deno.test("csqc info: a teleport turns the moves once, even for a program that swallows the turn and rotates the moves", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const view = new Float32Array(3);
  const cmd = () => ({
    msec: 16,
    angles: new Float32Array([0, 0, 0]),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
  });
  const teleport = (count: number) => {
    // one turn, a TURN_SET: yaw 90
    const m = [svc_icaro_teleport, count, 1, 0];
    const f = new DataView(new ArrayBuffer(4));
    for (const q of [0, 90, 0]) {
      f.setFloat32(0, q, true);
      m.push(...new Uint8Array(f.buffer));
    }
    m.push(0, 0, 0, 64, 0, 0); // the view's angles as sent: 16 bits
    return m;
  };
  const framesAfter = (functions: Functions | null, count: number) => {
    clResetPrediction();
    for (let i = 0; i < 4; i++) clStoreCommand(cmd(), -1);
    cl.viewangles.set([5, 6, 7]);
    let result;
    if (functions === null) {
      parseMessage(teleport(count));
    } else {
      withFull(functions, (g) => {
        parseMessage(teleport(count));
        result = g.f("result");
      });
    }
    const angles = [1, 2].map((s) => Array.from(clGetFrame(s).cmd.angles));
    return { angles, view: Array.from(cl.viewangles), result };
  };
  try {
    const plain = framesAfter(null, 1);
    assert(
      plain.angles.some((a) => a.some((v) => v !== 0)),
      "the teleport turned the moves",
    );
    cl.viewangles.set(view);

    const swallowed = framesAfter({
      CSQC_Init: [],
      CSQC_DrawHud: [],
      CSQC_Parse_SetAngles: {
        calls: [["CL_RotateMoves", { v: [0, 90, 0] }]],
        returns: 1,
      },
    }, 2);
    assertJson(swallowed.angles, plain.angles, "turned once, not twice");
    assertEqual(swallowed.result, 0, "CL_RotateMoves says it did nothing");
    assertJson(swallowed.view, [5, 6, 7], "the program kept the view");
  } finally {
    clResetPrediction();
  }

  // on a stream that doesn't tell of turns, the program's rotation is made
  clResetPrediction();
  for (let i = 0; i < 4; i++) clStoreCommand(cmd(), -1);
  withFull(
    {
      CSQC_Init: [],
      CSQC_DrawHud: [],
      CSQC_Parse_SetAngles: {
        calls: [["CL_RotateMoves", { v: [0, 90, 0] }]],
        returns: 1,
      },
    },
    (g) => {
      parseMessage([svc_setangle, 0, 64, 0], PROTOCOL_VERSION);
      assertEqual(g.f("result"), 1, "CL_RotateMoves turned them");
    },
  );
  assertNear(clGetFrame(2).cmd.angles[1], -90, 1e-2, "turned by the program");
  clResetPrediction();
});

/** Loads `functions` as csprogs.dat; returns the reader of its globals */
function loadHostProg(functions: Functions) {
  const p = program(functions);
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
    "the program didn't load",
  );
  return { g: (name: string) => clQcvm.prGlobalsFloat[p.ofs[name]] };
}

const hostRoom = (
  id: string,
  name: string,
  map: string,
  playerCount: number,
  maxPlayers: number,
) => ({
  id,
  name,
  map,
  playerCount,
  maxPlayers,
});
const HOST_ROOMS = [
  hostRoom("AAAAAA", "Alpha", "e1m1", 2, 8),
  hostRoom("BBBBBB", "Bravo", "e1m2", 5, 8),
  hostRoom("CCCCCC", "Charlie", "dm4", 0, 4),
];
const hostTick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Loads a program that refreshes the list and one that queries it */
async function hostProgram(
  rooms: typeof HOST_ROOMS,
  query: Call[],
  clock = () => 0,
) {
  let asked = 0;
  csqcHostcacheSetSource(() => {
    asked++;
    return Promise.resolve({ reply: rooms, join: (id) => "lobby:" + id });
  }, clock);
  const g = loadHostProg({
    CSQC_DrawHud: [],
    CSQC_Parse_CenterPrint: [["refreshhostcache"]],
    CSQC_Parse_Print: query,
  });
  required(clState.csqcParseCenterPrint)("go");
  await hostTick();
  return {
    g,
    asked: () => asked,
    refresh: async () => {
      required(clState.csqcParseCenterPrint)("go");
      await hostTick();
    },
    query: () => captured(() => required(clState.csqcParsePrint)("q\n")),
  };
}

const hostName = (i: number): Call[] => [
  ["gethostcachestring", { f: 0 }, { f: i }],
  ["print", { prev: "s" }],
];

Deno.test("csqc hostcache: the lobby's rooms are read by field and index", async () => {
  try {
    const h = await hostProgram(HOST_ROOMS, [
      ["gethostcachevalue", { f: 1 }], // r0: total
      ["gethostcachevalue", { f: 0 }], // r1: in view
      ["gethostcachenumber", { f: 5 }, { f: 0 }], // r2: maxplayers of 0
      ["gethostcacheindexforkey", "maxplayers"], // r3
      ["gethostcacheindexforkey", "nope"], // r4
      ["gethostcachenumber", { f: 4 }, { f: 9 }], // r5: no such host
      ...hostName(0),
      ["print", "|"],
      ["gethostcachestring", { f: 1 }, { f: 0 }],
      ["print", { prev: "s" }],
      ["print", "|"],
      ["gethostcachestring", { f: 3 }, { f: 1 }],
      ["print", { prev: "s" }],
      ["print", "|"],
      ["gethostcachestring", { f: 4 }, { f: 1 }],
      ["print", { prev: "s" }],
      ["print", "|"],
      ["gethostcachestring", { f: 0 }, { f: -1 }],
      ["print", { prev: "s" }],
    ]);
    const out = h.query();
    assert(out.includes("Alpha|lobby:AAAAAA|e1m2|5|"), out);
    assertEqual(h.g.g("r0"), 3, "total");
    assertEqual(h.g.g("r1"), 3, "view before a sort is the list");
    assertEqual(h.g.g("r2"), 8, "maxplayers");
    assertEqual(h.g.g("r3"), 5, "index for maxplayers");
    assertEqual(h.g.g("r4"), -1, "unknown key");
    assertEqual(h.g.g("r5"), 0, "no such host");
  } finally {
    clShutdownCSProgs();
    csqcHostcacheSetSource(null);
  }
});

Deno.test("csqc hostcache: sort and masks make the view", async () => {
  try {
    const sorted = await hostProgram(HOST_ROOMS, [
      ["sethostcachesort", { f: 4 }, { f: 1 }], // numplayers, descending
      ["resethostcachemasks"],
      ["sethostcachemasknumber", { f: 0 }, { f: 5 }, { f: 8 }, { f: 4 }],
      ["resorthostcache"],
      ["gethostcachevalue", { f: 0 }], // r4: the view
      ["gethostcachevalue", { f: 1 }], // r5: still every room
      ["gethostcachevalue", { f: 6 }], // r6: sort field
      ["gethostcachevalue", { f: 7 }], // r7: descending
      ...hostName(0),
      ["print", "|"],
      ...hostName(1),
      ["print", "|"],
      ...hostName(2),
    ]);
    const out = sorted.query();
    assert(out.includes("Bravo|Alpha|"), "by players, descending: " + out);
    assertEqual(sorted.g.g("r4"), 2, "two rooms of 8");
    assertEqual(sorted.g.g("r5"), 3, "total");
    assertEqual(sorted.g.g("r6"), 4);
    assertEqual(sorted.g.g("r7"), 1);
    clShutdownCSProgs();

    // a string mask ignores case; an OR rule adds to what passed
    const text = await hostProgram(HOST_ROOMS, [
      ["sethostcachesort", { f: 0 }, { f: 0 }],
      ["sethostcachemaskstring", { f: 0 }, { f: 0 }, "ALP", { f: 8 }],
      ["resorthostcache"],
      ["gethostcachevalue", { f: 0 }], // r3
      ["sethostcachemaskstring", { f: 512 }, { f: 3 }, "dm", { f: 0 }],
      ["resorthostcache"],
      ["gethostcachevalue", { f: 0 }], // r6
      ...hostName(0),
      ["print", "|"],
      ...hostName(1),
    ]);
    const both = text.query();
    assertEqual(text.g.g("r3"), 1, "starts with ALP");
    assertEqual(text.g.g("r6"), 2, "or a dm map");
    assert(both.includes("Alpha|Charlie"), both);
  } finally {
    clShutdownCSProgs();
    csqcHostcacheSetSource(null);
  }
});

Deno.test("csqc hostcache: a refresh asks at most every three seconds, and unloading forgets the list", async () => {
  let time = 0;
  try {
    const h = await hostProgram(
      HOST_ROOMS,
      [["gethostcachevalue", { f: 1 }]],
      () => time,
    );
    assertEqual(h.asked(), 1);
    time = 2000;
    await h.refresh();
    assertEqual(h.asked(), 1, "too soon");
    time = 3500;
    await h.refresh();
    assertEqual(h.asked(), 2, "later");
    h.query();
    assertEqual(h.g.g("r0"), 3);
    clShutdownCSProgs();

    // nothing carries over to the next program
    const next = loadHostProg({
      CSQC_DrawHud: [],
      CSQC_Parse_Print: [["gethostcachevalue", { f: 1 }]],
    });
    required(clState.csqcParsePrint)("q\n");
    assertEqual(next.g("r0"), 0, "an empty list");
  } finally {
    clShutdownCSProgs();
    csqcHostcacheSetSource(null);
  }
});

Deno.test("csqc hostcache: a hostile reply is cut down, and a program with no lobby gets an empty list", async () => {
  try {
    const hostile = [
      null,
      "x",
      7,
      { id: 5, map: "m" },
      { id: "NOPLAY", map: "m" },
      { id: "BAD", map: "m", playerCount: "9", maxPlayers: 8 },
      hostRoom("NOJOIN", "x", "m", 1, 2),
      hostRoom("CTRL", "A\u0001B\nC" + "x".repeat(200), "map\u0000", 1, 2),
      {
        id: "RTC",
        transport: "rtc",
        hostName: "Host",
        map: "dm1",
        players: 3,
        maxPlayers: 4,
      },
    ];
    for (let i = 0; i < 400; i++) {
      hostile.push(hostRoom("R" + i, "r", "m", 0, 1));
    }
    let asked = 0;
    csqcHostcacheSetSource(() => {
      asked++;
      return Promise.resolve({
        reply: hostile,
        join: (id) => id === "NOJOIN" ? null : "lobby:" + id,
      });
    }, () => 0);
    const g = loadHostProg({
      CSQC_DrawHud: [],
      CSQC_Parse_CenterPrint: [["refreshhostcache"]],
      CSQC_Parse_Print: [
        ["gethostcachevalue", { f: 1 }], // r0
        ...hostName(0),
        ["print", "|"],
        ["gethostcachestring", { f: 3 }, { f: 0 }],
        ["print", { prev: "s" }],
        ["print", "|"],
        ...hostName(1),
        ["print", "|"],
        ["gethostcachestring", { f: 1 }, { f: 1 }],
        ["print", { prev: "s" }],
      ],
    });
    required(clState.csqcParseCenterPrint)("go");
    await hostTick();
    const out = captured(() => required(clState.csqcParsePrint)("q\n"));
    assertEqual(g.g("r0"), 256, "capped");
    const [first, map, second, address] = out.split("|");
    assertEqual(first.length, 64, "a string is cut: " + first.length);
    assert(first.startsWith("ABC"), "control characters dropped: " + first);
    assertEqual(map, "map");
    assertEqual(second, "Host", "a browser-hosted room");
    assertEqual(address, "lobby:RTC");
    clShutdownCSProgs();

    // no lobby: nothing to ask
    csqcHostcacheSetSource(() => null, () => 0);
    const none = loadHostProg({
      CSQC_DrawHud: [],
      CSQC_Parse_CenterPrint: [["refreshhostcache"]],
      CSQC_Parse_Print: [["gethostcachevalue", { f: 1 }]],
    });
    required(clState.csqcParseCenterPrint)("go");
    await hostTick();
    required(clState.csqcParsePrint)("q\n");
    assertEqual(none.g("r0"), 0);
    assert(asked === 1, "the first source was asked once");
  } finally {
    clShutdownCSProgs();
    csqcHostcacheSetSource(null);
  }
});

/** The bytes the pointer holds, up to a NUL */
function heapString(ptr: number) {
  prSwitchQCVM(clQcvm);
  try {
    let out = "";
    for (let i = 0; i < 64; i++) {
      const c = prPtrGetU8(ptr + i);
      if (c === 0) break;
      out += String.fromCharCode(c);
    }
    return out;
  } finally {
    prSwitchQCVM(null);
  }
}

/** Loads a program from calls in CSQC_Init; returns its globals as integers */
function loadInit(calls: Call[]) {
  const p = program({ CSQC_DrawHud: [], CSQC_Init: calls });
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null),
    "the program didn't load",
  );
  return Object.assign((name: string) => clQcvm.prGlobalsInt[p.ofs[name]], {
    f: (name: string, k = 0) => clQcvm.prGlobalsFloat[p.ofs[name] + k],
  });
}

Deno.test("csqc: a player's colour follows a change of the palette", () => {
  const entry = 0x48; // of shirt colour 4
  const saved = { scores: cl.scores, entry: d8to24table[entry] };
  const topcolor = () => {
    const word = loadInit([
      ["getplayerkeyvalue", { f: 0 }, "topcolor_rgb"], // r0
      ["stov", { prev: "s" }], // r1
    ]);
    try {
      return [0, 1, 2].map((k) => word.f("r1", k)).join(" ");
    } finally {
      clShutdownCSProgs();
    }
  };
  cl.scores = [{ name: "ann", frags: 0, colors: 0x4d, entertime: 0 }];
  try {
    d8to24table[entry] = 0xff0000ff;
    assertEqual(topcolor(), "1 0 0", "red");
    assertEqual(topcolor(), "1 0 0", "the same again");
    d8to24table[entry] = 0xffff0000;
    assertEqual(topcolor(), "0 0 1", "blue");
  } finally {
    cl.scores = saved.scores;
    d8to24table[entry] = saved.entry;
  }
});

Deno.test("csqc blobs: a key's bytes go to a pointer, its size comes without one, and setlocaluserinfoblob takes the same keys as setlocaluserinfo", () => {
  const saved = cvarVariableString("_cl_name");
  try {
    cmdExecuteString('name "Ranger"', srcCommand);
    let word = loadInit([
      ["memalloc", 64], // r0
      ["getlocaluserinfoblob", { f: 0 }, "name", { prev: "s" }, 64], // r1
      ["getlocaluserinfoblob", { f: 0 }, "name"], // r2
      ["serverkeyblob", "maxclients"], // r3
      ["getplayerkeyblob", { f: 99 }, "name"], // r4
      ["getlocaluserinfoblob", { f: 1 }, "name"], // r5
    ]);
    try {
      assertEqual(word("r1"), 6, "the size, with a pointer");
      assertEqual(heapString(word("r0")), "Ranger");
      assertEqual(word("r2"), 6, "the size, without one");
      assertEqual(word("r3"), 1, "maxclients is one digit");
      assertEqual(word("r4"), 0, "no such player");
      assertEqual(word("r5"), 0, "no such seat");
    } finally {
      clShutdownCSProgs();
    }

    // the bytes are cut to the size the program gave
    word = loadInit([
      ["memalloc", 64],
      ["getlocaluserinfoblob", { f: 0 }, "name", { prev: "s" }, 3],
    ]);
    try {
      assertEqual(word("r1"), 3, "cut to three");
      assertEqual(heapString(word("r0")), "Ran");
    } finally {
      clShutdownCSProgs();
    }

    // setlocaluserinfoblob reads its bytes as the text setlocaluserinfo gets:
    // "Zed" and a NUL, as one little-endian word
    word = loadInit([
      ["memalloc", 8],
      ["memsetval", { prev: "s" }, { f: 0 }, 0x0064655a],
      ["setlocaluserinfoblob", { f: 0 }, "name", { prev: "s" }, 3],
    ]);
    try {
      assertEqual(cvarVariableString("_cl_name"), "Zed");
    } finally {
      clShutdownCSProgs();
    }

    // the string form, and a key the player can't set, are as for
    // setlocaluserinfo
    loadInit([["setlocaluserinfoblob", { f: 0 }, "name", "Quake"]]);
    assertEqual(cvarVariableString("_cl_name"), "Quake");
    clShutdownCSProgs();
    let said = "";
    try {
      said = captured(() => {
        loadInit([["setlocaluserinfoblob", { f: 0 }, "*ip", "1.2.3.4"]]);
      });
    } finally {
      clShutdownCSProgs();
    }
    assert(said.includes("can't be set"), said);
  } finally {
    cmdExecuteString('name "' + saved + '"', srcCommand);
  }
});

Deno.test("csqc getplayerstat reads the watched player's stat as the type asked, and any other player's as nothing", () => {
  const saved = [
    cl.viewentity,
    cl.stats[7],
    cl.statsf[7],
    cl.stats[8],
  ] as const;
  try {
    cl.viewentity = 1;
    cl.stats[7] = 0x0102;
    cl.statsf[7] = 12.5;
    cl.statsf[8] = -3;
    const word = loadInit([
      ["getplayerstat", { f: 0 }, { f: 7 }, { f: 8 }], // r0: integer
      ["getplayerstat", { f: 0 }, { f: 7 }, { f: 2 }], // r1: float
      ["getplayerstat", { f: 0 }, { f: 7 }, { f: 3 }], // r2: vector
      ["getplayerstat", { f: 1 }, { f: 7 }, { f: 8 }], // r3: another player
      ["getplayerstat", { f: 0 }, { f: 999 }, { f: 8 }], // r4: no such stat
    ]);
    try {
      assertEqual(word("r0"), 0x0102, "integer");
      assertEqual(word.f("r1"), 12.5, "float");
      assertEqual(word.f("r2"), 12.5, "vector x");
      assertEqual(word.f("r2", 1), -3, "vector y");
      assertEqual(word("r3"), 0, "another player's stat");
      assertEqual(word("r4"), 0, "a stat out of range");
    } finally {
      clShutdownCSProgs();
    }
  } finally {
    [cl.viewentity, cl.stats[7], cl.statsf[7], cl.stats[8]] = saved;
    cl.statsf[8] = 0;
  }
});

Deno.test("csqc location names: a file's points and boxes give the nearest place, and a map with none says someplace", () => {
  assertEqual(csqcLocNearest([], 1, 2, 3), "someplace");
  const places = csqcLocParse(
    [
      "8 16 24 red tower", // eighths of a unit: (1, 2, 3)
      "bad line",
      '0,0,0,100,50,10,"the pit"',
      "x 1 2 text",
      "1600 0 0 far",
      "",
    ].join("\r\n"),
  );
  assertEqual(
    places.map((l) => l.name).join("|"),
    "red tower|the pit|far",
    "a word that isn't a number, a short line and a blank are skipped",
  );
  // inside the box: the first place that holds the point
  assertEqual(csqcLocNearest(places, 50, 25, 5), "the pit");
  // outside every box: the nearest
  assertEqual(csqcLocNearest(places, 1, 2, 3), "red tower", "on the point");
  assertEqual(csqcLocNearest(places, 95, 0, 5), "the pit", "near the box");
  assertEqual(csqcLocNearest(places, 190, 0, 0), "far", "near the far point");
  // a program asking while no map is loaded gets someplace
  const w = cl.worldmodel;
  cl.worldmodel = null;
  try {
    const word = loadInit([["getlocationname", { v: [1, 2, 3] }]]);
    try {
      assertEqual(
        clQcvm.prStringsData === undefined,
        false,
      );
      assertEqual(word("r0") !== 0, true, "a string came back");
    } finally {
      clShutdownCSProgs();
    }
  } finally {
    cl.worldmodel = w;
  }
});

Deno.test("csqc mouse target: 2 is the held cursor, 1 the game's, and getextresponse has nothing", () => {
  const was = csqcInput.cursor;
  try {
    const word = loadInit([
      ["getmousetarget"], // r0
      ["setmousetarget", { f: 2 }],
      ["getmousetarget"], // r2
      ["getcursormode"], // r3
      ["setmousetarget", { f: 1 }],
      ["getmousetarget"], // r5
      ["getextresponse"], // r6
    ]);
    try {
      assertEqual(word.f("r0"), 1);
      assertEqual(word.f("r2"), 2);
      assertEqual(word.f("r3"), 1, "setcursormode's");
      assertEqual(word.f("r5"), 1);
      assertEqual(word("r6"), 0, "the null string");
    } finally {
      clShutdownCSProgs();
    }
  } finally {
    csqcInput.cursor = was;
  }
});

Deno.test("csqc consoles: con_printf makes one, con_getset reads it, and a click on a drawn link is handed to CSQC_ConsoleLink", () => {
  const say = (...calls: Call[]): Call[] =>
    calls.flatMap((c) => [c, ["print", { prev: "s" }], ["print", "|"]]);
  const out = captured(() =>
    withFull({
      CSQC_DrawHud: [
        ["con_draw", "t", { v: [0, 0, 0] }, { v: [400, 100, 0] }, { f: 8 }],
      ],
      CSQC_Init: [
        ["con_printf", "t", "a ^[link\\k\\v^] b\n"],
        ...say(
          ["con_getset", "t", "linecount"],
          ["con_getset", "t", "name"],
          ["con_getset", "none", "name"],
        ),
        ["con_printf", "u", "x\n"],
        ...say(
          ["con_getset", "t", "next"],
          ["con_getset", "u", "next"],
        ),
      ],
      CSQC_InputEvent: {
        calls: [[
          "con_input",
          "t",
          { arg: 0, f: true },
          { arg: 1, f: true },
          { arg: 2, f: true },
        ]],
        returns: 0,
      },
      CSQC_ConsoleLink: {
        calls: [["print", { arg: 0 }], ["print", "|"], ["print", { arg: 1 }]],
        returns: 1,
      },
    }, (g) => {
      // draw it so its link has a place, point at the link, and click
      withHud({ health: 100 }, () => sbarDraw());
      const w = drawGetVirtualWidth();
      const h = drawGetVirtualHeight();
      inWebPort.csqcMouse(3, 24, 96, w, h);
      assertEqual(g.f("r0"), 1, "con_input took the mouse position");
      keyEvent(K_MOUSE1, true);
      keyEvent(K_MOUSE1, false);
      // away from the link, a click is handed over to no one
      inWebPort.csqcMouse(3, 300, 10, w, h);
      keyEvent(K_MOUSE1, true);
      keyEvent(K_MOUSE1, false);
    })
  );
  assertEqual(
    withoutSize(out),
    "1|t||u||link|\\k\\v",
    "lines, name, no such console, next, last; then the one link click",
  );
});

Deno.test("csqc net: enablecsqc, a SendEntity entity, CSQC_Ent_Update and a sendevent round trip over the real writers and readers", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  // This realm's server is the test's: the server's handler and the VM's
  // server, where the page wired its own
  const registered = cmdFindCommand("enablecsqc")!;
  const pageHandler = registered.fn;
  registered.fn = hostEnableCsqcF;
  const pageTable = svQcvm.edictTable;
  svQcvm.edictTable = sv;
  const saved = [cls.state, cls.signon, cls.demoplayback] as const;
  cls.state = ca_connected;
  cls.demoplayback = false;
  cls.signon = SIGNONS;
  try {
    withE2eServer(({ client, progs, pings }) => {
      const csprogs = program({
        CSQC_Init: [],
        CSQC_DrawHud: [["sendevent", "ping", "f", { f: 3 }]],
        CSQC_Ent_Update: [["readbyte"], ["readbyte"]],
      });
      const file = new Uint8Array(csprogs.data);
      withIdentity(
        { hash: comBlockChecksum(file), size: file.length },
        () => {
          try {
            // the client program loads full and asks for the entities
            const asked = sent(() =>
              assert(
                clLoadCSProgsFrom((f) =>
                  f === "csprogs.dat" ? csprogs.data : null
                ),
                "loaded",
              )
            );
            assertEqual(asked[0], clc_stringcmd, "a stringcmd");
            const line = String.fromCharCode(...asked.slice(1, -1));
            assertEqual(line, "enablecsqc", "what it sent");
            assert(svCsqcActive(client) === false, "not yet");
            svExecuteUserCommand(client, line, false);
            assert(svCsqcActive(client), "the server takes it");

            // the server's SendEntity entity, written by its real writer
            const ent = required(sv.edicts)[2];
            ent._fieldAccessor.setInt32(110, progs.send.number);
            ent._fieldAccessor.setFloat(111, 0);
            svCsqcSnapshot(client, required(client.edict), new Uint8Array([1]));
            const out = new SizeBuf();
            out.data = new Uint8Array(1400);
            out.maxsize = 1400;
            svCsqcWriteEntities(client, out);
            assert(out.cursize > 0, "an update was written");

            // the client's real parser runs CSQC_Ent_Update on it
            const wire = [...out.data.subarray(0, out.cursize), SVC_NOP];
            assertEqual(parseMessage(wire), wire.length, "read to the end");
            const f = (name: string) =>
              clQcvm.prGlobalsFloat[csprogs.ofs[name]];
            assertEqual(f("n_ent"), 1, "CSQC_Ent_Update ran");
            assertEqual(f("r0"), 7, "first byte");
            assertEqual(f("r1"), 9, "second byte");
            prSwitchQCVM(clQcvm);
            try {
              const table = clQcvm.edictTable;
              const live = required(table.edicts)
                .slice(1, table.numEdicts)
                .filter((e) => e.free === false);
              assertEqual(live.length, 1, "the client has the entity");
            } finally {
              prSwitchQCVM(null);
            }

            // sendevent, read by the server's real reader
            const event = sent(() => clDrawCSQCHud(false, false));
            const msg = new SizeBuf();
            msg.data = new Uint8Array(event);
            msg.maxsize = event.length;
            msg.cursize = event.length;
            const savedNet = msgState.netMessage;
            try {
              msgState.netMessage = msg;
              msgBeginReading();
              assertEqual(msgReadByte(), clcfte_qcrequest, "clc 81");
              assert(svReadQcRequest(client), "the server read it");
              assertEqual(msgState.msgReadCount, event.length, "all of it");
            } finally {
              msgState.netMessage = savedNet;
            }
            assertEqual(pings.join(), "3", "CSEv_ping_f got the float");
          } finally {
            clShutdownCSProgs();
          }
        },
      );
    });
  } finally {
    registered.fn = pageHandler;
    svQcvm.edictTable = pageTable;
    [cls.state, cls.signon, cls.demoplayback] = saved;
  }
});

Deno.test("csqc common builtins: bound by number and by name, and print what they return", () => {
  const out = runInit([
    ["strtrim", "  trimmed  "],
    ["print", { prev: "s" }],
    ["digest_hex", "MD5", "abc"],
    ["print", { prev: "s" }],
    ["buf_create"],
    ["bufstr_add", { prev: "f" }, "kept", { f: 1 }],
    ["bufstr_get", { f: 1 }, { f: 0 }],
    ["print", { prev: "s" }],
  ], false).out;
  assert(out.includes("trimmed"), out);
  assert(!out.includes(" trimmed"), "strtrim left the space: " + out);
  assert(out.includes("900150983cd24fb0d6963f7d28e17f72"), out);
  assert(out.includes("kept"), out);
});

Deno.test("csqc common builtins: callfunction, isfunction and builtin_find", () => {
  const read = load({
    CSQC_Init: [
      ["callfunction", "CSQC_DrawHud"],
      ["callfunction", "no_such_function"],
      ["isfunction", "CSQC_DrawHud"],
    ],
    CSQC_DrawHud: [],
  });
  try {
    assertEqual(read("n_hud"), 1, "callfunction ran the function once");
    assertEqual(read("result"), 1, "isfunction found it");
  } finally {
    clShutdownCSProgs();
  }

  const number = (name: string) => {
    const r = load({
      CSQC_Init: [["builtin_find", name]],
      CSQC_DrawHud: [],
    });
    try {
      return r("result");
    } finally {
      clShutdownCSProgs();
    }
  };
  assertEqual(number("digest_hex"), 639, "a numbered builtin");
  assertEqual(number("bufstr_get"), 466, "another");
  assertEqual(number("sendevent"), 359, "another row's");
  assertEqual(number("no_such_builtin"), 0, "none");
});

Deno.test("csqc common builtins: registercvar makes a cvar once, and not past the cap", () => {
  const names = ["csqctest_cv1", "bind", "a b", ""];
  load({
    CSQC_Init: [
      ["registercvar", "csqctest_cv1", "7"],
      ["registercvar", "csqctest_cv1", "9"],
      ...names.slice(1).map((n): Call => ["registercvar", n, "1"]),
    ],
    CSQC_DrawHud: [],
  });
  try {
    assertEqual(cvarVariableString("csqctest_cv1"), "7", "made once, as given");
    assert(cmdFindCommand("bind") !== null, "bind is still a command");
  } finally {
    clShutdownCSProgs();
  }
});

Deno.test("csqc registercvar's saved flag: the player's own program keeps a setting; a downloaded one neither writes nor reads one", () => {
  const map = new Map();
  storageRegisterSettings({
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
    keys: () => [...map.keys()],
  });
  const calls = (
    name: string,
  ): Call[] => [["registercvar", name, "1", { f: 32 }]];
  try {
    map.set("quake_progcvar_csqcsave_own", "5");
    loadWith({ CSQC_Init: calls("csqcsave_own"), CSQC_DrawHud: [] }, false);
    try {
      assertEqual(cvarVariableString("csqcsave_own"), "5", "read back");
      cvarSet("csqcsave_own", "6");
      assertEqual(map.get("quake_progcvar_csqcsave_own"), "6", "saved");
    } finally {
      clShutdownCSProgs();
    }

    // another mod's saved value, and the server's program
    map.set("quake_progcvar_csqcsave_down", "5");
    loadWith({ CSQC_Init: calls("csqcsave_down"), CSQC_DrawHud: [] }, true);
    try {
      assertEqual(cvarVariableString("csqcsave_down"), "1", "not read");
      cvarSet("csqcsave_down", "6");
      assertEqual(map.get("quake_progcvar_csqcsave_down"), "5", "not written");
      assertEqual(map.size, 2, "no other key");
    } finally {
      clShutdownCSProgs();
    }

    // the flag doesn't outlive the program
    loadWith({ CSQC_Init: [], CSQC_DrawHud: [] }, false);
    clShutdownCSProgs();
  } finally {
    storageRegisterSettings(null);
  }
});

Deno.test("csqc file builtins: a program writes, reads and loses open files at unload, and its path can't leave data/", () => {
  const stored = () => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      keys.push(required(localStorage.key(i)));
    }
    return keys.filter((key) => key.endsWith("data/csqctest.txt"));
  };
  localStorage.clear();
  let out;
  try {
    out = captured(() => {
      load({
        CSQC_DrawHud: [],
        CSQC_Init: [
          ["print", "^"],
          ["fopen", "csqctest.txt", { f: 2 }],
          ["fputs", { f: 1 }, "hello\nworld\n"],
          ["fclose", { f: 1 }],
          ["fopen", "csqctest.txt", { f: 0 }],
          ["fgets", { f: 1 }],
          ["print", { prev: "s" }],
          ["print", "|"],
          ["fclose", { f: 1 }],
          ["fopen", "../csqctest.txt", { f: 2 }],
          ["ftos", { prev: "f" }],
          ["print", { prev: "s" }],
          ["print", "|"],
          ["search_begin", "no/such/*", { f: 0 }, { f: 1 }],
          ["ftos", { prev: "f" }],
          ["print", { prev: "s" }],
          // left open: the unload saves it
          ["fopen", "csqctest.txt", { f: 1 }],
          ["fputs", { f: 1 }, "late\n"],
        ],
      });
    });
    assertEqual(
      out.split("^")[1].split("|").slice(0, 3).join("|"),
      "hello|qcfopen: Access denied: ../csqctest.txt\n-1|-1",
    );
  } finally {
    clShutdownCSProgs();
  }
  assertEqual(stored().length, 1);
  assertEqual(localStorage.getItem(stored()[0]), "hello\nworld\nlate\n");
  localStorage.clear();
});

Deno.test("csqc file builtins: a downloaded program writes only under data/csqc/<hash>/", () => {
  const p = program({
    CSQC_DrawHud: [],
    CSQC_Init: [
      ["fopen", "dl.txt", { f: 2 }],
      ["fputs", { f: 1 }, "mine\n"],
      ["fclose", { f: 1 }],
      ["fopen", "../dl.txt", { f: 2 }],
    ],
  });
  const hex = (comBlockChecksum(new Uint8Array(p.data)) >>> 0).toString(16);
  localStorage.clear();
  try {
    captured(() => {
      assert(
        clLoadCSProgsFrom((f) => f === "csprogs.dat" ? p.data : null, true),
        "the program didn't load",
      );
    });
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      keys.push(required(localStorage.key(i)));
    }
    assertEqual(keys.length, 1);
    assert(
      keys[0].endsWith("data/csqc/" + hex + "/dl.txt"),
      "written under its own folder: " + keys[0],
    );
    assertEqual(localStorage.getItem(keys[0]), "mine\n");
  } finally {
    clShutdownCSProgs();
    localStorage.clear();
  }
});

Deno.test("csqc fonts: loadfont makes a slot findfont finds, drawn from the file's glyphs once it has loaded", async () => {
  const made: string[] = [];
  const loaded = Promise.withResolvers<boolean>();
  csqcFontSetBackend({
    load: (_bytes, family) => {
      made.push(family);
      return loaded.promise;
    },
    glyph: (_family, px, code) => ({
      width: 4,
      height: 4,
      left: 0,
      top: 4,
      advance: px / 2 + (code === 105 ? -2 : 0),
      rgba: new Uint8Array(64),
    }),
    ascent: (_family, px) => px,
  });
  try {
    comAddVirtualFile("fonts/test.ttf", new Uint8Array([1, 2, 3]));
    assertEqual(csqcFontFind("mono"), -1, "none yet");
    const slot = csqcFontLoad("mono", "fonts/test", "16 32 scale=2", -1);
    assertEqual(slot, 1, "the first free slot");
    assertEqual(csqcFontFind("mono"), slot, "found by name");
    assertEqual(csqcFontWidth(slot, 16, 16, "ab", 0), -1, "not loaded yet");
    d2dBeginFrame(320, 200);
    assert(
      !csqcFontDraw(slot, 0, 0, 16, 16, "ab", [1, 1, 1], 1, 0),
      "falls back",
    );
    loaded.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    assertEqual(csqcFontWidth(slot, 16, 16, "ab", 0), 16, "two 8 px glyphs");
    assertEqual(csqcFontWidth(slot, 32, 16, "ab", 0), 32, "scaled by width");
    assertEqual(
      csqcFontWidth(slot, 16, 16, "\u0001ab", 1),
      16,
      "prefix skipped",
    );
    assertEqual(csqcFontWidth(slot, 16, 16, "i", 0), 6, "its own advance");
    assert(csqcFontDraw(slot, 0, 0, 16, 16, "ab", [1, 1, 1], 1, 0), "drawn");
    assertEqual(
      csqcFontLoad("mono", "fonts/test", "8", -1),
      slot,
      "same name, same slot",
    );
    assertEqual(
      csqcFontLoad("x", "fonts/nofile", "8", 5),
      5,
      "a missing file still takes the slot",
    );
    assertEqual(
      csqcFontWidth(5, 8, 8, "a", 0),
      -1,
      "and draws the character set",
    );
    assertEqual(
      csqcFontWidth(0, 8, 8, "a", 0),
      -1,
      "slot 0 is the character set",
    );
    // a program loaded again finds the face and its glyphs, not a second family
    csqcFontClear();
    assertEqual(csqcFontFind("mono"), -1, "cleared");
    assertEqual(csqcFontLoad("mono", "fonts/test", "16 32", -1), 1);
    assertEqual(made.length, 1, "the face is loaded once");
    assertEqual(csqcFontWidth(1, 16, 16, "ab", 0), 16, "ready at once");
  } finally {
    csqcFontClear();
    csqcFontSetBackend(null);
  }
  assertEqual(csqcFontFind("mono"), -1, "cleared");
});

Deno.test("csqc skins: loadcustomskin ids are held until released, and a name is shared", () => {
  comAddVirtualFile(
    "skins/shared.skin",
    new TextEncoder().encode('replace "" "skins/x.tga"\nq1upper 0xff0000\n'),
  );
  const g = load({
    CSQC_DrawHud: [],
    CSQC_Init: [
      ["loadcustomskin", "", 'replace "" "a.tga"'],
      ["loadcustomskin", "", "q1upper 3\nq1lower 5"],
      ["releasecustomskin", { prev: "f" }],
      ["loadcustomskin", "skins/shared.skin"],
      ["loadcustomskin", "skins/shared.skin"],
      ["loadcustomskin", "skins/missing.skin"],
      ["loadcustomskin", ""],
    ],
  });
  assertEqual(g("r0"), 1, "the first id");
  assertEqual(g("r1"), 2, "the second");
  assertEqual(g("r3") > 2, true, "a released id is not handed out again");
  assertEqual(g("r4"), g("r3"), "a name is one skin");
  assertEqual(g("r5"), 0, "a missing file");
  assertEqual(g("r6"), 0, "nothing to load");
  // skin 1 was released by the program's `releasecustomskin(r1)`; 2 and
  // the shared one (held twice) are left
  assertEqual(csqcSkinCount(), 2);
});

Deno.test("csqc skins: an entity wears what setcustomskin and applycustomskin give it, and loses it when freed", () => {
  comAddVirtualFile(
    "skins/worn.skin",
    new TextEncoder().encode(
      'replace "wing" "w.tga"\nreplace "" "fallback.tga"\n',
    ),
  );
  load({
    CSQC_DrawHud: [],
    CSQC_Init: [
      ["spawn"],
      [
        "setcustomskin",
        { prev: "s" },
        "",
        'replace "" "own.tga"\nq1lower 0xff8000',
      ],
      ["spawn"],
      ["setcustomskin", { prev: "s" }, "skins/worn.skin"],
      ["spawn"],
      ["setcustomskin", { prev: "s" }, "skins/nothere.skin"],
    ],
  });
  prSwitchQCVM(clQcvm);
  try {
    const table = clQcvm.edictTable;
    const eds = required(table.edicts).slice(0, table.numEdicts).filter((e) =>
      e.index > 0
    );
    assertEqual(eds.length, 3);
    const own = required(csqcSkinOf(eds[0]));
    assertEqual(own.image, "own.tga", "text given by the program");
    assertEqual(own.lower, SKIN_RGB | 0xff8000, "a colour as 0xRRGGBB");
    assertEqual(own.upper, -1, "no top colour");
    const named = required(csqcSkinOf(eds[1]));
    assertEqual(named.image, "fallback.tga", 'the "" surface is the fallback');
    assertEqual(named.surfaces.get("wing"), "w.tga", "a named surface's image");
    assertEqual(named.surfaces.has(""), false, "the fallback is not a surface");
    assertEqual(named.fallback, "fallback.tga", 'the "" line');
    assertEqual(csqcSkinOf(eds[2]), null, "a missing file leaves the model's");
    assertEqual(csqcSkinCount(), 2);
    edFree(eds[0]);
    assertEqual(csqcSkinOf(eds[0]), null, "a freed edict wears nothing");
    assertEqual(csqcSkinCount(), 1, "the skin it owned went with it");
    edFree(eds[1]);
    assertEqual(csqcSkinCount(), 1, "a named skin stays loaded");
  } finally {
    prSwitchQCVM(null);
  }
});

// sendpacket (#242, net.ts): FTE's out-of-band packet, here only to
// the connected server and on the game connection

async function withPacketConnection(
  fn: (
    send: (...parms: string[]) => number,
    at: (realtime: number) => void,
  ) => void,
) {
  const { prAppendString } = await import("../../../src/vm/progs_strings.ts");
  const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
  const saved = [cls.state, cls.signon, cls.demoplayback, cls.netcon] as const;
  const realtime = hostTiming.realtime;
  cls.state = ca_connected;
  cls.demoplayback = false;
  cls.signon = SIGNONS;
  cls.netcon = makeSocket({ address: "wss://Game.Example:4455/" });
  const message = [
    cls.message.data,
    cls.message.maxsize,
    cls.message.cursize,
  ] as const;
  cls.message.data = new Uint8Array(2048);
  cls.message.maxsize = 2048;
  cls.message.cursize = 0;
  try {
    load({ CSQC_Init: [], CSQC_DrawHud: [] });
    // a call's parms: strings, in order
    const send = (...parms: string[]) => {
      prSwitchQCVM(clQcvm);
      try {
        parms.forEach((p, k) => {
          clQcvm.prGlobalsInt[OFS_PARM0 + k * 3] = prAppendString(p);
        });
        clQcvm.prArgc = parms.length;
        clQcvm.prBuiltins[242]();
        return clQcvm.prGlobalsFloat[OFS_RETURN];
      } finally {
        prSwitchQCVM(null);
      }
    };
    fn(send, (t) => hostTiming.realtime = t);
  } finally {
    [cls.state, cls.signon, cls.demoplayback, cls.netcon] = saved;
    [cls.message.data, cls.message.maxsize, cls.message.cursize] = message;
    hostTiming.realtime = realtime;
    clShutdownCSProgs();
  }
}

Deno.test("csqc net: sendpacket writes the joined content as an ICARO_EXT_PACKET to the connected server", async () => {
  await withPacketConnection((send, at) => {
    at(1000);
    const bytes = sent(() => {
      // the scheme, the case and a closing slash don't tell servers apart
      assertEqual(send("game.example:4455", "get", "info \xe9"), 0, "sent");
    });
    assertEqual(
      bytes.join(),
      [clc_icaro_ext, 7, 0, 9, 0, ...text("getinfo \xe9").slice(0, -1)].join(),
      "the escape, its id and length, and the bytes",
    );
  });
});

Deno.test("csqc net: sendpacket refuses another address, a long packet, no signon and a demo", async () => {
  await withPacketConnection((send, at) => {
    at(1000);
    const none = sent(() => {
      assertEqual(send("10.0.0.1:4455", "x"), 1, "NETERR_NOROUTE");
      assertEqual(send("game.example:4456", "x"), 1, "another port");
      assertEqual(send("game.example:4455", "x".repeat(1024)), 3, "MTU");
      cls.signon = 0;
      assertEqual(send("game.example:4455", "x"), 2, "before signon");
      cls.signon = SIGNONS;
      cls.demoplayback = true;
      assertEqual(send("game.example:4455", "x"), 2, "in a demo");
      cls.demoplayback = false;
    });
    assertEqual(none.length, 0, "nothing was written");
    const max = sent(() => {
      assertEqual(send("game.example:4455", "x".repeat(1023)), 0, "1023 is");
    });
    assertEqual(max.length, 5 + 1023);
  });
});

Deno.test("csqc net: sendpacket is limited to 10 a second with a burst of 10", async () => {
  await withPacketConnection((send, at) => {
    at(2000);
    const sentCount = (n: number) => {
      let ok = 0;
      sent(() => {
        for (let i = 0; i < n; i++) {
          if (send("game.example:4455", "x") === 0) ok++;
        }
      });
      return ok;
    };
    assertEqual(sentCount(25), 10, "the burst");
    at(2000.5);
    assertEqual(sentCount(25), 5, "half a second of the rate");
    at(2000.5);
    sent(() => assertEqual(send("game.example:4455", "x"), 4, "CLOGGED"));
  });
});

Deno.test("csqc getentitytoken reads the world model's entity lump a token at a time, as ED_NewString does", () => {
  const saved = cl.worldmodel;
  cl.worldmodel = makeModel({ ...saved, entities: '{ "a" "b\\nc" "d\\q" }' });
  const step: Call[] = [
    ["getentitytoken"],
    ["print", { prev: "s" }],
    ["print", "|"],
  ];
  let out;
  try {
    const text = captured(() => {
      load({
        CSQC_DrawHud: [],
        CSQC_Init: [
          ["print", "^"],
          ["getentitytoken", "reset"], // any argument starts again
          ["print", { prev: "s" }],
          ["print", "|"],
          ...step,
          ...step,
          ...step,
          ...step,
          ...step,
          ...step, // past the end: the null string
        ],
      });
    });
    out = text.split("^")[1].split("|");
  } finally {
    clShutdownCSProgs();
    cl.worldmodel = saved;
  }
  assertEqual(
    out.slice(0, 7).join("/"),
    "/{/a/b\nc/d\\/}/",
    "a \\n is a newline and any other escape leaves its backslash",
  );
});

Deno.test("csqc checkextension answers from the client's list, and offers a name only while its builtins are bound", () => {
  const clientOnly = prClientQcextensions.filter((e) =>
    prQcextensions.includes(e) === false
  );
  const names = [
    "EXT_CSQC",
    "EXT_CSQC_1",
    "DP_GFX_FONTS",
    "DP_CSQC_SETPAUSE",
    "FTE_QC_CUSTOMSKINS",
    "FTE_CSQC_SERVERBROWSER",
    "FTE_CSQC_ALTCONSOLES",
  ];
  assertEqual(clientOnly.map((e) => e.name).join(" "), names.join(" "));
  // the answers, eight at a time (the program keeps the first eight returns)
  const asked = [
    ...names,
    "DP_QC_ETOS",
    "FRIK_FILE",
    "FTE_STRINGS",
    "FTE_INFOBLOBS",
    "NO_SUCH_EXTENSION",
  ];
  const want = new Map([
    ["DP_QC_ETOS", 1], // the server's list
    ["FRIK_FILE", 1], // the server's list, with every builtin bound here
    ["FTE_STRINGS", 1], // every builtin it lists is bound in the client
    ["FTE_INFOBLOBS", 0], // needs a protocol extension Icaro has no counterpart of
    ["NO_SUCH_EXTENSION", 0],
  ]);
  const everyBuiltinIsBound = () => {
    prSwitchQCVM(clQcvm);
    try {
      for (const ext of clientOnly) {
        for (const n of ext.builtins) {
          const b = clQcvm.prBuiltins[n];
          assertEqual(
            b !== undefined && b !== clQcvm.prBuiltins[0],
            true,
            ext.name + " #" + n + " is bound",
          );
        }
      }
    } finally {
      prSwitchQCVM(null);
    }
  };
  for (let at = 0; at < asked.length; at += 8) {
    const chunk = asked.slice(at, at + 8);
    const g = load({
      CSQC_DrawHud: [],
      CSQC_Init: chunk.map((n) => ["checkextension", n]),
    });
    chunk.forEach((n, i) => assertEqual(g("r" + i), want.get(n) ?? 1, n));
    // every builtin a client-list name promises is bound in the client's VM
    if (at === 0) everyBuiltinIsBound();
    clShutdownCSProgs();
  }
});
