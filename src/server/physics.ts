// Origin: WinQuake/sv_phys.c; QW/server/sv_phys.c; QuakeSpasm Quake/sv_phys.c; Ironwail Quake/sv_phys.c; Quakespasm-Spiked Quake/sv_phys.c; FTEQW engine/server/sv_phys.c
// server physics

import { sysError } from "../platform/sys.ts";
import { CONTENTS_EMPTY, CONTENTS_WATER } from "../sim/model/bspfile.ts";
import { conDPrintf } from "../console/print.ts";
import { sv_gravity } from "../sim/phys_cvars.ts";
import { svCheckVelocity } from "../sim/check_velocity.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
} from "../sim/mathlib.ts";
import { SOLID_BSP } from "../sim/limits.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
  prNextEdict,
  prProgToEdict,
} from "../vm/edict_mem.ts";
import { prGlobalStruct, qcvm } from "../vm/progs.ts";

import { prExtfields } from "../vm/edict.ts";
import { prExtfuncs } from "../vm/progs_init.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prThreadsRun } from "../vm/thread.ts";
import { type Client, sv, svClientPlays, svs } from "./state.ts";
import { BUTTON_JUMP } from "../sim/pmove/pmove_state.ts";
import { playerMove } from "../sim/pmove/pmove.ts";
import {
  svBuildPhysents,
  svMovevars,
  svPmove,
  svPmoveDetectDrag,
  svPmoveEligible,
  svPmoveFill,
  svPmovePopTouches,
  svPmovePushTouches,
  svPmoveSnapshot,
  svPmoveTouchCount,
  svPmoveTouched,
  svPmoveUndoJumps,
  svPmoveWriteBack,
} from "./pmove_driver.ts";
import {
  FL_FLY,
  FL_ONGROUND,
  FL_SWIM,
  FL_WATERJUMP,
  MOVETYPE_ANGLECLIP,
  MOVETYPE_ANGLENOCLIP,
  MOVETYPE_BOUNCE,
  MOVETYPE_BOUNCEMISSILE,
  MOVETYPE_FLY,
  MOVETYPE_FLYMISSILE,
  MOVETYPE_FOLLOW,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_PUSH,
  MOVETYPE_STEP,
  MOVETYPE_TOSS,
  MOVETYPE_WALK,
  svMoveType,
} from "../sim/edict_constants.ts";
import { inLadder, svEntityContents } from "../sim/world_contents.ts";
import {
  svLinkEdict,
  svMoveInto,
  svPointContents,
  svTestEntityPosition,
} from "../sim/world.ts";
import { MOVE_NORMAL, Trace } from "../sim/trace.ts";
import { svStartSound } from "./messages.ts";
import { svClearPushScratch, svPhysicsPusher } from "./push.ts";
import {
  svClearWorldScratch,
  svImpact,
  svImpactNested,
  svMoverTrace,
  svPushEntity,
} from "./phys_world.ts";
import { svFillMovevars } from "./movevars.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import {
  nqClipVelocity,
  nqFlyMove,
  type NqMover,
  nqWalkMove,
} from "../sim/nq_phys.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import {
  sv_freezenonclients,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_spawnbeforethinks,
  sv_nostep,
  sv_sound_land,
  sv_sound_watersplash,
} from "../sim/server_cvars.ts";

// pushmove objects do not obey gravity, and do not interact with each other or
// trigger fields, but block normal movement and push normal objects when they move.
//
// onground is set for toss objects when they come to a complete rest. it is set
// for steping or walking objects
//
// doors, plats, etc are SOLID_BSP, and MOVETYPE_PUSH
// bonus items are SOLID_TRIGGER touch, and MOVETYPE_TOSS
// corpses are SOLID_NOT and MOVETYPE_TOSS
// crates are SOLID_BBOX and MOVETYPE_TOSS
// walking monsters are SOLID_SLIDEBOX and MOVETYPE_STEP
// flying/floating monsters are SOLID_SLIDEBOX and MOVETYPE_FLY
//
// solid_edge items only clip against bsp models.

// Reused by every svCheckStuck
const _checkstuckOrg = new Float32Array(3);

// Reused by svCheckWater, which runs for every player's move
const _checkwaterPoint = new Float32Array(3);
const _ladderAhead = new Float32Array(3);
const _ladderTrace = new Trace();

/**
 * Drops this module's scratch edicts for a new map. Not in C, whose scratch is
 * on the stack: it would keep the last map's edicts, and with them its whole
 * field block. Each use writes the trace before reading it.
 */
export function svClearPhysicsScratch(): void {
  _ladderTrace.ent = null;
  svClearWorldScratch();
  svClearPushScratch();
}

