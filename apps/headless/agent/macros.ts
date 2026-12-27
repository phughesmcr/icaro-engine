// Origin: Icaro
// Icaro Engine: agent interface, navigation and macros
// Web-only: goto, use, attack and the other macros. They
// walk the graph of walk_grid.ts.

import {
  agentEdict,
  agentEdictCount,
  agentServerActive,
  type AgentServerEdict,
  agentServerWorker,
  agentUseTrace,
} from "./server_link.ts";
import {
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
} from "./limits.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import {
  MAX_EDICTS,
  PITCH,
  STAT_AMMO,
  STAT_HEALTH,
  YAW,
} from "../../../src/sim/limits.ts";
import { type Entity } from "../../../src/sim/entity_types.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import {
  localServer,
  localServerLink,
  localServerOnlyRan,
} from "../../../src/host/local_server.ts";
import {
  cbufAddText,
  cbufExecute,
  cmdExecuteString,
} from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { netCanSendMessage } from "../../../src/net/driver.ts";
import { msgWriteByte, msgWriteString } from "../../../src/net/msg_write.ts";
import { clc_stringcmd } from "../../../src/net/protocol/protocol_defs.ts";
import {
  clGetIncomingSequence,
  clGetOutgoingSequence,
} from "../../../src/client/predict/prediction.ts";
import { keyEvent } from "../../../src/console/keys/keys.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_UPARROW,
} from "../../../src/platform/key_codes.ts";
import { FL_MONSTER } from "../../../src/sim/edict_constants.ts";
import { clClampPitch } from "../../../src/client/input.ts";
import {
  sv_accelerate,
  sv_friction,
  sv_maxspeed,
} from "../../../src/sim/server_cvars.ts";
import { comEnsureFile } from "../../../src/fs/game_files.ts";
import {
  NAV_LINK_DOOR,
  NAV_LINK_JUMP,
  NAV_LINK_MOVER,
  NAV_LINK_PLAT,
  NAV_LINK_SWIM,
} from "./walk_graph.ts";
import type { NavEnt, NavOpenable, NavPlat } from "./walk_entities.ts";
import { navFindPath } from "./walk_plan.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import {
  AGENT_BUTTONS,
  AGENT_KEYS,
  type AgentAttackOpts,
  type AgentEnding,
  type AgentGotoOpts,
  agentMapName,
  type AgentObserveOpts,
  agentRateAsked,
  agentStore,
  type AgentXYZ,
  BRUSH_KINDS,
  TRIGGER_KINDS,
} from "./types.ts";
import {
  agentNav,
  agentNavFailed,
  enemyKnown,
  enemyModel,
  GOTO_AVOID_COST,
  gotoAvoid,
  gotoAvoidLinks,
} from "./level_graph.ts";
import {
  AGENT_KEYNUM,
  agentAngleDiff,
  agentAngleMod,
  agentAttach,
  agentCheckRemote,
  agentLoading,
  agentReady,
  agentReleaseButtons,
  agentRequireLockstep,
  agentSerial,
  agentSettle,
  agentTic,
  agentWaitFor,
  agentYield,
  heldButtons,
} from "./clock.ts";
import {
  agentBrushBlocks,
  agentDescribe,
  agentEntityLine,
  agentLineOfSight,
  agentMenu,
  agentMenuState,
  agentModelKind,
  agentUIText,
  losStart,
} from "./text.ts";
import { agentEventsSince, agentObserve } from "./observe.ts";

// HOW A MACRO ENDS

type Ending = { ended: AgentEnding; reason: string };

// An ending and the text's words for it
function ends(
  ended: AgentEnding,
  reason: string = ended.replaceAll("_", " "),
): Ending {
  return { ended, reason };
}

function agentReportOutcome(
  call: string,
  target: string,
  { ended, reason }: Ending,
  tics: number,
  opts: AgentObserveOpts,
): void {
  if (opts.report === undefined) return;
  opts.report.outcome = { call, target, ended, reason, tics };
}

// A macro's text, and its report: how it ended, then the observation. kind is
// what use calls its target.
function agentFinish(
  call: string,
  target: string,
  why: Ending,
  tics: number,
  opts: AgentObserveOpts,
  kind = "",
): string {
  agentReportOutcome(call, target, why, tics, opts);
  return call + " " + target + (kind !== "" ? " " + kind : "") + ": " +
    why.reason + " (" + tics + " tics)\n" + agentObserve(opts);
}

// NAVIGATION AND MACROS

// A macro's error with no game, as text.ts's disconnected state words it
const AGENT_NO_GAME =
  ': no game running (start a game: icaro.new_game("lq_e1m1", 1))';

const GOTO_RADIUS = 20; // a waypoint counts as reached within this, flat
const GOTO_STUCK_TICS = 36; // no progress for this long is stuck
const GOTO_STUCK_DIST = 8;
const GOTO_DOOR_WAIT = 108; // extra patience on door and plat links
const GOTO_REMAP_TICS = 54; // off course this long in a row: remapped keys
const GOTO_REMAP_MIN = 18; // or this often, mostly, in a walk that got stuck
const GOTO_REMAP_WHY = "movement doesn't follow the yaw it sets: this game " +
  "seems to remap movement, so use step instead";
const GOTO_NO_PATH = "no path from here (try another target)";
const GOTO_REMAP_STEP = 1.5; // units a tic: slower is pushing on something
const GOTO_REMAP_JUMP = 32; // units a tic: farther is a teleport
const GOTO_STEER_GAIN = 0.2; // the newest tic's share of the offset
const GOTO_STEER_DEADBAND = 3; // degrees: a smaller offset is left alone
const GOTO_STEER_PUSH = 0.02; // units a tic: a smaller push has no direction
const GOTO_STEER_TRUST = 0.02; // farther off what was asked isn't a push
const GOTO_STEER_STEADY = 0.01; // of full speed: the most it changes walking
const GOTO_STEER_SWAYED = 8; // pushes off the offset that a rotation wouldn't

// Path being followed (reused by every walk: grown, never shrunk)
let gotoPos = new Float32Array(0);
let gotoFlags = new Uint16Array(0);
let gotoNode = new Int32Array(0);
let gotoCount = 0;
let gotoK = 0; // waypoint being walked to
const gotoGoal = new Float32Array(3);
const gotoFrom = new Float32Array(3);
const gotoMe = new Float32Array(3);
const gotoMins = new Float32Array(3);
const gotoMaxs = new Float32Array(3);
let gotoHasbox = false;

/**
 * Judges a tic that moved (mx, my) while steering along the unit vector
 * (ax, ay): -1 across or against it, 1 on course, 0 when it moved too little
 * (pushing on something) or too far (a teleport) to tell. A wall slide can
 * turn the player far off, but one near a right angle is too slow to judge.
 */
export function agentGotoCourse(
  ax: number,
  ay: number,
  mx: number,
  my: number,
): number {
  const step = Math.hypot(mx, my);
  if (step < GOTO_REMAP_STEP || step > GOTO_REMAP_JUMP) return 0;
  return mx * ax + my * ay < step * 0.1 ? -1 : 1;
}

/**
 * goto's steering. It turns the view and holds forward, and a game may turn
 * that key into movement its own way (relative to its camera, say). This keeps
 * a smoothed angle from the yaw set to the way the game pushes the player, to
 * aim with it taken off, and tells when no such angle works.
 *
 * The push is what a tic added to the velocity friction left: SV_Accelerate
 * adds it along the wish direction, so momentum and turns don't blur it. A
 * push is trusted only when it fits the speed the move asked for, which one
 * off a wall, a ledge or a blow doesn't.
 */
export const agentSteer = {
  offset: 0, // degrees
  cos: 0, // decayed sums of the measured angle
  sin: 0,
  // trusted pushes that landed where the offset said, and far from it
  held: 0,
  swayed: 0,
  // tics moving another way than the path: in a row, in all, and on course
  offRun: 0,
  offTics: 0,
  onTics: 0,
};

export function agentSteerReset() {
  agentSteer.held = agentSteer.swayed = 0;
  agentSteer.offRun = agentSteer.offTics = agentSteer.onTics = 0;
  agentSteerRelearn();
}

// Drops the offset, in case a wall taught a wrong one
function agentSteerRelearn() {
  agentSteer.offset = agentSteer.cos = agentSteer.sin = 0;
}

/** The yaw to set to walk toward bearing (degrees). */
export function agentSteerYaw(bearing: number): number {
  return agentAngleMod(bearing - agentSteer.offset);
}

/**
 * After a tic walking on the ground with yaw set: (px, py) is the velocity
 * before it and (vx, vy) after, and full the speed the move asked for, all in
 * units a tic. friction and accel are sv_friction and sv_accelerate.
 */
