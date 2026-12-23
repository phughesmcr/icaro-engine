/**
 * CSQC's input and player physics: the `input_*` globals of the move a
 * program may change (`CSQC_Input_Frame`) and read back (`getinputstate`),
 * `runstandardplayerphysics` on the client's own prediction, the cursor
 * (`setcursormode`, `getcursormode`) and the look's scale
 * (`setsensitivityscaler`).
 *
 * Every builtin runs with the client's VM active (`prSwitchQCVM`). The
 * hooks that call into the program (the frame, the mouse) are in program.ts.
 * Deviations from Quakespasm-Spiked, each noted where it is: the program's
 * angles reach the wire, a HUD-only program's getinputstate fills no
 * globals, and the physics run on the standard player hull. (The cursor's
 * `effective` mode is its request: only FTEQW differs.)
 *
 * Origin: Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/cl_input.c
 *
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { CONTENTS_EMPTY } from "../../sim/model/bspfile.ts";
import {
  DEF_SAVEGLOBAL,
  ev_ext_integer,
  ev_float,
  ev_vector,
  OFS_PARM0,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { edFindGlobal } from "../../vm/edict.ts";
import {
  type Builtin,
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import { type Edict, prProgToEdict } from "../../vm/edict_mem.ts";
import {
  FL_ONGROUND,
  MOVETYPE_BOUNCE,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_TOSS,
  MOVETYPE_WALK,
} from "../../sim/edict_constants.ts";
import { cl } from "../session.ts";
import {
  clGetFrame,
  clGetIncomingSequence,
  clGetOutgoingSequence,
  clientMove,
  clRunPlayerPhysics,
  PlayerState,
} from "../predict/prediction.ts";
import { clientMovevars } from "../predict/movevars.ts";
import {
  BUTTON_JUMP,
  type PlayerMove,
  PM_MOVETYPE_FLY,
  PM_MOVETYPE_NOCLIP,
  PM_MOVETYPE_WALK,
  PMF_JUMP_HELD,
  PMF_LADDER,
  pmGetOnGround,
  pmGetOnLadder,
  type PmUsercmd,
} from "../../sim/pmove/pmove_state.ts";
import { pmAddWorldPhysents } from "../../sim/pmove/physents.ts";
import { csqcWorld } from "./entities.ts";

/** The slots a frame is kept in (prediction.ts UPDATE_BACKUP) */
const FRAMES = 64;

/**
 * What a program may change in a move: Quakespasm-Spiked's usercmd as the
 * `input_*` globals hold it
 * @see Quakespasm-Spiked Quake/client.h usercmd_t
 */
export interface InputCmd {
  /** the move's sequence number, as the server numbers it */
  sequence: number;
  /** cl.time when it was made */
  servertime: number;
  /** its length in seconds */
  timelength: number;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  angles: Float32Array;
  buttons: number;
  impulse: number;
}

export function newInputCmd(): InputCmd {
  return {
    sequence: 0,
    servertime: 0,
    timelength: 0,
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    angles: new Float32Array(3),
    buttons: 0,
    impulse: 0,
  };
}

/** What the program asked of the cursor and the look; reset with the program */
export const csqcInput = {
  /** `setcursormode`: the program holds the cursor */
  cursor: false,
  /** `setsensitivityscaler`: `cl.csqc_sensitivity` */
  sensitivity: 1,
};

/** The offsets of the program's `input_*` globals, -1 where it has none */
const g = {
  sequence: -1,
  servertime: -1,
  timelength: -1,
  movevalues: -1,
  angles: -1,
  viewAngles: -1,
  buttons: -1,
  impulse: -1,
  weapon: -1,
  weaponIsInt: false,
  clientcommandframe: -1,
  servercommandframe: -1,
};

/** The program is the server's (`csqc.full`): getinputstate may fill `input_*` */
let _full = false;

/** The offset of the active VM's global name when it is one of types, or -1 */
function globalOfs(name: string, ...types: number[]): number {
  const d = edFindGlobal(name);
  return d !== null && types.includes(d.type & ~DEF_SAVEGLOBAL) ? d.ofs : -1;
}