// Reused by svPhysicsToss, which runs for every tossed entity each frame
const _tossMove = new Float32Array(3);
const _followAngles = new Float32Array(3);
const _followForward = new Float32Array(3);
const _followRight = new Float32Array(3);
const _followUp = new Float32Array(3);
const _followLocal = new Float32Array(3);

/**
 * Runs thinking code if time. There is some play in the exact time the think
 * function will be called, because it is called before any movement is done
 * in a frame. Not used for pushmove objects, because they must be exact.
 * Returns false if the entity removed itself.
 * @see WinQuake/sv_phys.c SV_RunThink
 */
export function svRunThink(ent: Edict): boolean {
  let thinktime;

  thinktime = ent.v.nextthink;
  if (thinktime <= 0 || thinktime > sv.time + hostTiming.hostFrametime) {
    return true;
  }

  if (thinktime < sv.time) {
    thinktime = sv.time; // don't let things stay in the past.
  }
  // it is possible to start that way
  // by a trigger with a local time.

  // QuakeSpasm sv_phys.c SV_RunThink (johnfitz); both are floats there
  ent.oldthinktime = Math.fround(thinktime);
  ent.oldframe = ent.v.frame;

  ent.v.nextthink = 0;
  const globals = prGlobalStruct();
  globals.time = thinktime;
  globals.self = prEdictToProg(ent);
  globals.other = prEdictToProg(sv.edicts![0]);
  prExecuteProgram(ent.v.think);
  return !ent.free;
}

/**
 * Not in id's: an entity with a `.customphysics` function runs it in place of
 * its movetype's physics. True if it did.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
 * @see FTEQW engine/server/sv_phys.c WPhys_RunEntity
 */
function svRunCustomPhysics(ent: Edict, field: number): boolean {
  if (field < 0) {
    return false;
  }
  const func = ent._fieldAccessor.getInt32(field);
  if (func === 0) {
    return false;
  }
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
  prExecuteProgram(func);
  return true;
}

/**
 * What SV_FlyMove and SV_WalkMove (nq_phys.ts, shared with the client's
 * prediction) do with an edict: trace against the world's edicts, run touch
 * and impact functions, and keep FL_ONGROUND and groundentity
 */
const SV_MOVER: NqMover<Edict, Trace> = {
  trace(ent, start, end) {
    return svMoveInto(
      sv.world,
      start,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
      svMoverTrace(),
    );
  },
  push(ent, push) {
    return svPushEntity(ent, push);
  },
  hit(ent, trace) {
    if (trace.ent === null) {
      sysError("SV_FlyMove: !trace.ent");
    }

    // Not in id's: bug #73 grounds a player on any solid entity, as
    // QuakeWorld does, not only a SOLID_BSP one. A client of any movetype,
    // which pmove predicts the same. Not a monster: SV_Physics_Step adds no
    // gravity to one with FL_ONGROUND, so it would hang in the air when what
    // it landed on walked off or died.
    if (
      trace.plane.normal[2] > 0.7 &&
      (trace.ent.v.solid === SOLID_BSP ||
        (ent.index > 0 && ent.index <= svs.maxclients))
    ) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = prEdictToProg(trace.ent);
    }
  },
  impact(ent, trace) {
    svImpactNested(ent, trace.ent!);
    return !ent.free;
  },
  onGround(ent) {
    return ((ent.v.flags | 0) & FL_ONGROUND) !== 0;
  },
  leaveGround(ent) {
    ent.v.flags = (ent.v.flags | 0) & ~FL_ONGROUND;
  },
  waterlevel(ent) {
    return ent.v.waterlevel;
  },
  canStep(ent) {
    if (ent.v.movetype !== MOVETYPE_WALK) {
      return false; // gibbed by a trigger
    }
    if (sv_nostep.value) {
      return false;
    }
    // Deviation from id's WinQuake/sv_phys.c, which tests sv_player, the last
    // client SV_RunClients ran: as Quakespasm-Spiked, the walker's own flag.
    // One player's water jump no longer stops another's step-up.
    return ((ent.v.flags | 0) & FL_WATERJUMP) === 0;
  },
  land(ent, trace) {
    // C tests the walker's own solid, which a player's never is
    if (ent.v.solid === SOLID_BSP) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = prEdictToProg(trace.ent!);
    }
  },
};

/**
 * The basic solid body movement clip that slides along multiple planes
 * (nq_phys.ts nqFlyMove). Returns the clipflags if the velocity was modified
 * (hit something solid): 1 = floor, 2 = wall / step, 4 = dead stop
 * @see WinQuake/sv_phys.c SV_FlyMove
 */
