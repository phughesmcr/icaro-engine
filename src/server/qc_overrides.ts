// Origin: Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/server/pr_cmds.c; FTEQW engine/server/sv_user.c
/**
 * The player physics a server progs brings:
 * the SSQC input_* globals, the SV_PlayerPhysics and
 * SV_RunClientCommand entry points, and runstandardplayerphysics (#347),
 * the engine's pmove for any edict.
 */

import {
  type Edict,
  prEdictToProg,
  prGlobalEdict,
  prNumForEdict,
} from "../vm/edict_mem.ts";
import { prGlobalStruct, prGlobalVector, qcvm } from "../vm/progs.ts";
import {
  DEF_SAVEGLOBAL,
  ev_float,
  ev_vector,
  OFS_PARM0,
} from "../vm/opcodes.ts";
import { edFindGlobal, prExtfields } from "../vm/edict.ts";
import { prExtfuncs } from "../vm/progs_init.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import {
  BUTTON_JUMP,
  PM_MOVETYPE_FLY,
  PM_MOVETYPE_WALK,
  PMF_JUMP_HELD,
  PMF_LADDER,
  pmGetOnLadder,
} from "../sim/pmove/pmove_state.ts";
import { playerMove, pmMoveRunning } from "../sim/pmove/pmove.ts";
import {
  MOVETYPE_BOUNCE,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_TOSS,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import { svCheckVelocity } from "../sim/check_velocity.ts";
import { sv_gameplayfix_spawnbeforethinks } from "../sim/server_cvars.ts";
import { svLinkEdict } from "../sim/world.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import type { Client } from "./state.ts";
import { sv, svClientPlays, svs } from "./state.ts";
import {
  svBuildPhysents,
  svMovevars,
  svPlayerGravity,
  svPmove,
  svPmoveBox,
  svPmoveDetectDrag,
  svPmoveSnapshot,
  svPmoveSnapshotLock,
  svPmoveWriteBack,
} from "./pmove_driver.ts";
import { svFillMovevars } from "./movevars.ts";
import { svPmoveTouch, svRunThink } from "./physics.ts";

/** The longest #347 move, as a move's (client_move.ts SV_MOVE_MAX_MSEC) */
const MAX_MSEC = 1000;

/**
 * The server progs' input_* globals, as offsets, -1 where it has none or
 * one of another type (svOverridesNewLevel). The client's are csqc/input.ts's.
 * @see Quakespasm-Spiked Quake/progs.h QCEXTGLOBALS_GAME
 */
export const svInputGlobals = {
  timelength: -1,
  angles: -1,
  movevalues: -1,
  buttons: -1,
  impulse: -1,
  sequence: -1,
  servertime: -1,
};

/**
 * The step's command, as svWriteInputs put it in the globals: what #347
 * runs for a global the progs lacks, and, while input_timelength still holds
 * `timelength`, the step's exact length
 */
export const svInput = {
  msec: 0,
  /** input_timelength as written, in float32 */
  timelength: 0,
  buttons: 0,
  impulse: 0,
  sequence: 0,
  angles: new Float32Array(3),
  movevalues: new Float32Array(3),
};

/** The player whose SV_RunClientCommand runs, and whether #347 linked it */
let _stepEnt: Edict | null = null;
let _stepLinked = false;
/** The step player's teleport_time before and after its PlayerPreThink */
let _stepLock = 0;
let _stepPreThinkLock = 0;

function globalOfs(name: string, type: number): number {
  const d = edFindGlobal(name);
  return d !== null && (d.type & ~DEF_SAVEGLOBAL) === type ? d.ofs : -1;
}

/** Finds the new progs' input_* globals; the server's VM is active */
export function svOverridesNewLevel(): void {
  const g = svInputGlobals;
  g.timelength = globalOfs("input_timelength", ev_float);
  g.angles = globalOfs("input_angles", ev_vector);
  g.movevalues = globalOfs("input_movevalues", ev_vector);
  g.buttons = globalOfs("input_buttons", ev_float);
  g.impulse = globalOfs("input_impulse", ev_float);
  g.sequence = globalOfs("input_sequence", ev_float);
  g.servertime = globalOfs("input_servertime", ev_float);
  _stepEnt = null;
  _stepLinked = false;
}

/** The step's length and the command's buttons, impulse and sequence */
export function svInputStep(
  msec: number,
  buttons: number,
  impulse: number,
  sequence: number,
): void {
  svInput.msec = msec;
  svInput.buttons = buttons;
  svInput.impulse = impulse;
  svInput.sequence = sequence;
}

/**
 * Puts svInput's step, with the player's view angles and client.cmd's
 * movement, in the input_* globals the progs has. Lengths are seconds,
 * angles degrees, movement units per second; input_impulse is 0 on all
 * but a move's first step; input_servertime is sv.time.
 * Deviations from Quakespasm-Spiked, which runs a whole received move:
 * input_timelength is the step's length, input_servertime sv.time rather
 * than the move's own time, and the step, with PlayerPreThink and the
 * function, runs once per step of a move, with frametime the step's.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadClientMove
 * @see FTEQW engine/server/pr_cmds.c SV_SetSSQCInputs
 */
export function svWriteInputs(client: Client): void {
  const ent = client.edict!;
  const input = svInput;
  input.angles.set(ent.v.v_angle);
  const cmd = client.cmd;
  input.movevalues[0] = cmd.forwardmove;
  input.movevalues[1] = cmd.sidemove;
  input.movevalues[2] = cmd.upmove;
  input.timelength = Math.fround(input.msec * 0.001);

  const g = svInputGlobals;
  const f = qcvm.prGlobalsFloat;
  if (g.timelength >= 0) f[g.timelength] = input.timelength;
  if (g.angles >= 0) prGlobalVector(g.angles).set(input.angles);
  if (g.movevalues >= 0) prGlobalVector(g.movevalues).set(input.movevalues);
  if (g.buttons >= 0) f[g.buttons] = input.buttons;
  if (g.impulse >= 0) f[g.impulse] = input.impulse;
  if (g.sequence >= 0) f[g.sequence] = input.sequence;
  if (g.servertime >= 0) f[g.servertime] = sv.time;
}

/**
 * SV_PlayerPhysics, in place of the whole of SV_ClientThink, with the
 * input_* globals set. The player's movetype physics follows as before.
 * @see FTEQW engine/server/sv_user.c SV_ClientThink
 */
export function svRunPlayerPhysics(client: Client): void {
  svWriteInputs(client);
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(client.edict!);
  prExecuteProgram(prExtfuncs.SV_PlayerPhysics);
}

/**
 * One step of a progs with SV_RunClientCommand, after the command and
 * SV_ClientThink's preamble (no acceleration): the input_* globals,
 * svCheckVelocity, PlayerPreThink, the player's think, then the function.
 * What PlayerPreThink left stays, as in Quakespasm-Spiked: a mod that moves
 * the player itself keeps its CheckWaterJump's flag and timer. #347 on this
 * player undoes a teleport_time PreThink wrote, as a pmove step does. If no #347 linked the
 * player, it is linked with triggers here. Velocity is not put back and the
 * movetype's physics doesn't run. Returns whether PlayerPostThink may follow.
 *
 * Deviations: Quakespasm-Spiked runs no svCheckVelocity (FTEQW does), and
 * leaves the link to #347, so a mod's frozen player would leave
 * trigger_hurt; QSS puts back all of PreThink's velocity only when it runs
 * pmove itself.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadClientMove
 * @see FTEQW engine/server/pr_cmds.c SV_RunFullQCMovement
 */
export function svRunClientCommandStep(client: Client, ent: Edict): boolean {
  if (!svClientPlays(client)) return false;
  if (
    client.knowntoqc === false && sv_gameplayfix_spawnbeforethinks.value !== 0
  ) {
    return false;
  }
  svWriteInputs(client);
  svCheckVelocity(ent);

  svPmoveSnapshot(ent);
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
  prExecuteProgram(globals.PlayerPreThink);
  svPmoveDetectDrag(ent, hostTiming.hostFrametime);
  const lock = svPmoveSnapshotLock();
  const preThinkLock = ent.v.teleport_time;
  if (!svRunThink(ent) || !svClientPlays(client)) return false;

  const outerEnt = _stepEnt;
  const outerLinked = _stepLinked;
  const outerLock = _stepLock;
  const outerPreThinkLock = _stepPreThinkLock;
  _stepEnt = ent;
  _stepLinked = false;
  _stepLock = lock;
  _stepPreThinkLock = preThinkLock;
  try {
    globals.self = prEdictToProg(ent);
    prExecuteProgram(prExtfuncs.SV_RunClientCommand);
    if (ent.free || !svClientPlays(client)) return false;
    if (!_stepLinked) {
      svLinkEdict(sv.world, ent, true);
      if (ent.free || !svClientPlays(client)) return false;
    }
    return true;
  } finally {
    _stepEnt = outerEnt;
    _stepLinked = outerLinked;
    _stepLock = outerLock;
    _stepPreThinkLock = outerPreThinkLock;
  }
}

/** ent's client, if it is an active client's player */
function clientOf(ent: Edict): Client | null {
  const num = prNumForEdict(ent);
  if (num < 1 || num > svs.maxclients) return null;
  const client = svs.clients[num - 1];
  return svClientPlays(client) && client.edict === ent ? client : null;
}

/**
 * void(entity e) runstandardplayerphysics = #347: one pmove of e by the
 * input_* globals (svInput's step for any the progs lacks), against the
 * physents around it, written back, then linked and touched if e is solid.
 * WALK walks (as dead for a player with no health), TOSS and BOUNCE move as
 * dead, FLY flies as Quakespasm-Spiked's PM_FLY, NOCLIP as QW's spectator. Deviation: any other movetype,
 * and a time of 0 or less, returns at once; Quakespasm-Spiked runs PM_NONE,
 * which writes back the ground and water and links the edict.
 *
 * A client's player keeps its pmove state as a pmove step does: the water
 * jump is the client's, teleport_time only the back-move lock. Any other
 * edict (a bot) has Quakespasm-Spiked's mapping, its water jump in
 * teleport_time and no lock. Jump held is .pmove_flags (and the ladder),
 * or the client's without the field.
 *
 * Deviations from Quakespasm-Spiked: .gravity scales
 * gravity as on a pmove step; a move's solid touches run once each; and
 * PM_FLY's friction is pm_flyfriction's default, 4 (pmove.ts PM_FLYFRICTION).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_both_pmove
 */
export function pfRunstandardplayerphysics(): void {
  svRunStandardPlayerPhysics(prGlobalEdict(OFS_PARM0));
}

/**
 * #347's move of ent. Nothing, called from QuakeC that a move runs (a
 * portal's camera_transform): pmove's state is bound to the move under way.
 */
export function svRunStandardPlayerPhysics(ent: Edict): void {
  if (pmMoveRunning()) return;
  const v = ent.v;
  const client = clientOf(ent);
  // a player with no health is dead, as on a pmove step; QSS reads no
  // health, and a bot's may be unset
  let dead = client !== null && v.health <= 0;
  let spectator = false;
  let fly = false;
  switch (v.movetype) {
    case MOVETYPE_WALK:
      break;
    case MOVETYPE_FLY:
      fly = true;
      break;
    case MOVETYPE_TOSS:
    case MOVETYPE_BOUNCE:
      dead = true;
      break;
    case MOVETYPE_NOCLIP:
      spectator = true;
      break;
    default:
      return;
  }

  // the command, from the globals or the step's
  const g = svInputGlobals;
  const input = svInput;
  const f = qcvm.prGlobalsFloat;
  let msec = input.msec;
  if (g.timelength >= 0 && f[g.timelength] !== input.timelength) {
    msec = f[g.timelength] * 1000;
  }
  if (!(msec > 0)) return; // NaN too
  if (msec > MAX_MSEC) msec = MAX_MSEC;

  const s = svPmove;
  const cmd = s.cmd;
  cmd.msec = msec;
  cmd.angles.set(g.angles >= 0 ? prGlobalVector(g.angles) : input.angles);
  const move = g.movevalues >= 0 ?
    prGlobalVector(g.movevalues) :
    input.movevalues;
  cmd.forwardmove = move[0];
  cmd.sidemove = move[1];
  cmd.upmove = move[2];
  cmd.buttons = g.buttons >= 0 ? f[g.buttons] | 0 : input.buttons;
  s.angles.set(cmd.angles);
  s.origin.set(v.origin);
  s.velocity.set(v.velocity);

  const flagsField = prExtfields.pmove_flags;
  const pmoveFlags = flagsField >= 0 ?
    ent._fieldAccessor.getFloat(flagsField) | 0 :
    0;
  // a lock this step's PlayerPreThink wrote (id1's CheckWaterJump) is the
  // pmove water jump's, not a teleporter's: the lock from before it holds
  const preThinkLock = ent === _stepEnt &&
    v.teleport_time === _stepPreThinkLock;
  const lock = (preThinkLock ? _stepLock : v.teleport_time) - sv.time;
  if (client !== null) {
    s.waterjumptime = client.pmove.waterJumpTime;
    s.teleporttime = lock > 0 ? lock : 0;
    s.oldbuttons = flagsField >= 0 ?
      ((pmoveFlags & PMF_JUMP_HELD) !== 0 ? BUTTON_JUMP : 0) :
      client.pmove.jumpHeld;
  } else {
    s.waterjumptime = lock > 0 ? lock : 0;
    s.teleporttime = 0;
    s.oldbuttons = (pmoveFlags & PMF_JUMP_HELD) !== 0 ? BUTTON_JUMP : 0;
  }
  s.dead = dead;
  s.spectator = spectator;
  svPmoveBox(s, ent);
  // fly is Quakespasm-Spiked's PM_FLY, on pmove's own arm as CSQC's #347
  s.nqphysics = false;
  s.movetype = fly ? PM_MOVETYPE_FLY : PM_MOVETYPE_WALK;

  svFillMovevars(svMovevars);
  svMovevars.entgravity = svPlayerGravity(ent);
  svBuildPhysents(s, ent, msec * 0.001, svMovevars.maxvelocity);
  playerMove(s, svMovevars); // svPmoveFill sets the step's walk again
  svPmoveWriteBack(client, ent);
  if (preThinkLock) v.teleport_time = _stepLock;
  if (flagsField >= 0) {
    let flags = pmoveFlags & ~(PMF_JUMP_HELD | PMF_LADDER);
    if ((s.oldbuttons & BUTTON_JUMP) !== 0) flags |= PMF_JUMP_HELD;
    if (pmGetOnLadder(s)) flags |= PMF_LADDER;
    ent._fieldAccessor.setFloat(flagsField, flags);
  }

  // QSS: a solid edict is linked with triggers and touches; others aren't
  if (v.solid === 0) return;
  if (ent === _stepEnt) _stepLinked = true;
  svPmoveTouch(ent, client, true);
}