export function agentSteerLearn(
  yaw: number,
  px: number,
  py: number,
  vx: number,
  vy: number,
  full: number,
  friction: number,
  accel: number,
) {
  const keep = Math.max(0, 1 - friction / 72);
  const x = vx - keep * px, y = vy - keep * py;
  const push = Math.hypot(x, y);
  if (push < GOTO_STEER_PUSH) return;
  // SV_Accelerate adds up to accel / 72 of full speed. Less than that, the
  // push ends at full speed along itself, and the speed holds; off a wall
  // the player speeds up or slows down first, or settles at another speed
  const most = full * accel / 72;
  if (Math.abs(push - most) > most * GOTO_STEER_TRUST) {
    const heading = push + keep * (px * x + py * y) / push;
    const change = Math.hypot(vx, vy) - Math.hypot(px, py);
    if (
      Math.abs(heading - full) > full * GOTO_STEER_TRUST ||
      Math.abs(change) > full * GOTO_STEER_STEADY
    ) return;
  }
  const angle = Math.atan2(y, x) - yaw * Math.PI / 180;
  // A rotation lands where the last pushes did. Movement that ignores the yaw,
  // or mirrors it, moves off whenever the offset moves the yaw
  if (agentSteer.cos !== 0 || agentSteer.sin !== 0) {
    const off = angle - agentSteer.offset * Math.PI / 180;
    if (Math.cos(off) < Math.SQRT1_2) agentSteer.swayed++;
    else agentSteer.held++;
  }
  agentSteer.cos += (Math.cos(angle) - agentSteer.cos) * GOTO_STEER_GAIN;
  agentSteer.sin += (Math.sin(angle) - agentSteer.sin) * GOTO_STEER_GAIN;
  const offset = Math.atan2(agentSteer.sin, agentSteer.cos) * 180 / Math.PI;
  agentSteer.offset = Math.abs(offset) < GOTO_STEER_DEADBAND ? 0 : offset;
}

/**
 * Judges a steered tic that moved (mx, my) against the path's direction
 * (ax, ay), a unit vector. True to give up: off course for too long, so no
 * offset is working.
 */
export function agentSteerJudge(
  ax: number,
  ay: number,
  mx: number,
  my: number,
): boolean {
  const course = agentGotoCourse(ax, ay, mx, my);
  if (course > 0) {
    agentSteer.offRun = 0;
    agentSteer.onTics++;
  } else if (course < 0) {
    agentSteer.offTics++;
    return ++agentSteer.offRun >= GOTO_REMAP_TICS;
  }
  return false;
}

/**
 * For a walk that got stuck or timed out: mostly off course, or with pushes
 * mostly not where the offset said? A wall can stop the player before either
 * the course or the run of it says so.
 */
export function agentSteerFailed(): boolean {
  const { held, swayed, offTics, onTics } = agentSteer;
  return (offTics >= GOTO_REMAP_MIN && offTics > onTics) ||
    (swayed >= GOTO_STEER_SWAYED && swayed > held);
}

// Holds or releases one agent button, issuing the command only on a change
function agentHoldButton(name: string, on: boolean) {
  if (heldButtons.has(name) === on) return;
  cmdExecuteString(
    (on ? "+" : "-") + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
    srcCommand,
  );
  if (on) heldButtons.add(name);
  else heldButtons.delete(name);
}

// The player's origin: the server's when it is local (the client's copy
// lags a frame), else the client entity's
function agentPlayerOrigin(out: Float32Array) {
  const ed = agentEdict(1);
  const src = ed !== null && agentServerActive() && cl.playerentity === 1 ?
    ed.v.origin :
    clEntities[cl.playerentity].origin;
  out[0] = src[0];
  out[1] = src[1];
  out[2] = src[2];
}

/**
 * Sets gotoGoal (and gotoMins/maxs for a brush or trigger) from an entity
 * number or a point. Returns a short label, or throws.
 */
function agentGotoTarget(
  target: number | number[] | Float32Array | AgentXYZ,
): string {
  gotoHasbox = false;
  const list = Array.isArray(target) || ArrayBuffer.isView(target);
  if (list || (target !== null && typeof target === "object")) {
    const v = list ? Array.from(target) : [target.x, target.y, target.z];
    if (
      v.length !== 3 ||
      v.every((x) => typeof x === "number" && Number.isFinite(x)) === false
    ) {
      throw new Error("goto: a point is [ x, y, z ] (or { x, y, z })");
    }
    gotoGoal[0] = v[0];
    gotoGoal[1] = v[1];
    gotoGoal[2] = v[2];
    return Math.round(v[0]) + "," + Math.round(v[1]) + "," + Math.round(v[2]);
  }

  if (Number.isInteger(target) === false || target <= 0) {
    throw new Error("goto: target must be an entity id (#N) or [ x, y, z ]");
  }
  if (agentGotoEntityPos(target) === false) {
    throw new Error("goto: no entity #" + target);
  }
  return "#" + target;
}

// Updates gotoGoal from entity num; false if it is gone
function agentGotoEntityPos(num: number): boolean {
  const ed = agentEdict(num);
  if (ed !== null) {
    const model = ed.v.model;
    if (model === "" || model.charCodeAt(0) === 42) {
      // A brush entity or a trigger (InitTrigger clears the model):
      // aim at its centre, arrive on touching its box
      for (let k = 0; k < 3; k++) {
        gotoMins[k] = ed.v.absmin[k];
        gotoMaxs[k] = ed.v.absmax[k];
        gotoGoal[k] = (ed.v.absmin[k] + ed.v.absmax[k]) / 2;
      }

      gotoHasbox = gotoMaxs[0] > gotoMins[0];
      return gotoHasbox === true || model !== "";
    }

    gotoGoal[0] = ed.v.origin[0];
    gotoGoal[1] = ed.v.origin[1];
    gotoGoal[2] = ed.v.origin[2];
    return true;
  }

  if (agentServerActive()) return false;
  const ent = clEntities[num];
  if (ent === undefined || ent === null || ent.model === null) return false;
  gotoGoal[0] = ent.origin[0];
  gotoGoal[1] = ent.origin[1];
  gotoGoal[2] = ent.origin[2];
  return true;
}

// An item picked up (or a monster gibbed) frees its edict or clears its model
// (a trigger has no model to lose, so only targets that had one count)
function agentGotoTargetGone(num: number, hadModel: boolean): boolean {
  if (num <= 0 || agentServerActive() === false) return false;
  const ed = agentEdict(num);
  return ed === null || (hadModel && ed.v.model === "");
}
function agentGotoArrived() {
  const p = gotoMe;
  if (gotoHasbox === true) {
    // player box (VEC_HULL_MIN/MAX) touching the target's
    return p[0] - 16 <= gotoMaxs[0] && p[0] + 16 >= gotoMins[0] &&
      p[1] - 16 <= gotoMaxs[1] && p[1] + 16 >= gotoMins[1] &&
      p[2] - 24 <= gotoMaxs[2] && p[2] + 32 >= gotoMins[2];
  }

  const dz = gotoGoal[2] - p[2];
  return Math.hypot(gotoGoal[0] - p[0], gotoGoal[1] - p[1]) < 28 &&
    dz > -56 && dz < 40;
}

// Plans from the player to gotoGoal into the goto_* buffers. False if the
// graph has no path; with no graph, an empty path (walk straight at it).
function agentGotoPlan() {
  gotoCount = 0;
  gotoK = 0;
  const graph = agentNav();
  if (graph === null) return true;
  let path;
  try {
    path = navFindPath(graph, gotoMe, gotoGoal);
  } catch (e) {
    agentNavFailed(e); // a plan links nodes, with the traces that can fail
    return true;
  }
  if (path === null) return false;
  const n = path.count;
  if (gotoNode.length < n) {
    const size = Math.max(n, gotoNode.length * 2, 64);
    gotoPos = new Float32Array(size * 3);
    gotoFlags = new Uint16Array(size);
    gotoNode = new Int32Array(size);
  }

  gotoPos.set(path.pos.subarray(0, n * 3));
  gotoFlags.set(path.flags.subarray(0, n));
  gotoNode.set(path.node.subarray(0, n));
  gotoCount = n;
  return true;
}

// True once the player has reached or passed waypoint k, coming from the
// previous one (or from where the walk started)
function agentGotoPassed(k: number): boolean {
  const wx = gotoPos[k * 3],
    wy = gotoPos[k * 3 + 1],
    wz = gotoPos[k * 3 + 2];
  const dx = wx - gotoMe[0], dy = wy - gotoMe[1];
  const dz = wz - gotoMe[2];
  if (dz > 40 || dz < -64) return false; // a plat or a drop: not there yet
  if (dx * dx + dy * dy < GOTO_RADIUS * GOTO_RADIUS) return true;
  const px = k > 0 ? gotoPos[k * 3 - 3] : gotoFrom[0];
  const py = k > 0 ? gotoPos[k * 3 - 2] : gotoFrom[1];
  const sx = wx - px, sy = wy - py;
  const len2 = sx * sx + sy * sy;
  if (len2 < 1) return false;
  return ((gotoMe[0] - px) * sx + (gotoMe[1] - py) * sy) / len2 >= 1;
}