export function svFlyMove(ent: Edict, time: number): number {
  return nqFlyMove(SV_MOVER, ent, ent.v.origin, ent.v.velocity, time, null);
}

/** A float field the progs may define (prExtfields), 0 without it */
function extFloat(ent: Edict, ofs: number): number {
  return ofs >= 0 ? ent._fieldAccessor.getFloat(ofs) : 0;
}

/** sv_gravity as ent feels it: times its .gravity, if that is set */
function svGravity(ent: Edict): number {
  const own = extFloat(ent, prExtfields.gravity);
  return (own !== 0 ? own : 1) * sv_gravity.value;
}

/** @see WinQuake/sv_phys.c SV_AddGravity */
export function svAddGravity(ent: Edict): void {
  ent.v.velocity[2] -= svGravity(ent) * hostTiming.hostFrametime;
}

// CLIENT MOVEMENT

/**
 * This is a big hack to try and fix the rare case of getting stuck in the world
 * clipping hull.
 * @see WinQuake/sv_phys.c SV_CheckStuck
 */
export function svCheckStuck(ent: Edict): void {
  const org = _checkstuckOrg;

  if (!svTestEntityPosition(sv.world, ent)) {
    vectorCopy(ent.v.origin, ent.v.oldorigin);
    return;
  }

  vectorCopy(ent.v.origin, org);
  vectorCopy(ent.v.oldorigin, ent.v.origin);
  if (!svTestEntityPosition(sv.world, ent)) {
    conDPrintf("Unstuck.\n");
    svLinkEdict(sv.world, ent, true);
    return;
  }

  for (let z = 0; z < 18; z++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        ent.v.origin[0] = org[0] + i;
        ent.v.origin[1] = org[1] + j;
        ent.v.origin[2] = org[2] + z;
        if (!svTestEntityPosition(sv.world, ent)) {
          conDPrintf("Unstuck.\n");
          svLinkEdict(sv.world, ent, true);
          return;
        }
      }
    }
  }

  vectorCopy(org, ent.v.origin);
  conDPrintf("player is stuck.\n");
}

/**
 * The contents at `p`, in the world or in an entity's contents volume.
 * @see Quakespasm-Spiked Quake/world.c SV_PointContentsAllBsps
 */
function pointContentsAllBsps(p: Vec3Read): number {
  return svEntityContents(sv.world, p) ?? svPointContents(sv.world, p);
}

/**
 * Whether `ent` is in a ladder volume with something solid just ahead, so a
 * stray volume isn't a ladder.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_CheckWater
 */
function ladderAhead(ent: Edict): boolean {
  if (!inLadder(sv.world, ent)) return false;

  const yaw = (Math.PI / 180) * ent.v.angles[1];
  const ahead = _ladderAhead;
  vectorCopy(ent.v.origin, ahead);
  ahead[0] += 24 * Math.cos(yaw);
  ahead[1] += 24 * Math.sin(yaw);
  return svMoveInto(
    sv.world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ahead,
    MOVE_NORMAL,
    ent,
    _ladderTrace,
  ).fraction < 1;
}

/** @see WinQuake/sv_phys.c SV_CheckWater */
export function svCheckWater(ent: Edict): boolean {
  const point = _checkwaterPoint;

  point[0] = ent.v.origin[0];
  point[1] = ent.v.origin[1];
  point[2] = ent.v.origin[2] + ent.v.mins[2] + 1;

  const client = ent.index > 0 && ent.index <= svs.maxclients ?
    svs.clients[ent.index - 1] :
    undefined;
  if (client !== undefined) {
    client.pmove.onladder = ladderAhead(ent);
  }

  ent.v.waterlevel = 0;
  ent.v.watertype = CONTENTS_EMPTY;
  let cont = pointContentsAllBsps(point);
  if (cont <= CONTENTS_WATER) {
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    point[2] = ent.v.origin[2] + (ent.v.mins[2] + ent.v.maxs[2]) * 0.5;
    cont = pointContentsAllBsps(point);
    if (cont <= CONTENTS_WATER) {
      ent.v.waterlevel = 2;
      point[2] = ent.v.origin[2] + ent.v.view_ofs[2];
      cont = pointContentsAllBsps(point);
      if (cont <= CONTENTS_WATER) {
        ent.v.waterlevel = 3;
      }
    }
  }

  return ent.v.waterlevel > 1;
}

/**
 * Only used by players (nq_phys.ts nqWalkMove)
 * @see WinQuake/sv_phys.c SV_WalkMove
 */