/**
 * Finds the program's globals; the client's VM is active. full: the program
 * is the server's (`csqc.full`)
 */
export function csqcInputInit(full: boolean): void {
  _full = full;
  g.sequence = globalOfs("input_sequence", ev_float);
  g.servertime = globalOfs("input_servertime", ev_float);
  g.timelength = globalOfs("input_timelength", ev_float);
  g.movevalues = globalOfs("input_movevalues", ev_vector);
  g.angles = globalOfs("input_angles", ev_vector);
  g.viewAngles = globalOfs("view_angles", ev_vector);
  g.buttons = globalOfs("input_buttons", ev_float);
  g.impulse = globalOfs("input_impulse", ev_float);
  // an int in Quakespasm-Spiked, a float in the others
  g.weapon = globalOfs("input_weapon", ev_float, ev_ext_integer);
  g.weaponIsInt = g.weapon >= 0 &&
    (edFindGlobal("input_weapon")!.type & ~DEF_SAVEGLOBAL) === ev_ext_integer;
  g.clientcommandframe = globalOfs("clientcommandframe", ev_float);
  g.servercommandframe = globalOfs("servercommandframe", ev_float);
  csqcInput.cursor = false;
  csqcInput.sensitivity = 1;
}

/** Forgets the program's cursor and look scale: it has gone, or the map has */
export function csqcInputClear(): void {
  csqcInput.cursor = false;
  csqcInput.sensitivity = 1;
}

/**
 * Sets view_angles, the view's angles (pitch positive down) the program reads
 * and a prediction routine passes back as `input_angles`. The client's VM is
 * active.
 * @see FTEQW engine/client/pr_csqc.c CSQC_ChangeLocalPlayer
 */
export function csqcSetViewAngles(angles: Float32Array): void {
  if (g.viewAngles >= 0) vectorCopy(angles, prGlobalVector(g.viewAngles));
}

/**
 * Sets clientcommandframe and servercommandframe: the next move's sequence
 * and the newest the server has acknowledged. The client's VM is active.
 * @see FTEQW engine/client/pr_csqc.c CSQC_Input_Frame
 */
export function csqcSetCommandFrames(): void {
  const f = qcvm.prGlobalsFloat;
  if (g.clientcommandframe >= 0) {
    f[g.clientcommandframe] = clGetOutgoingSequence();
  }
  if (g.servercommandframe >= 0) {
    f[g.servercommandframe] = clGetIncomingSequence();
  }
}

/**
 * The move into the `input_*` globals
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_GetSetInputs
 */
export function csqcInputToGlobals(c: InputCmd): void {
  const f = qcvm.prGlobalsFloat;
  if (g.sequence >= 0) f[g.sequence] = c.sequence;
  if (g.servertime >= 0) f[g.servertime] = c.servertime;
  if (g.timelength >= 0) f[g.timelength] = c.timelength;
  if (g.movevalues >= 0) {
    const v = prGlobalVector(g.movevalues);
    v[0] = c.forwardmove;
    v[1] = c.sidemove;
    v[2] = c.upmove;
  }
  if (g.angles >= 0) vectorCopy(c.angles, prGlobalVector(g.angles));
  if (g.buttons >= 0) f[g.buttons] = c.buttons;
  if (g.impulse >= 0) f[g.impulse] = c.impulse;
  // there is no weapon in Icaro's move
  if (g.weapon >= 0) {
    if (g.weaponIsInt) prSetGlobalInt(g.weapon, 0);
    else f[g.weapon] = 0;
  }
}

/**
 * The `input_*` globals back into the move, the program's changes included.
 * Only what the wire carries is read: the sequence, the server time and the
 * length are the engine's.
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_GetSetInputs
 */