// The graph link into waypoint k (linkTo and flags both match), or -1
function agentGotoLink(k: number): number {
  const g = agentNav();
  if (g === null || k <= 0 || k >= gotoCount) return -1;
  const a = gotoNode[k - 1], b = gotoNode[k];
  for (let l = g.linkStart[a]; l < g.linkEnd[a]; l++) {
    if (g.linkTo[l] === b && g.linkFlags[l] === gotoFlags[k]) return l;
  }
  return -1;
}

// The graph entity on the link into waypoint k (linkTo and flags both
// match: two nodes can share a walk and a jump link), else the node's own
function agentGotoLinkEnt(k: number): number {
  const g = agentStore.navGraph!; // agentGotoLink found a link, so there is a graph
  const l = agentGotoLink(k);
  if (l < 0) return -1;
  if (g.linkEnt[l] >= 0) return g.linkEnt[l];
  const a = gotoNode[k - 1], b = gotoNode[k];
  if (g.nodeEnt[b] >= 0) return g.nodeEnt[b];
  return g.nodeEnt[a];
}

// The edict for a graph entity record: brush models by name, triggers
// (whose model InitTrigger cleared) by their box
function agentGraphEntEdict(rec: NavEnt): number {
  if (agentServerActive() === false) return -1;
  const want = rec.model > 0 ? "*" + rec.model : null;
  let byBox = -1;
  for (let i = 1; i < agentEdictCount(); i++) {
    const ed = agentEdict(i);
    if (ed === null) continue;
    const model = ed.v.model;
    if (want !== null && model === want) return i;
    // svLinkEdict widens absmin/absmax by 1
    if (
      byBox < 0 && model === "" && rec.mins !== null && rec.maxs !== null &&
      Math.abs(ed.v.absmin[0] + 1 - rec.mins[0]) < 2 &&
      Math.abs(ed.v.absmin[1] + 1 - rec.mins[1]) < 2 &&
      Math.abs(ed.v.absmax[0] - 1 - rec.maxs[0]) < 2 &&
      Math.abs(ed.v.absmax[1] - 1 - rec.maxs[1]) < 2
    ) byBox = i;
  }

  return byBox;
}
function agentGotoAvoid(e: number, num: number) {
  for (const a of gotoAvoid) if (a.e === e) return;
  const ed = num > 0 ? agentEdict(num) : null;
  gotoAvoid.push({
    e,
    num: ed !== null ? num : -1,
    x: ed !== null ? ed.v.absmin[0] : 0,
    y: ed !== null ? ed.v.absmin[1] : 0,
    z: ed !== null ? ed.v.absmin[2] : 0,
  });
}

// Has the next plans go around what is avoided: the links agentGotoLinkEnt
// would blame an entity for, and the links blocked with nothing to name
function agentGotoApplyAvoid() {
  const g = agentStore.navGraph;
  if (g === null) return; // agentNavBuild cleared the lists with it
  g.avoid = gotoAvoid.length === 0 && gotoAvoidLinks.length === 0 ? null : {
    ents: gotoAvoid.map(({ e }) => e),
    links: [...gotoAvoidLinks],
    cost: GOTO_AVOID_COST,
  };
}

// Stops avoiding entities that have moved since they blocked a goto (the
// costs follow at the next agentGotoApplyAvoid)
function agentGotoAvoidUpdate() {
  for (let i = gotoAvoid.length - 1; i >= 0; i--) {
    const a = gotoAvoid[i];
    if (a.num <= 0) continue; // no edict to watch: avoided until the level changes
    const ed = agentEdict(a.num);
    if (
      ed === null ||
      Math.abs(ed.v.absmin[0] - a.x) + Math.abs(ed.v.absmin[1] - a.y) +
            Math.abs(ed.v.absmin[2] - a.z) > 2
    ) {
      gotoAvoid.splice(i, 1);
    }
  }
}

// A live monster whose box is within 8 units of the player's, or 0
function agentGotoMonsterNear() {
  if (agentServerActive() === false) return 0;
  const p = gotoMe;
  for (let i = 1; i < agentEdictCount(); i++) {
    const ed = agentEdict(i);
    if (ed === null || (ed.v.flags & FL_MONSTER) === 0 || ed.v.health <= 0) {
      continue;
    }
    if (
      p[0] - 24 <= ed.v.absmax[0] && p[0] + 24 >= ed.v.absmin[0] &&
      p[1] - 24 <= ed.v.absmax[1] && p[1] + 24 >= ed.v.absmin[1] &&
      p[2] - 32 <= ed.v.absmax[2] && p[2] + 40 >= ed.v.absmin[2]
    ) return i;
  }

  return 0;
}

function agentGotoAt(): string {
  return " at " + Math.round(gotoMe[0]) + "," + Math.round(gotoMe[1]) +
    "," + Math.round(gotoMe[2]);
}

// "blocked by #id door (needs the gold key)" from the graph's own data
function agentGotoBlocked(k: number): string {
  const at = agentGotoAt();
  // A monster in the way (one that doesn't attack: notarget, or asleep)
  const m = agentGotoMonsterNear();
  if (m > 0) {
    // agentGotoMonsterNear got m from agentEdict, so the edict is there
    const ent = clEntities[m];
    const kind = ent !== undefined && ent.model !== null ?
      agentModelKind(ent) :
      null;
    return "blocked by #" + m + " " +
      (kind !== null && kind !== "" ? kind : agentEdict(m)!.v.classname) +
      at + " (kill it, or wait for it to move)";
  }

  const e = agentGotoLinkEnt(k);
  if (e < 0) {
    // Nothing to name: avoid the link itself from now on
    const l = agentGotoLink(k);
    if (l >= 0 && gotoAvoidLinks.includes(l) === false) {
      gotoAvoidLinks.push(l);
    }
    agentGotoApplyAvoid();
    return "blocked" + at +
      " (the next goto tries another way; or jump, or step and look around)";
  }
  return agentGotoBlockedBy(e, at);
}

// The same for entity e of the graph, which the next plans go around
function agentGotoBlockedBy(e: number, at: string): string {
  const rec = agentStore.navGraph!.ents[e]; // agentGotoLinkEnt had a graph
  const num = agentGraphEntEdict(rec);
  agentGotoAvoid(e, num);
  agentGotoApplyAvoid();
  const kind = BRUSH_KINDS[rec.classname] ?? TRIGGER_KINDS[rec.classname] ??
    rec.classname;
  const s = "blocked by " + (num > 0 ? "#" + num + " " : "") + kind + at;
  return "opens" in rec ? s + agentOpensText(rec) : s;
}

// " (needs the gold key)" and the like, from the walk graph's record of a door
// or plat
function agentOpensText(rec: NavOpenable): string {
  // In a pit deeper than the lift goes, where it can't be boarded
  if (rec.classname === "func_plat" && gotoMe[2] < rec.mins[2] - rec.drop) {
    return " (it stops above you: try another target)";
  }
  switch (rec.opens) {
    case "gold_key":
      return " (needs the gold key)";
    case "silver_key":
      return " (needs the silver key)";
    case "shoot":
      return " (shoot it)";
    case "touch":
      return rec.classname === "func_plat" ?
        agentLiftText(rec) :
        " (walk into it; it may be opening)";
    case "trigger":
    case "trigger_or_shoot": {
      if (rec.classname === "func_plat" && agentLiftTriggered(rec)) {
        return agentLiftText(rec);
      }
      const parts = [];
      for (const a of rec.activators) {
        if (a.ent < 0) continue;
        const an = agentGraphEntEdict(agentStore.navGraph!.ents[a.ent]); // same graph as rec
        parts.push(
          (BRUSH_KINDS[a.classname] ?? a.classname) + (an > 0 ? " #" + an : ""),
        );
      }

      const s = " (opened by " +
        (parts.length > 0 ? parts.join(" or ") : "a trigger elsewhere");
      return s + (rec.opens === "trigger_or_shoot" ? ", or shoot it)" : ")");
    }
  }
}

// Whether a lift with a targetname has been triggered: it waits up, where the
// map has it, and from then on starts by touch (plats.qc plat_use). Up again,
// it has a think to go down
function agentLiftTriggered(rec: NavPlat): boolean {
  const ed = agentEdict(agentGraphEntEdict(rec));
  return ed !== null &&
    (ed.v.absmax[2] < rec.maxs[2] || ed.v.nextthink > 0);
}