export function svWalkMove(ent: Edict): void {
  nqWalkMove(
    SV_MOVER,
    ent,
    ent.v.origin,
    ent.v.velocity,
    ent.v.v_angle,
    hostTiming.hostFrametime,
  );
}

/**
 * NetQuake's step runs SV_CheckStuck every frame, and pmove's nudge can't
 * always free a box that has grown into a wall (a wider hull, a mod's
 * standing up). So the step where a player's box differs from the last one
 * pmove moved it in is checked as NetQuake's is: freed by a nudge or put back
 * at .oldorigin. A player whose box never changes runs none, as before.
 * Not in id's, whose hull never changes under pmove.
 * @see WinQuake/sv_phys.c SV_CheckStuck
 */
function svPmoveBoxChanged(client: Client, ent: Edict): void {
  const box = client.pmove.box;
  const mins = ent.v.mins;
  const maxs = ent.v.maxs;
  let same = true;
  for (let i = 0; i < 3; i++) {
    same = same && box[i] === mins[i] && box[3 + i] === maxs[i];
  }
  if (same) return;
  for (let i = 0; i < 3; i++) {
    box[i] = mins[i];
    box[3 + i] = maxs[i];
  }
  svCheckStuck(ent);
}

/**
 * A pmove step after PlayerPreThink: undo id1's jump writes, the think, then
 * playerMove on the physents around the player, written back to the edict,
 * then the link with triggers and each solid touch once. Returns false if
 * the player was freed or the client dropped.
 * @see QW/server/sv_user.c SV_RunCmd
 */
function svPmoveStep(
  client: Client,
  ent: Edict,
  msec: number,
  buttons: number,
): boolean {
  const frametime = hostTiming.hostFrametime;
  const oldbuttons = svPmoveUndoJumps(ent, client.pmove.jumpHeld, frametime);
  svCheckVelocity(ent);
  if (!svRunThink(ent)) {
    return false;
  }
  svPmoveBoxChanged(client, ent);
  svFillMovevars(svMovevars);
  svPmoveFill(client, ent, msec, buttons, oldbuttons);
  svBuildPhysents(svPmove, ent, frametime, svMovevars.maxvelocity);
  playerMove(svPmove, svMovevars);
  svPmoveWriteBack(client, ent);
  return svPmoveTouch(ent, client, true);
}

/**
 * After svPmove's move of ent is written back: links ent with triggers (if
 * `link`), then runs each distinct solid touch once. The touches are kept
 * before the link, as a trigger's touch may run another move. Returns false
 * if ent was freed or its client dropped.
 */
export function svPmoveTouch(
  ent: Edict,
  client: Client | null,
  link: boolean,
): boolean {
  const frame = svPmovePushTouches();
  try {
    if (link) svLinkEdict(sv.world, ent, true);
    const n = svPmoveTouchCount(frame);
    for (let i = 0; i < n; i++) {
      if (ent.free || (client !== null && !svClientPlays(client))) return false;
      const other = prEdictNum(svPmoveTouched(frame, i));
      if (other.free) continue;
      svImpact(ent, other);
    }
    return !ent.free && (client === null || svClientPlays(client));
  } finally {
    svPmovePopTouches(frame);
  }
}

/**
 * Player character actions: one step and PlayerPostThink. Clients whose
 * moves run as they arrive run the step per move and PlayerPostThink once per
 * packet instead (client_move.ts svRunCmd and svRunPostThink).
 * @see WinQuake/sv_phys.c SV_Physics_Client
 */
export function svPhysicsClient(ent: Edict, num: number): void {
  if (svPhysicsClientStep(svs.clients[num - 1], ent)) svPlayerPostThink(ent);
}

/**
 * SV_Physics_Client up to its link: PlayerPreThink, the think and the move,
 * on NetQuake's physics. Returns whether PlayerPostThink may follow: false
 * for an unconnected slot, a client not yet put in the server, or a player
 * its think freed. A step without a command reads the jump from .button2.
 * @see WinQuake/sv_phys.c SV_Physics_Client
 */
export function svPhysicsClientStep(client: Client, ent: Edict): boolean {
  return svClientStep(client, ent, null, 0);
}

/**
 * svPhysicsClientStep for one step of a command: `buttons` are the command's,
 * for the jump.
 * @see QW/server/sv_user.c SV_RunCmd
 */
export function svPhysicsCommandStep(
  client: Client,
  ent: Edict,
  buttons: number,
): boolean {
  return svClientStep(client, ent, buttons, 0);
}