export function csqcInputFromGlobals(c: InputCmd): void {
  const f = qcvm.prGlobalsFloat;
  if (g.movevalues >= 0) {
    const v = prGlobalVector(g.movevalues);
    c.forwardmove = v[0];
    c.sidemove = v[1];
    c.upmove = v[2];
  }
  if (g.angles >= 0) vectorCopy(prGlobalVector(g.angles), c.angles);
  if (g.buttons >= 0) c.buttons = f[g.buttons] | 0;
  if (g.impulse >= 0) c.impulse = f[g.impulse] | 0;
}

// the builtins

/** The edict a parameter holds; the program's own table is the active one */
function edictParm(ofs: number) {
  return prProgToEdict(prGlobalInt(ofs));
}

const _pending = newInputCmd();

/**
 * getinputstate #345: (sequence) copies the move of that sequence into the
 * `input_*` globals, 1 if there is one: a move the engine still holds (the
 * last 64) or the one in the making.
 *
 * Icaro takes the move once a tick, so the one in the making is built as
 * FTEQW does: the newest move's keys, the view's angles and the time since
 * it was sent.
 *
 * Deviation: a HUD-only program (not the server's) still gets 1 but no
 * `input_*` globals, so it can't read the player's aim. Quakespasm-Spiked
 * fills them for any program; FTEQW's CSQC_FindGlobals unlinks them for a
 * program without game access (all but `input_timelength`, which Icaro
 * leaves unwritten too).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_getinputstate
 * @see FTEQW engine/client/pr_csqc.c PF_cs_getinputstate
 */
function pfGetinputstate(): void {
  const seq = prGlobalFloat(OFS_PARM0) | 0;
  const out = clGetOutgoingSequence();
  let valid = false;
  const c = _pending;

  if (seq === out) {
    // the move that has not been made
    const last = clGetFrame(out - 1);
    if (out > 0 && last.sequence === out - 1) {
      c.sequence = seq;
      c.servertime = cl.time;
      c.timelength = Math.max(0, hostTiming.realtime - last.senttime);
      c.forwardmove = last.cmd.forwardmove;
      c.sidemove = last.cmd.sidemove;
      c.upmove = last.cmd.upmove;
      vectorCopy(cl.viewangles, c.angles);
      c.buttons = last.cmd.buttons;
      c.impulse = 0;
      valid = true;
    }
  } else if (seq < out && out - seq <= FRAMES) {
    const frame = clGetFrame(seq);
    if (frame.sequence === seq) {
      c.sequence = seq;
      c.servertime = frame.servertime;
      c.timelength = frame.cmd.msec / 1000;
      c.forwardmove = frame.cmd.forwardmove;
      c.sidemove = frame.cmd.sidemove;
      c.upmove = frame.cmd.upmove;
      vectorCopy(frame.sentAngles, c.angles);
      c.buttons = frame.cmd.buttons;
      c.impulse = frame.impulse;
      valid = true;
    }
  }

  if (valid && _full === true) csqcInputToGlobals(c);
  prSetGlobalFloat(OFS_RETURN, valid ? 1 : 0);
}

const _from = new PlayerState();
const _to = new PlayerState();
const _cmd: PmUsercmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};

// #347's entity and step, for addProgramPhysents
let _self: Edict | null = null;
let _frametime = 0;
const _absmin = new Float32Array(3);
const _absmax = new Float32Array(3);

/**
 * Adds the program's solid entities near #347's to its step, numbered
 * negative (the server's are positive, prediction.ts clSetSolidEntities).
 * @see Quakespasm-Spiked Quake/world.c World_AddEntsToPmove
 */
function addProgramPhysents(state: PlayerMove): void {
  const e = _self!;
  const o = e.v.origin;
  for (let i = 0; i < 3; i++) {
    _absmin[i] = o[i] + e.v.mins[i];
    _absmax[i] = o[i] + e.v.maxs[i];
  }
  pmAddWorldPhysents(
    state,
    csqcWorld,
    e,
    _absmin,
    _absmax,
    _frametime,
    clientMovevars.maxvelocity,
    0, // the program has no players' edicts
    -1,
  );
}