// How to ride a lift that starts by touch. Touching one that is up, on it or
// under it, puts off its going down (plats.qc plat_center_touch), except with
// PLAT_LOW_TRIGGER, whose trigger is only at the bottom
function agentLiftText(rec: NavPlat): string {
  const ed = agentEdict(agentGraphEntEdict(rec));
  if (ed === null || ed.v.absmax[2] < rec.maxs[2]) {
    return " (stand on the lift and wait)";
  }
  return gotoMe[2] < ed.v.absmax[2] ?
    " (step out from under the lift and wait for it to come down)" :
    " (step off the lift and wait for it to go down)";
}

// Whether the lift on the link into waypoint k is on its way up or down
function agentLiftMoving(k: number): boolean {
  const e = agentGotoLinkEnt(k);
  if (e < 0) return false;
  // e >= 0: agentGotoLinkEnt had a graph
  const ed = agentEdict(agentGraphEntEdict(agentStore.navGraph!.ents[e]));
  return ed !== null && ed.v.velocity[2] !== 0;
}

/**
 * Walks to an entity (#id, as in observations) or a point along the level's
 * walk graph (apps/headless/agent/walk_grid.ts), one lockstep tic at a time. opts:
 * { max_tics (30 s),
 * stop_on_damage (true), stop_on_enemy (true), ents, map }. The first line of
 * the result says how it ended: arrived, blocked (with what to try), took
 * damage, new enemy (a monster came into sight: agentEnemyScan), died, level
 * changed, no path, or timeout. The observation follows.
 */
export function agentGoto(
  target: number | number[] | Float32Array | AgentXYZ,
  opts: AgentGotoOpts = {},
): Promise<string> {
  return agentSerial(() => agentGotoNow(target, opts));
}
async function agentGotoNow(
  target: number | number[] | Float32Array | AgentXYZ,
  opts: AgentGotoOpts,
) {
  agentRequireLockstep("goto");
  if (agentLoading()) await agentSettle();
  if (agentReady() === false) throw new Error("goto" + AGENT_NO_GAME);

  const max_tics = Math.max(
    1,
    Math.min(
      GOTO_MAX_TICS,
      Math.floor(Number(opts.max_tics ?? GOTO_DEFAULT_TICS) || 0),
    ),
  );
  const stop_on_damage = opts.stop_on_damage !== false;
  const stop_on_enemy = opts.stop_on_enemy !== false;
  const truth = opts.truth !== false;
  const label = agentGotoTarget(target);
  const using = useNum > 0; // agentUse: stop when it fires, not on arrival
  const targetNum = typeof target === "number" ? target : 0;
  const targetEd = targetNum > 0 ? agentEdict(targetNum) : null;
  const hadModel = targetEd !== null &&
    targetEd.v.model !== "";
  const map = agentMapName();
  const kind = using ? agentUseKind(agentEdict(useNum)!) : "";
  const finish = (why: Ending, tics: number) =>
    using ?
      agentFinish("use", label, why, tics, opts, kind) :
      agentFinish("goto", label, why, tics, opts);

  agentPlayerOrigin(gotoMe);
  gotoFrom.set(gotoMe);
  if (agentNav() !== null) {
    agentGotoAvoidUpdate();
    agentGotoApplyAvoid();
  }

  if (using === false && agentGotoArrived()) return finish(ends("arrived"), 0);
  // Monsters already in sight aren't news
  if (stop_on_enemy) agentEnemyScan(true, targetNum, truth);

  // A button or door that is shot may be in sight of a place no path leaves
  const plannedOk = agentGotoPlan();
  if (
    plannedOk === false && (using === false || agentUseShootable() === false)
  ) {
    return finish(ends("no_path", GOTO_NO_PATH), 0);
  }

  let touchTics = 0; // use: tics spent against the target without it firing
  let health = cl.stats[STAT_HEALTH];
  let face = cl.faceanimtime; // vParseDamage moves it: hurt, not megahealth wearing off
  const planned = new Float32Array(gotoGoal); // once per call: the goal the path was planned to
  let best = 0, bestK = -1, stillTics = 0; // closest yet to the waypoint, and for how long not closer
  let stuck = 0, stuckX = 0, stuckY = 0; // escalation, and where it began
  let replans = 0; // stuck replans this call: a loop of them is blocked too
  let jumpTic = -1;
  agentSteerReset();
  let gotStuck = false;
  let why = ends("timeout");
  let tics = 0;

  try {
    for (; tics < max_tics;) {
      // use: a target that is shot is shot from the first place that can
      let shooting = false;
      if (using && agentUseShootable()) {
        shooting = await agentUseAim();
        if (shooting === false && plannedOk === false) {
          why = ends("no_path", "no path from here to a shot at it");
          break;
        }
        if (
          shooting &&
          gameClientState.agent.weaponLimit() === "ammo" &&
          cl.stats[STAT_AMMO] <= 0
        ) {
          why = ends("out_of_ammo", "out of ammo (it has to be shot)");
          break;
        }
        agentHoldButton("attack", shooting);
      }

      // and one that is touched: once there, push at its centre
      const touching = using && shooting === false && agentGotoArrived();
      if (touching) gotoK = gotoCount;

      // Steer toward the current waypoint, or the goal after the last
      while (gotoK < gotoCount && agentGotoPassed(gotoK)) gotoK++;

      const final = gotoK >= gotoCount;
      const wx = final ? gotoGoal[0] : gotoPos[gotoK * 3];
      const wy = final ? gotoGoal[1] : gotoPos[gotoK * 3 + 1];
      const wz = final ? gotoGoal[2] : gotoPos[gotoK * 3 + 2];
      const flags = final ? 0 : gotoFlags[gotoK];
      const dx = wx - gotoMe[0], dy = wy - gotoMe[1], dz = wz - gotoMe[2];
      const flat = Math.hypot(dx, dy);
      if (flat > 1 && shooting === false) {
        cl.viewangles[YAW] = agentSteerYaw(Math.atan2(dy, dx) * 180 / Math.PI);
      }
      // In water, swim at it (Quake pitch is positive looking down);
      // on land, look level
      if (shooting === false) {
        cl.viewangles[PITCH] = cl.inwater ?
          Math.max(-70, Math.min(70, -Math.atan2(dz, flat) * 180 / Math.PI)) :
          0;
      }

      // Riding a plat up: stand still until it arrives
      const riding = (flags & NAV_LINK_PLAT) !== 0 && dz > 24 && flat < 48;
      agentHoldButton("forward", riding === false && shooting === false);
      // Swim links hold jump (swim up); jump links tap it on the ground
      let jump = (flags & NAV_LINK_SWIM) !== 0;
      if (jumpTic >= 0 && tics === jumpTic) jump = true;
      else if (
        (flags & NAV_LINK_JUMP) !== 0 && cl.onground && flat < 64 &&
        heldButtons.has("jump") === false
      ) jump = true;
      agentHoldButton("jump", jump && shooting === false);
      // Walking where the yaw says: not swimming, carried or standing
      const steered = riding === false && shooting === false && flat > 1 &&
        cl.inwater === false && cl.onground &&
        (flags & (NAV_LINK_PLAT | NAV_LINK_MOVER)) === 0;
      const fromX = gotoMe[0], fromY = gotoMe[1];
      const before = agentEdict(1); // the server's, as agentPlayerOrigin's
      const vx = before === null ? 0 : before.v.velocity[0] / 72;
      const vy = before === null ? 0 : before.v.velocity[1] / 72;
      const yaw = cl.viewangles[YAW];

      await agentTic();
      tics++;

      // Interrupts, before the path is touched again
      if (agentLoading() || agentMapName() !== map) {
        if (agentLoading()) await agentSettle();
        why = ends("level_changed");
        break;
      }

      const hp = cl.stats[STAT_HEALTH];
      if (hp <= 0) {
        why = ends("died");
        break;
      }
      if (cl.intermission !== 0) {
        why = ends("level_done", "level done (intermission)");
        break;
      }
      // Before the interrupts: what fired it counts even if it also hurt
      if (using && agentUseFired()) {
        why = ends("fired");
        break;
      }
      const hit = cl.faceanimtime !== face;
      face = cl.faceanimtime;
      if (stop_on_damage && hit && hp < health) {
        why = ends(
          "took_damage",
          "took damage (" + (hp - health) + " hp), stopped",
        );
        break;
      }
      health = hp;
      if (stop_on_enemy) {
        const foe = agentEnemyScan(false, targetNum, truth);
        if (foe !== 0) {
          why = ends("new_enemy", agentEnemyReason(foe, truth));
          break;
        }
      }

      agentPlayerOrigin(gotoMe);
      if (gotoAvoid.length > 0) agentGotoAvoidUpdate(); // a door opening while we walk counts
      if (targetNum > 0) {
        if (agentGotoTargetGone(targetNum, hadModel)) {
          why = ends(
            "arrived",
            "arrived (#" + targetNum + " is gone: picked up or killed)",
          );
          break;
        }
        agentGotoEntityPos(targetNum);
        // A moving target: replan once it has gone a fair way
        if (
          Math.hypot(
            gotoGoal[0] - planned[0],
            gotoGoal[1] - planned[1],
            gotoGoal[2] - planned[2],
          ) > 96
        ) {
          planned.set(gotoGoal);
          gotoFrom.set(gotoMe);
          if (agentGotoPlan() === false) {
            why = ends(
              "no_path",
              "no path to where #" + targetNum + " went",
            );
            break;
          }
        }
      }

      if (steered) {
        const mx = gotoMe[0] - fromX, my = gotoMe[1] - fromY;
        const after = agentEdict(1);
        if (before !== null && after !== null && cl.onground) {
          agentSteerLearn(
            yaw,
            vx,
            vy,
            after.v.velocity[0] / 72,
            after.v.velocity[1] / 72,
            // SV_AirMove's wish speed; a rotating remap keeps its length
            Math.min(
              Math.hypot(cl.cmd.forwardmove, cl.cmd.sidemove),
              sv_maxspeed.value,
            ) / 72,
            sv_friction.value,
            sv_accelerate.value,
          );
        }
        if (agentSteerJudge(dx / flat, dy / flat, mx, my)) {
          why = ends("remapped_movement", GOTO_REMAP_WHY);
          break;
        }
      }

      if (using) {
        if (shooting) continue; // standing still on purpose: not stuck
        if (agentGotoArrived()) {
          if (++touchTics < USE_PUSH_TICS) continue;
          why = ends("not_fired", "didn't fire" + agentUseWhyNot());
          break;
        }
        if (plannedOk === false) continue;
      } else if (agentGotoArrived()) {
        why = ends("arrived");
        break;
      }

      // Walking on a door that isn't where the map put it (open, or a
      // bridge slid away): the player fell below it
      if (
        (flags & NAV_LINK_MOVER) !== 0 && (flags & NAV_LINK_PLAT) === 0 &&
        wz - gotoMe[2] > 48
      ) {
        why = ends("blocked", agentGotoBlocked(gotoK));
        break;
      }

      // Stuck: not getting closer to the waypoint (bobbing in water or
      // sliding along a wall is not progress), unless on a plat that moves
      const d = Math.hypot(wx - gotoMe[0], wy - gotoMe[1], wz - gotoMe[2]);
      if (
        gotoK !== bestK || d < best - GOTO_STUCK_DIST ||
        (riding && agentLiftMoving(gotoK))
      ) {
        if (gotoK !== bestK || d < best) best = d;
        bestK = gotoK;
        stillTics = 0;
        // Got clear of where it stuck: start the escalation over
        if (
          stuck > 0 &&
          Math.hypot(gotoMe[0] - stuckX, gotoMe[1] - stuckY) > 64
        ) stuck = 0;
      } else if (
        ++stillTics >=
          GOTO_STUCK_TICS +
            ((flags & (NAV_LINK_DOOR | NAV_LINK_PLAT | NAV_LINK_MOVER)) !== 0 &&
                stuck === 0 ?
              GOTO_DOOR_WAIT :
              0)
      ) {
        stillTics = 0;
        if (stuck++ === 0) {
          stuckX = gotoMe[0];
          stuckY = gotoMe[1];
        }
        if (stuck === 1) {
          jumpTic = tics; // hop: a lip or a step the walk caught on
        } else if (stuck === 2 && ++replans <= 3) {
          agentSteerRelearn();
          gotoFrom.set(gotoMe);
          // The plan replaces gotoK's link. Under a lift that is up there may
          // be no other path, and then the lift is what blocks
          const lift = riding ? agentGotoLinkEnt(gotoK) : -1;
          if (agentGotoPlan() === false) {
            if (lift < 0) {
              why = ends("no_path", GOTO_NO_PATH);
            } else {
              why = ends("blocked", agentGotoBlockedBy(lift, agentGotoAt()));
              gotStuck = true;
            }
            break;
          }
        } else {
          why = ends(
            "blocked",
            agentGotoBlocked(Math.min(gotoK, gotoCount - 1)),
          );
          gotStuck = true;
          break;
        }
      }
    }
  } finally {
    agentReleaseButtons();
  }

  // Remapped keys often end against a wall before they are off for long
  if ((gotStuck || why.ended === "timeout") && agentSteerFailed()) {
    why = ends("remapped_movement", GOTO_REMAP_WHY);
  }
  return finish(why, tics);
}