/**
 * svPhysicsCommandStep of `msec` (above 0: svRunMoveSteps found the player
 * eligible before PlayerPreThink, and ran svClientThink without
 * acceleration). It moves by pmove if PlayerPreThink left the player
 * eligible: svPmoveStep; otherwise it takes NetQuake's path.
 * @see QW/server/sv_user.c SV_RunCmd
 */
export function svPhysicsPmoveStep(
  client: Client,
  ent: Edict,
  buttons: number,
  msec: number,
): boolean {
  return svClientStep(client, ent, buttons, msec);
}

/**
 * The step behind the entry points above: `buttons` null reads .button2,
 * `pmoveMsec` 0 takes NetQuake's path.
 */
function svClientStep(
  client: Client,
  ent: Edict,
  buttons: number | null,
  pmoveMsec: number,
): boolean {
  if (!svClientPlays(client)) {
    return false; // unconnected slot
  }
  // Not in id's: as QSS, no PlayerPreThink before PutClientInServer when
  // sv_gameplayfix_spawnbeforethinks is set
  if (
    client.knowntoqc === false &&
    sv_gameplayfix_spawnbeforethinks.value !== 0
  ) {
    return false;
  }

  // call standard client pre-think
  // the command's jump, before PlayerPreThink can clear .button2
  const jump = buttons !== null ?
    buttons & BUTTON_JUMP :
    (ent.v.button2 !== 0 ? BUTTON_JUMP : 0);
  svPmoveSnapshot(ent);
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
  prExecuteProgram(globals.PlayerPreThink);
  svPmoveDetectDrag(ent, hostTiming.hostFrametime);

  if (pmoveMsec > 0 && buttons !== null && svPmoveEligible(ent)) {
    return svPmoveStep(client, ent, pmoveMsec, buttons);
  }
  // a step that runs no playerMove: a held button doesn't jump after it
  client.pmove.jumpHeld = jump;
  client.pmove.waterJumpTime = 0;

  // do a move
  svCheckVelocity(ent);

  // decide which move function to call
  const movetype = svRunCustomPhysics(ent, prExtfields.customphysics) ?
    null :
    svMoveType(ent.v.movetype);
  switch (movetype) {
    case null:
      break;

    case MOVETYPE_NONE:
      if (!svRunThink(ent)) {
        return false;
      }
      break;

    case MOVETYPE_WALK:
      if (!svRunThink(ent)) {
        return false;
      }
      if (
        !svCheckWater(ent) && !((ent.v.flags | 0) & FL_WATERJUMP) &&
        client.pmove.onladder !== true
      ) {
        svAddGravity(ent);
      }
      svCheckStuck(ent);
      svWalkMove(ent);
      break;

    // 11 (id's QUAKE2 BOUNCEMISSILE, the rerelease's gib) as Ironwail
    // @see Ironwail Quake/sv_phys.c SV_Physics_Client
    case MOVETYPE_TOSS:
    case MOVETYPE_BOUNCE:
    case MOVETYPE_BOUNCEMISSILE:
      svPhysicsToss(ent);
      break;

    case MOVETYPE_FLY:
      if (!svRunThink(ent)) {
        return false;
      }
      svFlyMove(ent, hostTiming.hostFrametime);
      break;

    case MOVETYPE_NOCLIP:
      if (!svRunThink(ent)) {
        return false;
      }
      vectorMA(
        ent.v.origin,
        hostTiming.hostFrametime,
        ent.v.velocity,
        ent.v.origin,
      );
      break;

    // C's default: every other movetype is a Sys_Error for a client.
    // Deviation: the player doesn't move this frame, but is still linked and
    // runs PlayerPostThink, so one QuakeC bug doesn't end a room (FTEQW
    // WPhys_RunEntity does this only for ANGLECLIP and values it lacks).
    case MOVETYPE_ANGLENOCLIP:
    case MOVETYPE_ANGLECLIP:
    case MOVETYPE_STEP:
    case MOVETYPE_PUSH:
    case MOVETYPE_FLYMISSILE:
    case MOVETYPE_FOLLOW:
    case -1:
      break;

    default:
      movetype satisfies never;
  }

  svLinkEdict(sv.world, ent, true);
  return true;
}

/**
 * SV_Physics_Client's end: PlayerPostThink, and Ironwail's forced underwater
 * view. QuakeWorld's SV_PostRunCmd runs it once after all of a packet's
 * commands (client_move.ts svRunPostThink).
 * @see WinQuake/sv_phys.c SV_Physics_Client
 * @see QW/server/sv_user.c SV_PostRunCmd
 */