/**
 * runstandardplayerphysics #347: (entity) runs one move of the client's
 * player physics, the `input_*` move, on the entity's origin and velocity,
 * and puts the result back as Quakespasm-Spiked does: the ground flag and
 * `groundentity`, the water jump in `teleport_time` (0 without one), and the
 * jump held and the ladder in `.pmove_flags`. The program's own solid
 * entities are in the way, as are the server's (physents.ts
 * pmAddWorldPhysents); one it stands on is its `groundentity`, a server's is
 * world.
 *
 * It is the server's #347 (pmove's own for `WALK`, Quakespasm-Spiked's
 * `PM_FLY` for `FLY` and its spectator move for `NOCLIP`) in the entity's own
 * box (`mins` and `maxs`, the BSP hull that fits it), so a program's
 * prediction matches the server's. Deviations from
 * Quakespasm-Spiked's `PF_both_pmove`: the program's entities go in after the
 * server's, not before, so a full list drops the program's first; the box
 * searched is around the entity's origin, not its last link; and nothing is
 * touched, nor is the entity linked again (the program moves it with
 * `setorigin`).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_pmove
 */
function pfRunstandardplayerphysics(): void {
  const ed = edictParm(OFS_PARM0);
  const v = ed.v;

  // QSS's mapping of the movetype; nothing else moves
  let movetype: number;
  let dead = false;
  switch (v.movetype) {
    case MOVETYPE_WALK:
      movetype = PM_MOVETYPE_WALK;
      break;
    case MOVETYPE_TOSS:
    case MOVETYPE_BOUNCE:
      movetype = PM_MOVETYPE_WALK;
      dead = true;
      break;
    case MOVETYPE_FLY:
      movetype = PM_MOVETYPE_FLY;
      break;
    case MOVETYPE_NOCLIP:
      movetype = PM_MOVETYPE_NOCLIP;
      break;
    default:
      return;
  }

  const flagsField = qcvm.extfields.pmove_flags;
  const pmoveFlags = flagsField >= 0 ? ed._floatView[flagsField] | 0 : 0;
  const flags = v.flags | 0;

  const from = _from;
  vectorCopy(v.origin, from.origin);
  vectorCopy(v.velocity, from.velocity);
  from.onground = (flags & FL_ONGROUND) !== 0;
  // a held jump is not repeated until it is let go
  from.oldbuttons = (pmoveFlags & PMF_JUMP_HELD) !== 0 ? BUTTON_JUMP : 0;
  from.waterjumptime = Math.max(0, v.teleport_time - prGlobalStruct().time);
  from.weaponframe = 0;
  from.waterlevel = -1; // recomputed from the origin
  from.watertype = CONTENTS_EMPTY;
  // the step finds the ladder itself; the server's #347 doesn't read it in
  from.onladder = false;
  from.entangles.fill(0);
  from.nqvalid = false;
  from.movedir.fill(0);
  from.teleporttime = 0;
  from.punchangle.fill(0);
  from.movertime = 0;

  const c = _cmd;
  const f = qcvm.prGlobalsFloat;
  c.msec = g.timelength >= 0 ? f[g.timelength] * 1000 : 0;
  if (g.angles >= 0) vectorCopy(prGlobalVector(g.angles), c.angles);
  else c.angles.fill(0);
  if (g.movevalues >= 0) {
    const m = prGlobalVector(g.movevalues);
    c.forwardmove = m[0];
    c.sidemove = m[1];
    c.upmove = m[2];
  } else {
    c.forwardmove = c.sidemove = c.upmove = 0;
  }
  c.buttons = g.buttons >= 0 ? f[g.buttons] | 0 : 0;

  // nothing to run, or no length to run it for
  if (!(c.msec > 0)) return;

  _self = ed;
  _frametime = c.msec * 0.001;
  try {
    clRunPlayerPhysics(
      from,
      _to,
      c,
      movetype,
      dead,
      addProgramPhysents,
      v.mins,
      v.maxs,
    );
  } finally {
    _self = null;
  }

  vectorCopy(_to.origin, v.origin);
  vectorCopy(_to.velocity, v.velocity);
  v.flags = _to.onground ? flags | FL_ONGROUND : flags & ~FL_ONGROUND;
  // a program's entity by its number; the server's have no CSQC edict, so
  // they are world, as QSS's (info < 0 there). Left as it was in the air
  const ground = pmGetOnGround(clientMove);
  if (ground !== -1) {
    const info = clientMove.physents[ground].info;
    v.groundentity = info < 0 ? -info : 0;
  }
  v.teleport_time = _to.waterjumptime > 0 ?
    prGlobalStruct().time + _to.waterjumptime :
    0;
  if (_to.waterlevel >= 0) v.waterlevel = _to.waterlevel;
  v.watertype = _to.watertype;
  if (flagsField >= 0) {
    let pmFlags = pmoveFlags & ~(PMF_JUMP_HELD | PMF_LADDER);
    if ((_to.oldbuttons & BUTTON_JUMP) !== 0) pmFlags |= PMF_JUMP_HELD;
    // the step's ladder, as the server's #347 reads it (NOCLIP's arm clears it)
    if (pmGetOnLadder(clientMove)) pmFlags |= PMF_LADDER;
    ed._floatView[flagsField] = pmFlags;
  }
}