// USE
//
// Quake has no use key: a button or a door fires when the player touches it, or
// is shot when it takes damage. This does that through agentGoto's walk and the
// client's own attack button, with the server's edicts to tell which and when.

const USE_PUSH_TICS = 72; // against it this long without firing: it won't
const USE_REACH = 512; // how far agentUse looks for a target of its own
const USE_FACING = 45; // degrees from the view that count as faced
const USE_AXE_REACH = 64; // the axe's trace, from the eye

// id's QuakeC renames a door to "door" as it spawns, secret doors included
const USE_CLASSES = new Set([
  "func_button",
  "door",
  "func_door",
  "func_door_secret",
]);
let useNum = 0; // the edict agentUse is working on, 0 for a plain goto
const useOrigin = new Float32Array(3); // where it was
let useFrame = 0;
const useEye = new Float32Array(3);
const useAt = new Float32Array(3);
const useEnd = new Float32Array(3);

// A button or door's edict, or null
function agentUseEdict(num: number): AgentServerEdict | null {
  const ed = agentEdict(num);
  return ed !== null && USE_CLASSES.has(ed.v.classname) ? ed : null;
}
function agentUseKind(ed: AgentServerEdict): string {
  return ed.v.classname === "func_button" ? "button" : "door";
}
function agentUseMoving(ed: AgentServerEdict): boolean {
  return ed.v.velocity[0] !== 0 || ed.v.velocity[1] !== 0 ||
    ed.v.velocity[2] !== 0;
}

// A pressed button shows its other texture frame (button_wait)
function agentUsePressed(ed: AgentServerEdict): boolean {
  return ed.v.classname === "func_button" && ed.v.frame !== 0;
}

// It has started to move, or shows pressed, since agentUse began
function agentUseFired(): boolean {
  const ed = agentUseEdict(useNum);
  if (ed === null) return true; // removed: what it did, it did
  return agentUseMoving(ed) || ed.v.frame !== useFrame ||
    ed.v.origin[0] !== useOrigin[0] || ed.v.origin[1] !== useOrigin[1] ||
    ed.v.origin[2] !== useOrigin[2];
}
function agentUseShootable(): boolean {
  const ed = agentUseEdict(useNum);
  return ed !== null && ed.v.takedamage !== 0;
}

// Whether a line from the eye to the middle of ed's box (useAt) hits it, edict
// `num`, first; useEnd is where it ends
async function agentUseInLine(
  num: number,
  ed: AgentServerEdict,
): Promise<boolean> {
  agentPlayerOrigin(useEye);
  useEye[2] += 22; // DEFAULT_VIEWHEIGHT
  for (let k = 0; k < 3; k++) {
    useAt[k] = (ed.v.absmin[k] + ed.v.absmax[k]) / 2;
  }
  const trace = await agentUseTrace(useEye, useAt);
  useEnd.set(trace.endpos);
  return trace.ent === num;
}

// Points the view at the target if a shot from here would hit it
async function agentUseAim(): Promise<boolean> {
  const ed = agentUseEdict(useNum);
  if (ed === null || await agentUseInLine(useNum, ed) === false) {
    return false;
  }
  if (
    gameClientState.agent.weaponLimit() === "melee" &&
    Math.hypot(
        useEnd[0] - useEye[0],
        useEnd[1] - useEye[1],
        useEnd[2] - useEye[2],
      ) > USE_AXE_REACH
  ) return false;
  aimAt.set(useAt);
  agentAimView();
  return true;
}

// The walk graph's record of the target, or null
function agentUseRecord(num: number): NavOpenable | null {
  const g = agentNav();
  if (g === null) return null;
  for (const rec of g.ents) {
    if ("opens" in rec && agentGraphEntEdict(rec) === num) return rec;
  }
  return null;
}
function agentUseWhyNot(): string {
  const rec = agentUseRecord(useNum);
  const how = rec !== null && rec.opens !== "touch" ? agentOpensText(rec) : "";
  return how !== "" ? how : " (it may be open already)";
}