export function svPlayerPostThink(ent: Edict): void {
  // call standard player post-think
  const wasunderwater = ent.v.waterlevel >= 3;

  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
  prExecuteProgram(globals.PlayerPostThink);

  // Ironwail: a mod that raises waterlevel to 3 in PlayerPostThink (a liquid
  // made of a brush entity) gets the client's underwater warp and sound
  const forceunderwater = !wasunderwater && ent.v.waterlevel >= 3;
  if (forceunderwater !== ent.forcewater) {
    ent.forcewater = forceunderwater;
    ent.sendforcewater = true;
  }
}

/**
 * Non moving objects can only think
 * @see WinQuake/sv_phys.c SV_Physics_None
 */
function svPhysicsNone(ent: Edict): void {
  // regular thinking
  svRunThink(ent);
}

/**
 * Entities that are "stuck" to another entity (`aiment`). Not in id's, whose
 * QUAKE2 code only adds `v_angle` as an offset: as Quakespasm-Spiked and
 * FTEQW (DarkPlaces' fields), `view_ofs` is the offset, `punchangle` the
 * aiment's angles when attached, by whose change the offset turns, and
 * `v_angle` the angles relative to the aiment's.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Follow
 * @see FTEQW engine/server/sv_phys.c WPhys_Physics_Follow
 * @see WinQuake/sv_phys.c SV_Physics_Follow
 */
export function svPhysicsFollow(ent: Edict): void {
  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  const aiment = prProgToEdict(ent.v.aiment);
  const turned = aiment.v.angles;
  const attached = ent.v.punchangle;
  const offset = ent.v.view_ofs;
  if (
    turned[0] === attached[0] && turned[1] === attached[1] &&
    turned[2] === attached[2]
  ) {
    // quick case for no rotation
    vectorAdd(aiment.v.origin, offset, ent.v.origin);
  } else {
    const angles = _followAngles;
    const forward = _followForward;
    const right = _followRight;
    const up = _followUp;
    const local = _followLocal;
    angles[0] = -attached[0];
    angles[1] = attached[1];
    angles[2] = attached[2];
    angleVectors(angles, forward, right, up);
    for (let i = 0; i < 3; i++) {
      local[i] = offset[0] * forward[i] + offset[1] * right[i] +
        offset[2] * up[i];
    }
    angles[0] = -turned[0];
    angles[1] = turned[1];
    angles[2] = turned[2];
    angleVectors(angles, forward, right, up);
    ent.v.origin[0] = dotProduct(local, forward) + aiment.v.origin[0];
    ent.v.origin[1] = dotProduct(local, right) + aiment.v.origin[1];
    ent.v.origin[2] = dotProduct(local, up) + aiment.v.origin[2];
  }
  vectorAdd(turned, ent.v.v_angle, ent.v.angles);
  svLinkEdict(sv.world, ent, true);
}

/**
 * A moving object that doesn't obey physics
 * @see WinQuake/sv_phys.c SV_Physics_Noclip
 */
export function svPhysicsNoclip(ent: Edict): void {
  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  vectorMA(
    ent.v.angles,
    hostTiming.hostFrametime,
    ent.v.avelocity,
    ent.v.angles,
  );
  vectorMA(
    ent.v.origin,
    hostTiming.hostFrametime,
    ent.v.velocity,
    ent.v.origin,
  );

  svLinkEdict(sv.world, ent, false);
}

/** Plays the sound a cvar names, if it names one. */
function svStartPhysicsSound(ent: Edict, sound: Cvar): void {
  if (sound.string !== "") svStartSound(ent, 0, sound.string, 255, 1);
}

// TOSS / BOUNCE

/** @see WinQuake/sv_phys.c SV_CheckWaterTransition */
export function svCheckWaterTransition(ent: Edict): void {
  const cont = svPointContents(sv.world, ent.v.origin);

  if (ent.v.watertype === 0) {
    // just spawned here (watertype not yet initialized)
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    return;
  }

  if (cont <= CONTENTS_WATER) {
    if (ent.v.watertype === CONTENTS_EMPTY) {
      // just crossed into water
      svStartPhysicsSound(ent, sv_sound_watersplash);
    }

    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
  } else {
    if (ent.v.watertype !== CONTENTS_EMPTY) {
      // just crossed into water
      svStartPhysicsSound(ent, sv_sound_watersplash);
    }

    ent.v.watertype = CONTENTS_EMPTY;
    ent.v.waterlevel = cont;
  }
}

/**
 * Toss, bounce, and fly movement. When onground, do nothing.
 * @see WinQuake/sv_phys.c SV_Physics_Toss
 */