/**
 * setcursormode #343: (use, [image, [hotspot, [scale]]]) has the program hold
 * the cursor, shown and unlocked from the game, until it asks otherwise or
 * unloads. The cursor's image is not drawn (the browser's own is).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setcursormode
 */
function pfSetcursormode(): void {
  csqcInput.cursor = prGlobalFloat(OFS_PARM0) !== 0;
}

/**
 * getcursormode: (effective) whether the program holds the cursor.
 * `effective` is not told apart, as in Quakespasm-Spiked, which ignores the
 * argument. Deviation from FTEQW, which answers whether the mouse is free
 * then; the request does here, which the browser grants on the next move.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getcursormode
 */
function pfGetcursormode(): void {
  prSetGlobalFloat(OFS_RETURN, csqcInput.cursor ? 1 : 0);
}

/**
 * setmousetarget #603: 1 is the delta mouse the game looks with, 2 the
 * absolute mouse of a held cursor, which `setcursormode` asks for as well.
 * Another value is refused with a warning (FTEQW stops the program).
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_setmousetarget
 */
function pfSetmousetarget(): void {
  const target = prGlobalFloat(OFS_PARM0);
  if (target === 1 || target === 2) {
    csqcInput.cursor = target === 2;
  } else {
    conPrintf("setmousetarget: not a valid destination\n");
  }
}

/**
 * getmousetarget #604: 2 while the program holds the cursor, else 1.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_getmousetarget
 */
function pfGetmousetarget(): void {
  prSetGlobalFloat(OFS_RETURN, csqcInput.cursor ? 2 : 1);
}

/**
 * setsensitivityscaler #346: (scale) the look's scale until the program
 * changes it or the map ends. The mouse, the sticks and a touch's drag are
 * scaled; the keys are not.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setsensitivity
 */
function pfSetsensitivityscaler(): void {
  const scale = prGlobalFloat(OFS_PARM0);
  // a negative scale would turn the view the other way; QSS trusts the
  // program, and so does this for a finite one
  csqcInput.sensitivity = Number.isFinite(scale) ? scale : 1;
}

// the platform's view of the above

/** @see csqcRows in program.ts: number 0 binds by name */
export const csqcInputRows: [string, Builtin, number][] = [
  ["setcursormode", pfSetcursormode, 343],
  ["getcursormode", pfGetcursormode, 0],
  ["setmousetarget", pfSetmousetarget, 603],
  ["getmousetarget", pfGetmousetarget, 604],
  ["getinputstate", pfGetinputstate, 345],
  ["setsensitivityscaler", pfSetsensitivityscaler, 346],
  ["setsensitivityscale", pfSetsensitivityscaler, 0],
  ["runstandardplayerphysics", pfRunstandardplayerphysics, 347],
];