// The button or door to use when none is named: the nearest one faced and in
// line of sight, else the nearest in reach
async function agentUsePick(): Promise<number> {
  const me = agentEdict(1)!; // a local game has its player
  let near = 0, nearDist = USE_REACH;
  let faced = 0, facedDist = USE_REACH;
  for (let i = 1; i < agentEdictCount(); i++) {
    const ed = agentUseEdict(i);
    if (ed === null || agentUseMoving(ed) || agentUsePressed(ed)) continue;
    let d2 = 0;
    for (let k = 0; k < 3; k++) {
      const d = Math.max(
        ed.v.absmin[k] - me.v.origin[k],
        me.v.origin[k] - ed.v.absmax[k],
        0,
      );
      d2 += d * d;
    }
    const dist = Math.sqrt(d2);
    if (dist < nearDist) {
      near = i;
      nearDist = dist;
    }
    if (dist >= facedDist || await agentUseInLine(i, ed) === false) {
      continue;
    }
    const yaw = Math.atan2(useAt[1] - useEye[1], useAt[0] - useEye[0]) *
      180 / Math.PI;
    const off = agentAngleDiff(yaw - cl.viewangles[YAW]);
    if (Math.abs(off) <= USE_FACING) {
      faced = i;
      facedDist = dist;
    }
  }
  return faced !== 0 ? faced : near;
}

/**
 * Presses a button or opens a door (lockstep, with this game's own server).
 * target is its #id; without one, the nearest button or door you face, else the
 * nearest within USE_REACH. Walks to it as goto does and pushes against it, or,
 * when it takes damage, shoots it from the first place that can. The first line
 * says how it ended: fired (it started to move), already pressed, already
 * moving, didn't fire (and what opens it), out of ammo, or one of goto's other
 * endings. opts are goto's.
 */
export function agentUse(
  target: number | null = null,
  opts: AgentGotoOpts = {},
): Promise<string> {
  return agentSerial(() => agentUseNow(target, opts));
}
async function agentUseNow(target: number | null, opts: AgentGotoOpts) {
  agentRequireLockstep("use");
  if (agentLoading()) await agentSettle();
  if (agentReady() === false) throw new Error("use" + AGENT_NO_GAME);
  if (agentServerActive() === false) {
    throw new Error("use: needs this game's own server (goto, then step)");
  }

  const num = target ?? await agentUsePick();
  if (target === null && num === 0) {
    throw new Error(
      "use: no button or door within " + USE_REACH +
        " units (give an #id from observe)",
    );
  }
  const ed = Number.isInteger(num) && num > 0 ? agentUseEdict(num) : null;
  if (ed === null) throw new Error("use: #" + num + " is not a button or door");

  const done = (why: Ending) =>
    agentFinish("use", "#" + num, why, 0, opts, agentUseKind(ed));
  if (agentUsePressed(ed)) return done(ends("already_pressed"));
  if (agentUseMoving(ed)) return done(ends("already_moving"));
  // A door only a button or trigger opens: walking into it does nothing
  const rec = agentUseRecord(num);
  if (rec !== null && rec.opens === "trigger" && ed.v.takedamage === 0) {
    return done(
      ends("needs_trigger", "doesn't open by touch" + agentOpensText(rec)),
    );
  }

  useNum = num;
  useOrigin.set(ed.v.origin);
  useFrame = ed.v.frame;
  try {
    return await agentGotoNow(num, opts);
  } finally {
    useNum = 0;
  }
}

// NEW-ENEMY INTERRUPT

const enemyEye = new Float32Array(3);
const enemyAt = new Float32Array(3);
const enemyBestAt = new Float32Array(3); // centre of agentEnemyScan's result
let enemyNew = 0; // how many the last agentEnemyScan announced
function agentIsMonsterModel(ent: Entity): boolean {
  const name = ent.model!.name; // callers skip entities with no model
  let is = enemyModel.get(name);
  if (is === undefined) {
    const kind = agentModelKind(ent);
    is = kind !== null &&
      gameClientState.agent.monsterKinds.has(kind);
    enemyModel.set(name, is);
  }
  return is;
}

/**
 * Scans for live monsters in sight (in the client's latest update, with no
 * world or brush entity between your eye and their centre) that no macro has
 * announced yet, and marks them announced (enemyNew counts them). Returns
 * the nearest such id, or 0.
 * With markOnly, just marks the ones in sight (a macro's start). skip is an
 * entity never reported (the macro's own target), or 0. With a local server
 * and truth, corpses are skipped; without one a corpse looks like a monster.
 */
function agentEnemyScan(
  markOnly: boolean,
  skip: number,
  truth: boolean,
): number {
  const me = clEntities[cl.playerentity];
  if (me === undefined || me === null) return 0;
  enemyEye[0] = me.origin[0];
  enemyEye[1] = me.origin[1];
  enemyEye[2] = me.origin[2] + 22; // DEFAULT_VIEWHEIGHT, as agentEntities
  const useTruth = truth && agentServerActive();
  let best = 0, bestD = Infinity;
  enemyNew = 0;
  const n = Math.min(cl.numEntities, MAX_EDICTS);
  for (let i = 1; i < n; i++) {
    if (i === cl.playerentity || i === skip || enemyKnown[i] !== 0) continue;
    const ent = clEntities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue; // not in view
    if (agentIsMonsterModel(ent) === false) continue;
    if (useTruth) {
      const ed = agentEdict(i);
      if (ed !== null && ed.v.health <= 0) continue; // corpse
    }
    const m = ent.model;
    for (let k = 0; k < 3; k++) {
      enemyAt[k] = ent.origin[k] + (m.mins[k] + m.maxs[k]) / 2;
    }
    if (agentLineOfSight(enemyEye, enemyAt) === false) continue;
    if (agentBrushBlocks(enemyEye, enemyAt, useTruth)) continue;
    enemyKnown[i] = 1;
    if (markOnly) continue;
    enemyNew++;
    const d = Math.hypot(
      enemyAt[0] - enemyEye[0],
      enemyAt[1] - enemyEye[1],
      enemyAt[2] - enemyEye[2],
    );
    if (d < bestD) {
      bestD = d;
      best = i;
      enemyBestAt.set(enemyAt);
    }
  }
  return best;
}

// The first line's reason for a new-enemy stop: the entity line of #num
function agentEnemyReason(num: number, truth: boolean): string {
  losStart.set(enemyEye); // agentDescribe measures from losStart
  const ed = truth && agentServerActive() ? agentEdict(num) : null;
  const hp = ed !== null && (ed.v.flags & FL_MONSTER) !== 0 ?
    Math.round(ed.v.health) :
    null;
  return "new enemy " +
    agentEntityLine(
      agentDescribe(
        num,
        agentModelKind(clEntities[num]),
        enemyBestAt,
        hp,
        true,
      ),
    ) +
    (enemyNew > 1 ? " (+" + (enemyNew - 1) + " more)" : "") +
    ", stopped";
}

// TURN_TO AND ATTACK

const ATTACK_LOST_TICS = 36; // out of sight this long ends an attack
const ATTACK_AXE_REACH = 80; // the axe's trace is 64 units from the eye
const aimEye = new Float32Array(3);
const aimAt = new Float32Array(3);

// The centre of entity num as the client sees it (aimAt); false if the
// client has no model for it
function agentAimPoint(num: number): boolean {
  const ent = clEntities[num];
  if (ent === undefined || ent === null || ent.model === null) return false;
  // origin plus the middle of the model's bounds (a brush entity's too)
  const m = ent.model;
  for (let k = 0; k < 3; k++) {
    aimAt[k] = ent.origin[k] + (m.mins[k] + m.maxs[k]) / 2;
  }
  return true;
}

// Points the view at aimAt from the eye; returns the distance
function agentAimView() {
  agentPlayerOrigin(aimEye);
  aimEye[2] += 22; // DEFAULT_VIEWHEIGHT, as agentEntities
  const dx = aimAt[0] - aimEye[0];
  const dy = aimAt[1] - aimEye[1];
  const dz = aimAt[2] - aimEye[2];
  const flat = Math.hypot(dx, dy);
  if (flat > 0.5) {
    cl.viewangles[YAW] = agentAngleMod(Math.atan2(dy, dx) * 180 / Math.PI);
  }
  // Quake pitch is positive looking down
  cl.viewangles[PITCH] = -Math.atan2(dz, flat) * 180 / Math.PI;
  clClampPitch();
  return Math.hypot(flat, dz);
}

/**
 * Faces entity #id (yaw and pitch at its centre) or { yaw } (absolute), at once,
 * and returns the observation without advancing the game: the new view goes
 * to the server with the next step. Look changes in this API are immediate
 * (step's yaw and face too), so there is nothing to close a loop on.
 */