export function svPhysicsToss(ent: Edict): void {
  const move = _tossMove;

  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  // if onground, return without moving
  if (((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  svCheckVelocity(ent);

  // add gravity
  if (
    ent.v.movetype !== MOVETYPE_FLY &&
    ent.v.movetype !== MOVETYPE_FLYMISSILE
  ) {
    svAddGravity(ent);
  }

  // move angles
  vectorMA(
    ent.v.angles,
    hostTiming.hostFrametime,
    ent.v.avelocity,
    ent.v.angles,
  );

  // move origin
  vectorScale(ent.v.velocity, hostTiming.hostFrametime, move);
  const trace = svPushEntity(ent, move);
  if (trace.fraction === 1) {
    // Not in id's: bug #2. id checks the water only after a bounce, so a
    // grenade that crosses the waterline in flight makes no splash until it
    // next hits a surface. Not for MOVETYPE_FLY and MOVETYPE_FLYMISSILE
    // (rockets, nails), which never splashed.
    if (
      !ent.free &&
      ent.v.movetype !== MOVETYPE_FLY && ent.v.movetype !== MOVETYPE_FLYMISSILE
    ) {
      svCheckWaterTransition(ent);
    }
    return;
  }
  if (ent.free) {
    return;
  }

  // Not in id's: .bouncefactor is how much of its speed a bounce keeps, and
  // .bouncestop (below) the slowest bounce off a floor, in seconds of gravity.
  // 0, or no such field, is id's 0.5 and 60.
  // @see FTEQW engine/server/sv_phys.c WPhys_Physics_Toss
  const bounceFactor = extFloat(ent, prExtfields.bouncefactor);
  let backoff;
  if (
    bounceFactor !== 0 && (ent.v.movetype === MOVETYPE_BOUNCE ||
      ent.v.movetype === MOVETYPE_BOUNCEMISSILE)
  ) {
    backoff = 1 + bounceFactor;
  } else if (ent.v.movetype === MOVETYPE_BOUNCE) {
    backoff = 1.5;
  } else if (
    ent.v.movetype === MOVETYPE_BOUNCEMISSILE && qcvm.qexProgs === false
  ) {
    // Not in id's: as QSS. The rerelease's progs use 11 for gibs, which
    // Ironwail tosses. Like QSS, the floor test below still stops it.
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Toss
    backoff = 2;
  } else {
    backoff = 1;
  }

  nqClipVelocity(
    ent.v.velocity,
    trace.plane.normal,
    ent.v.velocity,
    backoff,
  );

  // stop if on ground
  if (trace.plane.normal[2] > 0.7) {
    // Not in id's: as QSS, sv_gameplayfix_bouncedownslopes measures the
    // bounce off the surface, so grenades stop sliding noisily down slopes
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Toss
    const rise = sv_gameplayfix_bouncedownslopes.value !== 0 ?
      dotProduct(trace.plane.normal, ent.v.velocity) :
      ent.v.velocity[2];
    const bounceStop = extFloat(ent, prExtfields.bouncestop);
    const stop = bounceStop !== 0 ? bounceStop * svGravity(ent) : 60;
    if (rise < stop || ent.v.movetype !== MOVETYPE_BOUNCE) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = prEdictToProg(trace.ent!);
      vectorCopy(vec3Origin, ent.v.velocity);
      vectorCopy(vec3Origin, ent.v.avelocity);
    }
  }

  // check for in water
  svCheckWaterTransition(ent);
}

// STEPPING MOVEMENT

/**
 * QuakeSpasm sv_phys.c SV_Physics (johnfitz, also Ironwail): marks an entity
 * whose time to nextthink the client should be told for lerp timing, because
 * the interval isn't the 0.1 s the client assumes. The interval is measured
 * in 1/255 s; 25 and 26 are close enough to 0.1 not to send. entity_send.ts sends
 * it (PE_LERPFINISH).
 */
function svSetSendInterval(ent: Edict): void {
  ent.sendinterval = false;
  if (
    !ent.free && ent.v.nextthink > sv.time &&
    (ent.v.movetype === MOVETYPE_STEP || ent.v.movetype === MOVETYPE_WALK ||
      ent.v.frame !== ent.oldframe)
  ) {
    // C: float subtraction and product, then Q_rint
    const x = Math.fround(
      Math.fround(ent.v.nextthink - ent.oldthinktime) * 255,
    );
    const q = (x > 0 ? x + 0.5 : x - 0.5) | 0;
    if (q >= 0 && q < 256 && q !== 25 && q !== 26) {
      ent.sendinterval = true;
    }
  }
}

/**
 * Monsters freefall when they don't have a ground entity, otherwise
 * all movement is done with discrete steps.
 *
 * This is also used for objects that have become still on the ground, but
 * will fall if the floor is pulled out from under them.
 * @see WinQuake/sv_phys.c SV_Physics_Step
 */
export function svPhysicsStep(ent: Edict): void {
  let hitsound;

  // freefall if not onground
  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    if (ent.v.velocity[2] < sv_gravity.value * -0.1) {
      hitsound = true;
    } else {
      hitsound = false;
    }

    svAddGravity(ent);
    svCheckVelocity(ent);
    svFlyMove(ent, hostTiming.hostFrametime);
    svLinkEdict(sv.world, ent, true);

    if ((ent.v.flags | 0) & FL_ONGROUND) {
      // just hit ground
      if (hitsound) {
        svStartPhysicsSound(ent, sv_sound_land);
      }
    }
  }

  // regular thinking
  svRunThink(ent);

  svCheckWaterTransition(ent);
}

/** @see WinQuake/sv_phys.c SV_Physics */
export function svPhysics(): void {
  // let the progs know that a new frame has started
  const globals = prGlobalStruct();
  globals.self = prEdictToProg(sv.edicts![0]);
  globals.other = prEdictToProg(sv.edicts![0]);
  globals.time = sv.time;
  prExecuteProgram(globals.StartFrame);
  prThreadsRun(); // the frame's due threads (FTE's PR_RunThreads)

  // treat each object in turn
  //
  // Ironwail: sv_freezenonclients runs physics on the world and clients only
  const entityCap = sv_freezenonclients.value !== 0 ?
    svs.maxclients + 1 :
    sv.numEdicts;

  const customphysics = prExtfields.customphysics;

  let ent = sv.edicts![0];
  for (let i = 0; i < entityCap; i++, ent = prNextEdict(ent)) {
    if (ent.free) {
      continue;
    }

    if (globals.force_retouch) {
      svLinkEdict(sv.world, ent, true); // force retouch even for stationary
    }

    if (i > 0 && i <= svs.maxclients) {
      // Revision 5 (not in C): a client whose moves run as they arrive moved
      // in svRunClients (client_move.ts svRunCmd), as QW's SV_Physics skips
      // clients ("clients are run directly from packets")
      if (!svs.clients[i - 1].move.runs) {
        svPhysicsClient(ent, i);
      }
    } else if (svRunCustomPhysics(ent, customphysics)) {
      // QuakeC did the moving
    } else if (ent.v.movetype === MOVETYPE_PUSH) {
      svPhysicsPusher(ent);
    } else if (ent.v.movetype === MOVETYPE_NONE) {
      svPhysicsNone(ent);
    } else if (ent.v.movetype === MOVETYPE_FOLLOW) {
      svPhysicsFollow(ent);
    } else if (ent.v.movetype === MOVETYPE_NOCLIP) {
      svPhysicsNoclip(ent);
    } else if (ent.v.movetype === MOVETYPE_STEP) {
      svPhysicsStep(ent);
    } else if (
      ent.v.movetype === MOVETYPE_TOSS ||
      ent.v.movetype === MOVETYPE_BOUNCE ||
      ent.v.movetype === MOVETYPE_BOUNCEMISSILE ||
      ent.v.movetype === MOVETYPE_FLY ||
      ent.v.movetype === MOVETYPE_FLYMISSILE
    ) {
      svPhysicsToss(ent);
    } else if (ent.v.movetype === MOVETYPE_WALK) {
      // Not in id's: a walker that is no client (QC bots), as QSS and FTE. It
      // is relinked afterwards, as FTE does; QSS doesn't.
      // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
      // @see FTEQW engine/server/sv_phys.c WPhys_RunEntity
      if (svRunThink(ent)) {
        if (!svCheckWater(ent) && !((ent.v.flags | 0) & FL_WATERJUMP)) {
          svAddGravity(ent);
        }
        svCheckStuck(ent);
        svWalkMove(ent);
        svLinkEdict(sv.world, ent, true);
      }
    }
    // id's SV_Physics calls Sys_Error for any other movetype. Deviation
    // (FTEQW WPhys_RunEntity): the entity neither moves nor thinks this frame.

    svSetSendInterval(ent);
  }

  if (globals.force_retouch) {
    globals.force_retouch--;
  }

  // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
  if (prExtfuncs.EndFrame !== 0) {
    globals.self = prEdictToProg(sv.edicts![0]);
    globals.other = prEdictToProg(sv.edicts![0]);
    globals.time = sv.time;
    prExecuteProgram(prExtfuncs.EndFrame);
  }

  if (sv_freezenonclients.value === 0) {
    sv.time += hostTiming.hostFrametime;
  }
}