export function agentTurnTo(
  target: number | { yaw: number },
  opts: AgentObserveOpts = {},
): string {
  if (agentReady() === false) throw new Error("turn_to" + AGENT_NO_GAME);
  let label;
  if (typeof target === "number" && Number.isInteger(target) && target > 0) {
    if (agentAimPoint(target) === false) {
      throw new Error("turn_to: no entity #" + target);
    }
    agentAimView();
    label = "#" + target;
  } else if (
    target !== null && typeof target === "object" &&
    typeof target.yaw === "number" && Number.isFinite(target.yaw)
  ) {
    cl.viewangles[YAW] = agentAngleMod(target.yaw);
    cl.viewangles[PITCH] = 0;
    label = "yaw " + Math.round(cl.viewangles[YAW]);
  } else {
    throw new Error("turn_to: target must be an entity id (#N) or { yaw }");
  }
  const reason = "yaw " + Math.round(cl.viewangles[YAW]) + " pitch " +
    Math.round(cl.viewangles[PITCH]);
  agentReportOutcome("turn_to", label, ends("facing", reason), 0, opts);
  return "turn_to " + label + ": " + reason + "\n" + agentObserve(opts);
}

/**
 * Aims at entity #id every tic and fires while it is in sight, until it dies
 * or one of the other endings (lockstep only). The first line of the result
 * says how it ended: killed, gone, out of sight, out of ammo, out of reach
 * (axe), new enemy (another monster came into sight), died, level changed,
 * level done, or timeout. opts: { max_tics (10 s), stop_on_enemy (true), ents,
 * map }. With a local server "killed" reads the monster's
 * health; without one, an entity that leaves the client's updates is
 * "gone". It doesn't move: goto first, or step between attacks.
 */
export function agentAttack(
  target: number,
  opts: AgentAttackOpts = {},
): Promise<string> {
  return agentSerial(() => agentAttackNow(target, opts));
}
async function agentAttackNow(target: number, opts: AgentAttackOpts) {
  agentRequireLockstep("attack");
  if (agentLoading()) await agentSettle();
  if (agentReady() === false) throw new Error("attack" + AGENT_NO_GAME);
  if (Number.isInteger(target) === false || target <= 0) {
    throw new Error("attack: target must be an entity id (#N)");
  }
  if (target === cl.playerentity || agentAimPoint(target) === false) {
    throw new Error("attack: no entity #" + target);
  }

  const max_tics = Math.max(
    1,
    Math.min(
      ATTACK_MAX_TICS,
      Math.floor(Number(opts.max_tics ?? ATTACK_DEFAULT_TICS) || 0),
    ),
  );
  const map = agentMapName();
  const stop_on_enemy = opts.stop_on_enemy !== false;
  const truth = opts.truth !== false;
  if (stop_on_enemy) agentEnemyScan(true, target, truth);
  const finish = (why: Ending, tics: number) =>
    agentFinish("attack", "#" + target, why, tics, opts);

  let why = ends("timeout");
  let tics = 0;
  let unseen = 0;

  try {
    for (; tics < max_tics;) {
      // Server truth: dead (health gone, or the edict freed or gibbed)
      if (agentServerActive()) {
        const ed = agentEdict(target);
        if (
          ed === null || ed.v.model === "" ||
          ((ed.v.flags & FL_MONSTER) !== 0 && ed.v.health <= 0)
        ) {
          why = ends("killed");
          break;
        }
      }
      // After the kill check, so a killing shot reads "killed"
      if (stop_on_enemy && tics > 0) {
        const foe = agentEnemyScan(false, target, truth);
        if (foe !== 0) {
          why = ends("new_enemy", agentEnemyReason(foe, truth));
          break;
        }
      }
      const ent = clEntities[target];
      if (
        ent === undefined || ent === null || ent.model === null ||
        ent.msgtime !== cl.mtime[0]
      ) {
        if (++unseen > ATTACK_LOST_TICS) {
          why = ends("gone", "gone (not in view)");
          break;
        }
        agentHoldButton("attack", false);
      } else {
        agentAimPoint(target);
        const dist = agentAimView();
        const visible = agentLineOfSight(aimEye, aimAt);
        unseen = visible ? 0 : unseen + 1;
        if (unseen > ATTACK_LOST_TICS) {
          why = ends("out_of_sight");
          break;
        }

        if (gameClientState.agent.weaponLimit() === "melee") {
          if (dist > ATTACK_AXE_REACH) {
            why = ends(
              "out_of_reach",
              "out of reach (axe only: get within " + ATTACK_AXE_REACH +
                " units)",
            );
            break;
          }
        } else if (cl.stats[STAT_AMMO] <= 0) {
          why = ends("out_of_ammo");
          break;
        }
        agentHoldButton("attack", visible);
      }

      await agentTic();
      tics++;

      if (agentLoading() || agentMapName() !== map) {
        if (agentLoading()) await agentSettle();
        why = ends("level_changed");
        break;
      }
      if (cl.stats[STAT_HEALTH] <= 0) {
        why = ends("died");
        break;
      }
      if (cl.intermission !== 0) {
        why = ends("level_done", "level done (intermission)");
        break;
      }
    }
  } finally {
    agentReleaseButtons();
  }

  return finish(why, tics);
}
const AGENT_LOAD_CMDS =
  /(^|[\s;])(map|changelevel|restart|load|connect|reconnect)(\s|;|$)/i;

// True if console text starts a map load or connection
export function agentStartsLoad(text: string): boolean {
  return AGENT_LOAD_CMDS.test(text);
}

/**
 * Runs console text (e.g. 'map e1m2' or 'god'), lets it take effect, and
 * returns the console lines it printed.
 */
export function agentCommand(text: unknown): Promise<string> {
  return agentSerial(() => agentCommandNow(text));
}
async function agentCommandNow(input: unknown): Promise<string> {
  if (agentStore.mode === "off") agentAttach("realtime");
  const said = agentStore.said = agentEventsSince(agentStore.eventRead);
  try {
    return await agentCommandRun(input, said);
  } finally {
    agentStore.said = null;
  }
}
// lines: the unread events, to which the command's own are added as they come
async function agentCommandRun(
  input: unknown,
  lines: string[],
): Promise<string> {
  const text = String(input);
  if (agentStore.mode === "lockstep") agentCheckRemote();
  localServerOnlyRan.clear();
  const unsent = cls.message.cursize; // what was queued before this command
  cbufAddText(text + "\n");
  // Run it now in both modes: in realtime, leaving it to the next frame
  // returned before it had run
  cbufExecute();
  agentNoteOwnRate(unsent);
  const worker = localServerLink();
  // lockstep: asked ahead of the tic, which then brings the answer
  const ran = agentStore.mode === "lockstep" ? worker?.ran() : undefined;
  let answered = true; // false once a wait for the server gives up
  if (agentReady()) {
    const forwarded = agentForwarding();
    // One frame lets it take effect (an impulse rides on the next move)
    if (agentStore.mode === "lockstep") await agentTic();
    else {
      const frame = hostTiming.hostFramecount;
      await agentWaitFor(() => hostTiming.hostFramecount !== frame, 1000);
    }
    if (forwarded) answered = await agentWaitReply();
  }

  // Map loads fetch files before the server spawns: let those settle
  // (without tics) until the load shows, then run it to signon
  if (agentStartsLoad(text)) {
    // A Worker runs a forwarded command at its next tick: without one the
    // wait below would time out
    if (
      agentStore.mode === "lockstep" && agentServerWorker() !== null &&
      agentLoading() === false
    ) await agentTic();
    const start = performance.now();
    while (agentLoading() === false && performance.now() - start < 2000) {
      await agentYield();
    }
  }

  await agentSettle();
  if (worker !== null && !await agentWaitWorker(ran ?? worker.ran())) {
    answered = false;
  }
  // The unread events are in lines too: mark them read, so the next
  // observation doesn't repeat them
  agentStore.eventRead = agentStore.eventSeq;
  // said to the caller only: the console prints nothing of the agent's
  if (answered === false) lines.push(AGENT_NO_REPLY);
  // edict and its kin print nothing without one, which reads as no such edict
  if (localServer().active === false) {
    for (const name of localServerOnlyRan) {
      lines.push(name + ": needs a local server");
    }
  }
  return lines.join("\n");
}

// The connection agentRateAsked's questions went over
let rateConnection: typeof cls.netcon = null;

// A `rate` with no argument as cls.message carries it, which the server answers
// with its rate
const AGENT_ASKS_RATE = new RegExp(
  String.fromCharCode(clc_stringcmd) + '"?rate"?\\s*\\0',
  "gi",
);
const _latin1 = new TextDecoder("latin1");

// The command's own `rate` (cmd rate) is answered ahead of cmd's question,
// maybe before cmd gets to ask that: note it as soon as it is queued
function agentNoteOwnRate(from: number) {
  // the questions of an earlier connection get no answer
  if (cls.netcon !== rateConnection) agentRateAsked.length = 0;
  rateConnection = cls.netcon;
  if (localServer().active || agentReady() === false) return;
  const queued = _latin1.decode(
    cls.message.data.subarray(from, cls.message.cursize),
  );
  const own = queued.match(AGENT_ASKS_RATE)?.length ?? 0;
  for (let i = 0; i < own; i++) agentRateAsked.push(false);
}

const AGENT_NO_REPLY =
  "agent: no answer from the server yet; its reply may come with the next call";

// A server in its Worker runs what the page posted (edict) on a later frame
// of its own, and its prints are messages that arrive after that. Lockstep
// runs tics only if none has run it yet (no map, a room's own clock). False
// if the Worker never got to it.
async function agentWaitWorker(ran: Promise<void>): Promise<boolean> {
  let done = false;
  ran.then(() => done = true);
  await null; // so that an answer already in counts: no tic for it
  if (!await agentWaitFor(() => done)) return false;
  if (agentStore.mode === "lockstep") return true;
  // the client reads the server's messages (god's reply) in a later frame
  const frame = hostTiming.hostFramecount;
  await agentWaitFor(() => hostTiming.hostFramecount !== frame, 1000);
  return true;
}

// True while console text forwarded to the server (god, give, kill) is
// still on its way: queued in cls.message, or sent and not yet read (the
// loopback) or acknowledged (a remote server)
function agentForwarding() {
  if (cls.demoplayback === true || cls.netcon === null) return false;
  return cls.message.cursize > 0 || netCanSendMessage(cls.netcon) === false;
}

// Commands the server runs print their reply over the connection. The
// reliable message waits a frame behind the frame's move (the server reads
// queued messages only up to an unreliable one, as in C), so a local server
// replies in the frame after the one that sends it; the client reads the
// reply at the end of that frame. The server runs a move as it reads it
// (client_move.ts svRunCmd), so the player's QuakeC (PlayerPostThink's weapon
// switch, say) sees the command with the next move: one more frame. A server
// the agent has no link to gets two more, for its ack. Lockstep runs the
// frames; realtime waits for them. False if the server never answered.
async function agentWaitReply(): Promise<boolean> {
  if (!await agentWaitFor(() => agentForwarding() === false)) return false;
  if (!localServer().active) return await agentWaitRemote();
  const frames = agentServerActive() ? 1 : 3;
  const frame = hostTiming.hostFramecount;
  await agentWaitFor(
    () => hostTiming.hostFramecount - frame >= frames,
    1000,
  );
  return true;
}

// A remote server is any time away, and over WebRTC moves and their
// acknowledgements (svc_moveack) go unordered, so they can pass a command or
// its print. So send `rate` after the command on the reliable channel: the
// server answers there, behind the command's print. Its `Current rate is N`
// shows in the player's console, and a mod's SV_ParseClientCommand can swallow
// it. Then wait for the server to acknowledge a move sent after that, so that
// the game state has the command's effect too.
async function agentWaitRemote(): Promise<boolean> {
  if (agentReady() === false) return true;
  agentRateAsked.push(true);
  msgWriteByte(cls.message, clc_stringcmd);
  msgWriteString(cls.message, "rate");
  const sent = clGetOutgoingSequence();
  // a new level or connection starts the moves again
  const gone = () => clGetOutgoingSequence() < sent || agentReady() === false;
  // Answers come in order, so those a call gave up on come first: they stay
  // asked until they are in, or a new level or connection drops them
  const replied = await agentWaitFor(() =>
    gone() || agentRateAsked.length === 0
  );
  if (replied === false) return false;
  const mark = clGetOutgoingSequence(); // the next move to be sent
  return await agentWaitFor(() => gone() || clGetIncomingSequence() >= mark);
}

/**
 * Starts a single-player map at a skill (0 easy to 3 nightmare). hostMapF
 * closes the console and menu, as in C. With listen (?listen beside ?map=)
 * the game keeps the maxplayers, deathmatch and coop it has, as
 * `-listen <n> +map` does. observe is the options of the observation it
 * returns (agentObserve's).
 */
export function agentNewGame(
  map = "start",
  skill = 1,
  listen = false,
  observe: AgentObserveOpts & { format?: "text" } = {},
): Promise<string> {
  return agentSerial(() => agentNewGameNow(map, skill, listen, observe));
}
async function agentNewGameNow(
  map: string,
  skill: number,
  listen: boolean,
  observe: AgentObserveOpts & { format?: "text" },
) {
  if (/^[A-Za-z0-9_]+$/.test(map) === false) throw new Error("bad map name");
  skill = Math.max(0, Math.min(3, Math.floor(Number(skill) || 0)));
  if (agentStore.mode === "off") agentAttach("realtime");
  // A missing map leaves the running game alone (and fails at once, not
  // after the load timeout)
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    return 'no map "' + map + '"\n' + agentObserve(observe);
  }
  agentReleaseButtons(); // a held step's buttons don't carry into the new game
  const first = Math.min(agentStore.eventSeq, agentStore.eventRead);
  // Disconnect first, so the level counts as loaded only once the new one is
  // (the same map reloaded keeps its cached world model)
  cmdExecuteString("disconnect", srcCommand);
  const single = listen ? "" : "maxplayers 1\ndeathmatch 0\ncoop 0\n";
  await agentCommandNow("skill " + skill + "\n" + single + "map " + map);
  const ok = await agentWaitFor(() =>
    agentReady() && agentMapName() === map.toLowerCase()
  );
  agentStore.eventRead = first; // the load's events (level, intro text) come with the observation
  if (ok === false) {
    const why = "failed to load " + map;
    agentReportOutcome("start", map, ends("load_failed", why), 0, observe);
    return why + "\n" + agentObserve(observe);
  }
  return agentObserve(observe);
}

/**
 * Presses and releases one key, for menus and the console: a name from
 * AGENT_KEYS or a single character.
 */
export function agentKey(name: string, count: number = 1): string {
  if (agentStore.mode === "off") agentAttach("realtime");
  let k;
  if (Object.hasOwn(AGENT_KEYS, name)) k = AGENT_KEYS[name];
  else if (typeof name === "string" && name.length === 1) {
    k = name.toLowerCase().charCodeAt(0);
  } else {throw new Error(
      'unknown key "' + name + '" (expected one character or ' +
        Object.keys(AGENT_KEYS).join(", ") + ")",
    );}

  count = Math.max(1, Math.min(64, Math.floor(Number(count) || 1)));
  for (let i = 0; i < count; i++) {
    keyEvent(k, true);
    keyEvent(k, false);
  }

  return agentUIText();
}

/**
 * Moves the menu cursor to a row and presses enter: the row with that id
 * (agentMenu), else that label, else the first whose label contains it. Only
 * menus with rows (mMenuRows). Throws without pressing enter on a row the
 * cursor can't reach (a status line, a heading, a menu with no cursor row),
 * with the cursor put back where it was.
 */
export function agentMenuSelect(label: unknown): string {
  const open = agentMenu();
  if (open === null) {
    throw new Error("no labelled menu is open (" + agentUIText() + ")");
  }
  // the next key would be bound, the arrows included
  if (agentMenuState().grab) {
    throw new Error("the menu is waiting for a key to bind (escape cancels)");
  }
  const rows = open.rows;
  const want = String(label).toLowerCase();
  let target = rows.findIndex((r) => r.id.toLowerCase() === want);
  if (target < 0) {
    target = rows.findIndex((r) => r.label.toLowerCase() === want);
  }
  if (target < 0) {
    target = rows.findIndex((r) => r.label.toLowerCase().includes(want));
  }
  if (target < 0) {
    throw new Error(
      'no item "' + label + '" in ' + rows.map((r) => r.label).join(", "),
    );
  }

  // Some rows are only read (a status line, a heading, the credits), and
  // some menus have no cursor row: press enter only on the row asked for
  const unreachable = () =>
    new Error(
      "the cursor can't reach \"" + rows[target].label + '" (' +
        agentUIText() + ")",
    );
  if (agentMenuState().cursor < 0) throw unreachable();
  let downs = 0;
  while (downs < rows.length && agentMenuState().cursor !== target) {
    keyEvent(K_DOWNARROW, true);
    keyEvent(K_DOWNARROW, false);
    downs++;
  }
  if (agentMenuState().cursor !== target) {
    // put the cursor back where it was: the menus' up undoes their down
    for (let i = 0; i < downs; i++) {
      keyEvent(K_UPARROW, true);
      keyEvent(K_UPARROW, false);
    }
    throw unreachable();
  }

  keyEvent(K_ENTER, true);
  keyEvent(K_ENTER, false);
  return agentUIText();
}
