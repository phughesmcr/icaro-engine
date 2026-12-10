// Origin: Icaro
// Icaro Engine: agent interface, navigation and macros
// Web-only: goto, use, attack and the other macros. They
// walk the graph of nav.ts.

import {
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
} from "./agent_limits.ts";
import { cl, clEntities, cls } from "../client/client.ts";
import {
  type Entity,
  MAX_EDICTS,
  PITCH,
  SOLID_BSP,
  STAT_AMMO,
  STAT_HEALTH,
  YAW,
} from "../common/engine_defs.ts";
import { game_client_state } from "../game/game_client.ts";
import { cbufAddText, cbufExecute, cmdExecuteString } from "../console/cmd.ts";
import { srcCommand } from "../console/cmd_state.ts";
import { NET_CanSendMessage } from "../net/net_main.ts";
import { keyEvent } from "../keys/keys.ts";
import { K_DOWNARROW, K_ENTER } from "../../platform/ports/input_port.ts";
import { FL_MONSTER, sv } from "../server/server.ts";
import { type Edict, prGetString } from "../progs/progs.ts";
import { MOVE_NORMAL, svMoveInto, Trace } from "../server/world.ts";
import { clClampPitch } from "../client/cl_input.ts";
import { COM_EnsureFile } from "../pak/pak.ts";
import {
  Nav_FindPath,
  NAV_LINK_DOOR,
  NAV_LINK_JUMP,
  NAV_LINK_MOVER,
  NAV_LINK_PLAT,
  NAV_LINK_SWIM,
  type NavEnt,
} from "./nav.ts";
import { host_timing } from "../host/host_state.ts";
import type { Vec3Read } from "../common/mathlib.ts";
import {
  AGENT_BUTTONS,
  AGENT_KEYS,
  Agent_MapName,
  agent_state,
  type AgentAttackOpts,
  type AgentGotoOpts,
  type AgentObserveOpts,
  type AgentXYZ,
  BRUSH_KINDS,
  TRIGGER_KINDS,
} from "./agent_core.ts";
import {
  Agent_Nav,
  enemy_known,
  enemy_model,
  goto_avoid,
  GOTO_AVOID_COST,
  goto_avoid_links,
} from "./agent_nav_graph.ts";
import {
  Agent_AngleMod,
  Agent_Attach,
  AGENT_KEYNUM,
  Agent_Loading,
  Agent_Ready,
  Agent_ReleaseButtons,
  Agent_Serial,
  Agent_Settle,
  Agent_Tic,
  Agent_WaitFor,
  Agent_Yield,
  held_buttons,
} from "./agent_clock.ts";
import {
  Agent_Describe,
  Agent_Edict,
  Agent_EntityLine,
  Agent_LineOfSight,
  Agent_Menu,
  Agent_MenuState,
  Agent_ModelKind,
  Agent_UIText,
  los_start,
} from "./agent_text.ts";
import { Agent_EventsSince, Agent_Observe } from "./agent_observe.ts";

// NAVIGATION AND MACROS

const GOTO_RADIUS = 20; // a waypoint counts as reached within this, flat
const GOTO_STUCK_TICS = 36; // no progress for this long is stuck
const GOTO_STUCK_DIST = 8;
const GOTO_DOOR_WAIT = 108; // extra patience on door and plat links

// Path being followed (Golden Rule #4: grown, never shrunk)
let goto_pos = new Float32Array(0);
let goto_flags = new Uint16Array(0);
let goto_node = new Int32Array(0);
let goto_count = 0;
let goto_k = 0; // waypoint being walked to
const goto_goal = new Float32Array(3);
const goto_from = new Float32Array(3);
const goto_me = new Float32Array(3);
const goto_mins = new Float32Array(3);
const goto_maxs = new Float32Array(3);
let goto_hasbox = false;

// Holds or releases one agent button, issuing the command only on a change
function Agent_HoldButton(name: string, on: boolean) {
  if (held_buttons.has(name) === on) return;
  cmdExecuteString(
    (on ? "+" : "-") + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
    srcCommand,
  );
  if (on) held_buttons.add(name);
  else held_buttons.delete(name);
}

// The player's origin: the server's when it is local (the client's copy
// lags a frame), else the client entity's
function Agent_PlayerOrigin(out: Float32Array) {
  const ed = Agent_Edict(1);
  const src = ed !== null && sv.active === true && cl.viewentity === 1 ?
    ed.v.origin :
    clEntities[cl.viewentity].origin;
  out[0] = src[0];
  out[1] = src[1];
  out[2] = src[2];
}

/**
 * Sets goto_goal (and goto_mins/maxs for a brush or trigger) from an entity
 * number or a point. Returns a short label, or throws.
 */
function Agent_GotoTarget(
  target: number | number[] | Float32Array | AgentXYZ,
): string {
  goto_hasbox = false;
  const list = Array.isArray(target) || ArrayBuffer.isView(target);
  if (list || (target !== null && typeof target === "object")) {
    const v = list ? Array.from(target) : [target.x, target.y, target.z];
    if (
      v.length !== 3 ||
      v.every((x) => typeof x === "number" && Number.isFinite(x)) === false
    ) {
      throw new Error("goto: a point is [ x, y, z ] (or { x, y, z })");
    }
    goto_goal[0] = v[0];
    goto_goal[1] = v[1];
    goto_goal[2] = v[2];
    return Math.round(v[0]) + "," + Math.round(v[1]) + "," + Math.round(v[2]);
  }

  if (Number.isInteger(target) === false || target <= 0) {
    throw new Error("goto: target must be an entity id (#N) or [ x, y, z ]");
  }
  if (Agent_GotoEntityPos(target) === false) {
    throw new Error("goto: no entity #" + target);
  }
  return "#" + target;
}

// Updates goto_goal from entity num; false if it is gone
function Agent_GotoEntityPos(num: number): boolean {
  const ed = Agent_Edict(num);
  if (ed !== null) {
    const model = prGetString(ed.v.model);
    if (model === "" || model.charCodeAt(0) === 42) {
      // A brush entity or a trigger (InitTrigger clears the model):
      // aim at its centre, arrive on touching its box
      for (let k = 0; k < 3; k++) {
        goto_mins[k] = ed.v.absmin[k];
        goto_maxs[k] = ed.v.absmax[k];
        goto_goal[k] = (ed.v.absmin[k] + ed.v.absmax[k]) / 2;
      }

      goto_hasbox = goto_maxs[0] > goto_mins[0];
      return goto_hasbox === true || model !== "";
    }

    goto_goal[0] = ed.v.origin[0];
    goto_goal[1] = ed.v.origin[1];
    goto_goal[2] = ed.v.origin[2];
    return true;
  }

  if (sv.active === true) return false;
  const ent = clEntities[num];
  if (ent === undefined || ent === null || ent.model === null) return false;
  goto_goal[0] = ent.origin[0];
  goto_goal[1] = ent.origin[1];
  goto_goal[2] = ent.origin[2];
  return true;
}

// An item picked up (or a monster gibbed) frees its edict or clears its model
// (a trigger has no model to lose, so only targets that had one count)
function Agent_GotoTargetGone(num: number, had_model: boolean): boolean {
  if (num <= 0 || sv.active !== true) return false;
  const ed = Agent_Edict(num);
  return ed === null || (had_model && prGetString(ed.v.model) === "");
}
function Agent_GotoArrived() {
  const p = goto_me;
  if (goto_hasbox === true) {
    // player box (VEC_HULL_MIN/MAX) touching the target's
    return p[0] - 16 <= goto_maxs[0] && p[0] + 16 >= goto_mins[0] &&
      p[1] - 16 <= goto_maxs[1] && p[1] + 16 >= goto_mins[1] &&
      p[2] - 24 <= goto_maxs[2] && p[2] + 32 >= goto_mins[2];
  }

  const dz = goto_goal[2] - p[2];
  return Math.hypot(goto_goal[0] - p[0], goto_goal[1] - p[1]) < 28 &&
    dz > -56 && dz < 40;
}

// Plans from the player to goto_goal into the goto_* buffers. False if the
// graph has no path; with no graph, an empty path (walk straight at it).
function Agent_GotoPlan() {
  goto_count = 0;
  goto_k = 0;
  const graph = Agent_Nav();
  if (graph === null) return true;
  const path = Nav_FindPath(graph, goto_me, goto_goal);
  if (path === null) return false;
  const n = path.count;
  if (goto_node.length < n) {
    const size = Math.max(n, goto_node.length * 2, 64);
    goto_pos = new Float32Array(size * 3);
    goto_flags = new Uint16Array(size);
    goto_node = new Int32Array(size);
  }

  goto_pos.set(path.pos.subarray(0, n * 3));
  goto_flags.set(path.flags.subarray(0, n));
  goto_node.set(path.node.subarray(0, n));
  goto_count = n;
  return true;
}

// True once the player has reached or passed waypoint k, coming from the
// previous one (or from where the walk started)
function Agent_GotoPassed(k: number): boolean {
  const wx = goto_pos[k * 3],
    wy = goto_pos[k * 3 + 1],
    wz = goto_pos[k * 3 + 2];
  const dx = wx - goto_me[0], dy = wy - goto_me[1];
  const dz = wz - goto_me[2];
  if (dz > 40 || dz < -64) return false; // a plat or a drop: not there yet
  if (dx * dx + dy * dy < GOTO_RADIUS * GOTO_RADIUS) return true;
  const px = k > 0 ? goto_pos[k * 3 - 3] : goto_from[0];
  const py = k > 0 ? goto_pos[k * 3 - 2] : goto_from[1];
  const sx = wx - px, sy = wy - py;
  const len2 = sx * sx + sy * sy;
  if (len2 < 1) return false;
  return ((goto_me[0] - px) * sx + (goto_me[1] - py) * sy) / len2 >= 1;
}

// The graph link into waypoint k (link_to and flags both match), or -1
function Agent_GotoLink(k: number): number {
  const g = Agent_Nav();
  if (g === null || k <= 0 || k >= goto_count) return -1;
  const a = goto_node[k - 1], b = goto_node[k];
  for (let l = g.link_start[a]; l < g.link_start[a + 1]; l++) {
    if (g.link_to[l] === b && g.link_flags[l] === goto_flags[k]) return l;
  }
  return -1;
}

// The graph entity on the link into waypoint k (link_to and flags both
// match: two nodes can share a walk and a jump link), else the node's own
function Agent_GotoLinkEnt(k: number): number {
  const g = agent_state.nav_graph!; // Agent_GotoLink found a link, so there is a graph
  const l = Agent_GotoLink(k);
  if (l < 0) return -1;
  if (g.link_ent[l] >= 0) return g.link_ent[l];
  const a = goto_node[k - 1], b = goto_node[k];
  if (g.node_ent[b] >= 0) return g.node_ent[b];
  return g.node_ent[a];
}

// The edict for a graph entity record: brush models by name, triggers
// (whose model InitTrigger cleared) by their box
function Agent_GraphEntEdict(rec: NavEnt): number {
  if (sv.active !== true) return -1;
  const want = rec.model > 0 ? "*" + rec.model : null;
  let by_box = -1;
  for (let i = 1; i < sv.numEdicts; i++) {
    const ed = Agent_Edict(i);
    if (ed === null) continue;
    const model = prGetString(ed.v.model);
    if (want !== null && model === want) return i;
    // svLinkEdict widens absmin/absmax by 1
    if (
      by_box < 0 && model === "" && rec.mins !== null && rec.maxs !== null &&
      Math.abs(ed.v.absmin[0] + 1 - rec.mins[0]) < 2 &&
      Math.abs(ed.v.absmin[1] + 1 - rec.mins[1]) < 2 &&
      Math.abs(ed.v.absmax[0] - 1 - rec.maxs[0]) < 2 &&
      Math.abs(ed.v.absmax[1] - 1 - rec.maxs[1]) < 2
    ) by_box = i;
  }

  return by_box;
}
function Agent_GotoAvoid(e: number, num: number) {
  for (const a of goto_avoid) if (a.e === e) return;
  const ed = num > 0 ? Agent_Edict(num) : null;
  goto_avoid.push({
    e,
    num: ed !== null ? num : -1,
    x: ed !== null ? ed.v.absmin[0] : 0,
    y: ed !== null ? ed.v.absmin[1] : 0,
    z: ed !== null ? ed.v.absmin[2] : 0,
  });
}

// Sets the graph's link costs: as built, plus GOTO_AVOID_COST on the links
// into what is avoided (the links Agent_GotoLinkEnt would blame it for)
function Agent_GotoApplyAvoid() {
  // null only with nothing avoided (Agent_NavBuild clears the lists), which
  // the early return below covers
  const g = agent_state.nav_graph!;
  if (agent_state.goto_base_cost === null) {
    if (goto_avoid.length === 0 && goto_avoid_links.length === 0) return;
    agent_state.goto_base_cost = g.link_cost.slice();
  }

  g.link_cost.set(agent_state.goto_base_cost!);
  for (const l of goto_avoid_links) g.link_cost[l] += GOTO_AVOID_COST;
  if (goto_avoid.length === 0) return;
  for (let l = 0; l < g.link_ent.length; l++) {
    for (const a of goto_avoid) {
      if (g.link_ent[l] === a.e || g.node_ent[g.link_to[l]] === a.e) {
        g.link_cost[l] += GOTO_AVOID_COST;
        break;
      }
    }
  }
}

// Stops avoiding entities that have moved since they blocked a goto (the
// costs follow at the next Agent_GotoApplyAvoid)
function Agent_GotoAvoidUpdate() {
  for (let i = goto_avoid.length - 1; i >= 0; i--) {
    const a = goto_avoid[i];
    if (a.num <= 0) continue; // no edict to watch: avoided until the level changes
    const ed = Agent_Edict(a.num);
    if (
      ed === null ||
      Math.abs(ed.v.absmin[0] - a.x) + Math.abs(ed.v.absmin[1] - a.y) +
            Math.abs(ed.v.absmin[2] - a.z) > 2
    ) {
      goto_avoid.splice(i, 1);
    }
  }
}

// A live monster whose box is within 8 units of the player's, or 0
function Agent_GotoMonsterNear() {
  if (sv.active !== true) return 0;
  const p = goto_me;
  for (let i = 1; i < sv.numEdicts; i++) {
    const ed = Agent_Edict(i);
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

// "blocked by #id door (needs the gold key)" from the graph's own data
function Agent_GotoBlocked(k: number): string {
  const at = " at " + Math.round(goto_me[0]) + "," + Math.round(goto_me[1]) +
    "," + Math.round(goto_me[2]);
  // A monster in the way (one that doesn't attack: notarget, or asleep)
  const m = Agent_GotoMonsterNear();
  if (m > 0) {
    // Agent_GotoMonsterNear got m from Agent_Edict, so the edict is there
    const ent = clEntities[m];
    const kind = ent !== undefined && ent.model !== null ?
      Agent_ModelKind(ent) :
      null;
    return "blocked by #" + m + " " + (kind !== null && kind !== "" ?
      kind :
      prGetString(Agent_Edict(m)!.v.classname)) +
      at + " (kill it, or wait for it to move)";
  }

  const e = Agent_GotoLinkEnt(k);
  if (e < 0) {
    // Nothing to name: avoid the link itself from now on
    const l = Agent_GotoLink(k);
    if (l >= 0 && goto_avoid_links.includes(l) === false) {
      goto_avoid_links.push(l);
    }
    Agent_GotoApplyAvoid();
    return "blocked" + at +
      " (the next goto tries another way; or jump, or step and look around)";
  }

  const rec = agent_state.nav_graph!.ents[e]; // e >= 0: Agent_GotoLinkEnt had a graph
  const num = Agent_GraphEntEdict(rec);
  Agent_GotoAvoid(e, num);
  Agent_GotoApplyAvoid();
  const kind = BRUSH_KINDS[rec.classname] ?? TRIGGER_KINDS[rec.classname] ??
    rec.classname;
  const s = "blocked by " + (num > 0 ? "#" + num + " " : "") + kind + at;
  return s + Agent_OpensText(rec);
}

// " (needs the gold key)" and the like, from the walk graph's record of a door
// or plat; "" when it has nothing to say
function Agent_OpensText(rec: NavEnt): string {
  switch (rec.opens) {
    case "gold_key":
      return " (needs the gold key)";
    case "silver_key":
      return " (needs the silver key)";
    case "shoot":
      return " (shoot it)";
    case "touch":
      return " (walk into it; it may be opening)";
    case "trigger":
    case "trigger_or_shoot": {
      const parts = [];
      for (const a of rec.activators) {
        if (a.ent < 0) continue;
        const an = Agent_GraphEntEdict(agent_state.nav_graph!.ents[a.ent]); // same graph as rec
        parts.push(
          (BRUSH_KINDS[a.classname] ?? a.classname) + (an > 0 ? " #" + an : ""),
        );
      }

      const s = " (opened by " +
        (parts.length > 0 ? parts.join(" or ") : "a trigger elsewhere");
      return s + (rec.opens === "trigger_or_shoot" ? ", or shoot it)" : ")");
    }

    default:
      if (rec.classname === "func_plat") return " (stand on the lift and wait)";
      return "";
  }
}

/**
 * Walks to an entity (#id, as in observations) or a point along the level's
 * walk graph (src/core/agent/nav.ts), one lockstep tic at a time. opts:
 * { max_tics (30 s),
 * stop_on_damage (true), stop_on_enemy (true), ents, map }. The first line of
 * the result says how it ended: arrived, blocked (with what to try), took
 * damage, new enemy (a monster came into sight: Agent_EnemyScan), died, level
 * changed, no path, or timeout. The observation follows.
 */
export function Agent_Goto(
  target: number | number[] | Float32Array | AgentXYZ,
  opts: AgentGotoOpts = {},
): Promise<string> {
  return Agent_Serial(() => Agent_GotoNow(target, opts));
}
async function Agent_GotoNow(
  target: number | number[] | Float32Array | AgentXYZ,
  opts: AgentGotoOpts,
) {
  if (agent_state.mode !== "lockstep") {
    throw new Error('goto needs lockstep mode: attach("lockstep") first');
  }
  if (Agent_Loading()) await Agent_Settle();
  if (Agent_Ready() === false) throw new Error("goto: no game running");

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
  const label = Agent_GotoTarget(target);
  const using = use_num > 0; // Agent_Use: stop when it fires, not on arrival
  const target_num = typeof target === "number" ? target : 0;
  const target_ed = target_num > 0 ? Agent_Edict(target_num) : null;
  const had_model = target_ed !== null &&
    prGetString(target_ed.v.model) !== "";
  const map = Agent_MapName();
  const name = using ?
    "use " + label + " " + Agent_UseKind(Agent_Edict(use_num)!) :
    "goto " + label;
  const finish = (why: string, tics: number) =>
    name + ": " + why + " (" + tics + " tics)\n" + Agent_Observe(opts);

  Agent_PlayerOrigin(goto_me);
  goto_from.set(goto_me);
  if (Agent_Nav() !== null) {
    Agent_GotoAvoidUpdate();
    Agent_GotoApplyAvoid();
  }

  if (using === false && Agent_GotoArrived()) return finish("arrived", 0);
  // Monsters already in sight aren't news
  if (stop_on_enemy) Agent_EnemyScan(true, target_num, truth);

  // A button or door that is shot may be in sight of a place no path leaves
  const planned_ok = Agent_GotoPlan();
  if (
    planned_ok === false && (using === false || Agent_UseShootable() === false)
  ) {
    return finish("no path from here (try another target)", 0);
  }

  let touch_tics = 0; // use: tics spent against the target without it firing
  let health = cl.stats[STAT_HEALTH];
  let face = cl.faceanimtime; // vParseDamage moves it: hurt, not megahealth wearing off
  const planned = new Float32Array(goto_goal); // once per call: the goal the path was planned to
  let best = 0, best_k = -1, still_tics = 0; // closest yet to the waypoint, and for how long not closer
  let stuck = 0, stuck_x = 0, stuck_y = 0; // escalation, and where it began
  let replans = 0; // stuck replans this call: a loop of them is blocked too
  let jump_tic = -1;
  let why = "timeout";
  let tics = 0;

  try {
    for (; tics < max_tics;) {
      // use: a target that is shot is shot from the first place that can
      let shooting = false;
      if (using && Agent_UseShootable()) {
        shooting = Agent_UseAim();
        if (shooting === false && planned_ok === false) {
          why = "no path from here to a shot at it";
          break;
        }
        if (
          shooting &&
          game_client_state.agent.weaponLimit() === "ammo" &&
          cl.stats[STAT_AMMO] <= 0
        ) {
          why = "out of ammo (it has to be shot)";
          break;
        }
        Agent_HoldButton("attack", shooting);
      }

      // and one that is touched: once there, push at its centre
      const touching = using && shooting === false && Agent_GotoArrived();
      if (touching) goto_k = goto_count;

      // Steer toward the current waypoint, or the goal after the last
      while (goto_k < goto_count && Agent_GotoPassed(goto_k)) goto_k++;

      const final = goto_k >= goto_count;
      const wx = final ? goto_goal[0] : goto_pos[goto_k * 3];
      const wy = final ? goto_goal[1] : goto_pos[goto_k * 3 + 1];
      const wz = final ? goto_goal[2] : goto_pos[goto_k * 3 + 2];
      const flags = final ? 0 : goto_flags[goto_k];
      const dx = wx - goto_me[0], dy = wy - goto_me[1], dz = wz - goto_me[2];
      const flat = Math.hypot(dx, dy);
      if (flat > 1 && shooting === false) {
        cl.viewangles[YAW] = Agent_AngleMod(Math.atan2(dy, dx) * 180 / Math.PI);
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
      Agent_HoldButton("forward", riding === false && shooting === false);
      // Swim links hold jump (swim up); jump links tap it on the ground
      let jump = (flags & NAV_LINK_SWIM) !== 0;
      if (jump_tic >= 0 && tics === jump_tic) jump = true;
      else if (
        (flags & NAV_LINK_JUMP) !== 0 && cl.onground && flat < 64 &&
        held_buttons.has("jump") === false
      ) jump = true;
      Agent_HoldButton("jump", jump && shooting === false);

      Agent_Tic();
      tics++;

      // Interrupts, before the path is touched again
      if (Agent_Loading() || Agent_MapName() !== map) {
        if (Agent_Loading()) await Agent_Settle();
        why = "level changed";
        break;
      }

      const hp = cl.stats[STAT_HEALTH];
      if (hp <= 0) {
        why = "died";
        break;
      }
      if (cl.intermission !== 0) {
        why = "level done (intermission)";
        break;
      }
      // Before the interrupts: what fired it counts even if it also hurt
      if (using && Agent_UseFired()) {
        why = "fired";
        break;
      }
      const hit = cl.faceanimtime !== face;
      face = cl.faceanimtime;
      if (stop_on_damage && hit && hp < health) {
        why = "took damage (" + (hp - health) + " hp), stopped";
        break;
      }
      health = hp;
      if (stop_on_enemy) {
        const foe = Agent_EnemyScan(false, target_num, truth);
        if (foe !== 0) {
          why = Agent_EnemyReason(foe, truth);
          break;
        }
      }

      Agent_PlayerOrigin(goto_me);
      if (goto_avoid.length > 0) Agent_GotoAvoidUpdate(); // a door opening while we walk counts
      if (target_num > 0) {
        if (Agent_GotoTargetGone(target_num, had_model)) {
          why = "arrived (#" + target_num + " is gone: picked up or killed)";
          break;
        }
        Agent_GotoEntityPos(target_num);
        // A moving target: replan once it has gone a fair way
        if (
          Math.hypot(
            goto_goal[0] - planned[0],
            goto_goal[1] - planned[1],
            goto_goal[2] - planned[2],
          ) > 96
        ) {
          planned.set(goto_goal);
          goto_from.set(goto_me);
          if (Agent_GotoPlan() === false) {
            why = "no path to where #" + target_num + " went";
            break;
          }
        }
      }

      if (using) {
        if (shooting) continue; // standing still on purpose: not stuck
        if (Agent_GotoArrived()) {
          if (++touch_tics < USE_PUSH_TICS) continue;
          why = "didn't fire" + Agent_UseWhyNot();
          break;
        }
        if (planned_ok === false) continue;
      } else if (Agent_GotoArrived()) {
        why = "arrived";
        break;
      }

      // Walking on a door that isn't where the map put it (open, or a
      // bridge slid away): the player fell below it
      if (
        (flags & NAV_LINK_MOVER) !== 0 && (flags & NAV_LINK_PLAT) === 0 &&
        wz - goto_me[2] > 48
      ) {
        why = Agent_GotoBlocked(goto_k);
        break;
      }

      // Stuck: not getting closer to the waypoint (bobbing in water or
      // sliding along a wall is not progress), unless riding a plat
      const d = Math.hypot(wx - goto_me[0], wy - goto_me[1], wz - goto_me[2]);
      if (goto_k !== best_k || d < best - GOTO_STUCK_DIST || riding) {
        if (goto_k !== best_k || d < best) best = d;
        best_k = goto_k;
        still_tics = 0;
        // Got clear of where it stuck: start the escalation over
        if (
          stuck > 0 &&
          Math.hypot(goto_me[0] - stuck_x, goto_me[1] - stuck_y) > 64
        ) stuck = 0;
      } else if (
        ++still_tics >=
          GOTO_STUCK_TICS +
            ((flags & (NAV_LINK_DOOR | NAV_LINK_PLAT | NAV_LINK_MOVER)) !== 0 &&
                stuck === 0 ?
              GOTO_DOOR_WAIT :
              0)
      ) {
        still_tics = 0;
        if (stuck++ === 0) {
          stuck_x = goto_me[0];
          stuck_y = goto_me[1];
        }
        if (stuck === 1) {
          jump_tic = tics; // hop: a lip or a step the walk caught on
        } else if (stuck === 2 && ++replans <= 3) {
          goto_from.set(goto_me);
          if (Agent_GotoPlan() === false) {
            why = "no path from here (try another target)";
            break;
          }
        } else {
          why = Agent_GotoBlocked(Math.min(goto_k, goto_count - 1));
          break;
        }
      }
    }
  } finally {
    Agent_ReleaseButtons();
  }

  return finish(why, tics);
}

// USE
//
// Quake has no use key: a button or a door fires when the player touches it, or
// is shot when it takes damage. This does that through Agent_Goto's walk and the
// client's own attack button, with the server's edicts to tell which and when.

const USE_PUSH_TICS = 72; // against it this long without firing: it won't
const USE_REACH = 512; // how far Agent_Use looks for a target of its own
const USE_FACING = 45; // degrees from the view that count as faced
const USE_AXE_REACH = 64; // the axe's trace, from the eye

// id's QuakeC renames a door to "door" as it spawns, secret doors included
const USE_CLASSES = new Set([
  "func_button",
  "door",
  "func_door",
  "func_door_secret",
]);
let use_num = 0; // the edict Agent_Use is working on, 0 for a plain goto
const use_origin = new Float32Array(3); // where it was
let use_frame = 0;
const use_eye = new Float32Array(3);
const use_at = new Float32Array(3);
const use_zero = new Float32Array(3);
const use_trace = new Trace();

// A button or door's edict, or null
function Agent_UseEdict(num: number): Edict | null {
  const ed = Agent_Edict(num);
  return ed !== null && USE_CLASSES.has(prGetString(ed.v.classname)) ?
    ed :
    null;
}
function Agent_UseKind(ed: Edict): string {
  return prGetString(ed.v.classname) === "func_button" ? "button" : "door";
}
function Agent_UseMoving(ed: Edict): boolean {
  return ed.v.velocity[0] !== 0 || ed.v.velocity[1] !== 0 ||
    ed.v.velocity[2] !== 0;
}

// A pressed button shows its other texture frame (button_wait)
function Agent_UsePressed(ed: Edict): boolean {
  return prGetString(ed.v.classname) === "func_button" && ed.v.frame !== 0;
}

// It has started to move, or shows pressed, since Agent_Use began
function Agent_UseFired(): boolean {
  const ed = Agent_UseEdict(use_num);
  if (ed === null) return true; // removed: what it did, it did
  return Agent_UseMoving(ed) || ed.v.frame !== use_frame ||
    ed.v.origin[0] !== use_origin[0] || ed.v.origin[1] !== use_origin[1] ||
    ed.v.origin[2] !== use_origin[2];
}
function Agent_UseShootable(): boolean {
  const ed = Agent_UseEdict(use_num);
  return ed !== null && ed.v.takedamage !== 0;
}

// Whether a line from the eye to the middle of ed's box (use_at) hits ed first
function Agent_UseInLine(ed: Edict): boolean {
  Agent_PlayerOrigin(use_eye);
  use_eye[2] += 22; // DEFAULT_VIEWHEIGHT
  for (let k = 0; k < 3; k++) {
    use_at[k] = (ed.v.absmin[k] + ed.v.absmax[k]) / 2;
  }
  svMoveInto(
    use_eye,
    use_zero,
    use_zero,
    use_at,
    MOVE_NORMAL,
    Agent_Edict(1),
    use_trace,
  );
  return use_trace.ent === ed;
}

// Points the view at the target if a shot from here would hit it
function Agent_UseAim(): boolean {
  const ed = Agent_UseEdict(use_num);
  if (ed === null || Agent_UseInLine(ed) === false) return false;
  if (
    game_client_state.agent.weaponLimit() === "melee" &&
    Math.hypot(
        use_trace.endpos[0] - use_eye[0],
        use_trace.endpos[1] - use_eye[1],
        use_trace.endpos[2] - use_eye[2],
      ) > USE_AXE_REACH
  ) return false;
  aim_at.set(use_at);
  Agent_AimView();
  return true;
}

// The walk graph's record of the target, or null
function Agent_UseRecord(num: number): NavEnt | null {
  const g = Agent_Nav();
  if (g === null) return null;
  for (const rec of g.ents) {
    if (rec.opens !== null && Agent_GraphEntEdict(rec) === num) return rec;
  }
  return null;
}
function Agent_UseWhyNot(): string {
  const rec = Agent_UseRecord(use_num);
  const how = rec !== null && rec.opens !== "touch" ? Agent_OpensText(rec) : "";
  return how !== "" ? how : " (it may be open already)";
}

// The button or door to use when none is named: the nearest one faced and in
// line of sight, else the nearest in reach
function Agent_UsePick(): number {
  const me = Agent_Edict(1)!; // a local game has its player
  let near = 0, near_dist = USE_REACH;
  let faced = 0, faced_dist = USE_REACH;
  for (let i = 1; i < sv.numEdicts; i++) {
    const ed = Agent_UseEdict(i);
    if (ed === null || Agent_UseMoving(ed) || Agent_UsePressed(ed)) continue;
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
    if (dist < near_dist) {
      near = i;
      near_dist = dist;
    }
    if (dist >= faced_dist || Agent_UseInLine(ed) === false) continue;
    const yaw = Math.atan2(use_at[1] - use_eye[1], use_at[0] - use_eye[0]) *
      180 / Math.PI;
    const off = ((yaw - cl.viewangles[YAW]) % 360 + 540) % 360 - 180;
    if (Math.abs(off) <= USE_FACING) {
      faced = i;
      faced_dist = dist;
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
export function Agent_Use(
  target: number | null = null,
  opts: AgentGotoOpts = {},
): Promise<string> {
  return Agent_Serial(() => Agent_UseNow(target, opts));
}
async function Agent_UseNow(target: number | null, opts: AgentGotoOpts) {
  if (agent_state.mode !== "lockstep") {
    throw new Error('use needs lockstep mode: attach("lockstep") first');
  }
  if (Agent_Loading()) await Agent_Settle();
  if (Agent_Ready() === false) throw new Error("use: no game running");
  if (sv.active !== true) {
    throw new Error("use: needs this game's own server (goto, then step)");
  }

  const num = target ?? Agent_UsePick();
  if (target === null && num === 0) {
    throw new Error(
      "use: no button or door within " + USE_REACH +
        " units (give an #id from observe)",
    );
  }
  const ed = Number.isInteger(num) && num > 0 ? Agent_UseEdict(num) : null;
  if (ed === null) throw new Error("use: #" + num + " is not a button or door");

  const done = (why: string) =>
    "use #" + num + " " + Agent_UseKind(ed) + ": " + why + " (0 tics)\n" +
    Agent_Observe(opts);
  if (Agent_UsePressed(ed)) return done("already pressed");
  if (Agent_UseMoving(ed)) return done("already moving");
  // A door only a button or trigger opens: walking into it does nothing
  const rec = Agent_UseRecord(num);
  if (rec !== null && rec.opens === "trigger" && ed.v.takedamage === 0) {
    return done("doesn't open by touch" + Agent_OpensText(rec));
  }

  use_num = num;
  use_origin.set(ed.v.origin);
  use_frame = ed.v.frame;
  try {
    return await Agent_GotoNow(num, opts);
  } finally {
    use_num = 0;
  }
}

// NEW-ENEMY INTERRUPT

const enemy_eye = new Float32Array(3);
const enemy_at = new Float32Array(3);
const enemy_best_at = new Float32Array(3); // centre of Agent_EnemyScan's result
let enemy_new = 0; // how many the last Agent_EnemyScan announced
function Agent_IsMonsterModel(ent: Entity): boolean {
  const name = ent.model!.name; // callers skip entities with no model
  let is = enemy_model.get(name);
  if (is === undefined) {
    const kind = Agent_ModelKind(ent);
    is = kind !== null &&
      game_client_state.agent.monsterKinds.has(kind);
    enemy_model.set(name, is);
  }
  return is;
}

// Whether the segment from a to b crosses the box of a brush entity in the
// latest update (a closed door, a lift, a func_wall). Agent_LineOfSight traces
// only the world. With a local server, brush entities that aren't solid
// (func_illusionary) don't block. A box holding either end doesn't block, so
// a player standing inside a door's or lift's box sees through it.
function Agent_BrushBlocks(a: Vec3Read, b: Vec3Read, truth: boolean): boolean {
  for (let i = 1; i < cl.numEntities; i++) {
    const ent = clEntities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue;
    const m = ent.model;
    if (m.name.charCodeAt(0) !== 42) continue; // '*': brush model
    if (truth) {
      const ed = Agent_Edict(i);
      if (ed !== null && ed.v.solid !== SOLID_BSP) continue;
    }
    let t0 = 0, t1 = 1, inside_a = true, inside_b = true;
    for (let k = 0; k < 3 && t0 <= t1; k++) {
      const lo = ent.origin[k] + m.mins[k], hi = ent.origin[k] + m.maxs[k];
      if (a[k] < lo || a[k] > hi) inside_a = false;
      if (b[k] < lo || b[k] > hi) inside_b = false;
      const d = b[k] - a[k];
      if (Math.abs(d) < 1e-6) {
        if (a[k] < lo || a[k] > hi) t1 = -1; // parallel and outside the slab
        continue;
      }
      let n = (lo - a[k]) / d, f = (hi - a[k]) / d;
      if (n > f) {
        const s = n;
        n = f;
        f = s;
      }
      if (n > t0) t0 = n;
      if (f < t1) t1 = f;
    }
    if (t0 <= t1 && inside_a === false && inside_b === false) return true;
  }
  return false;
}

/**
 * Scans for live monsters in sight (in the client's latest update, with no
 * world or brush entity between your eye and their centre) that no macro has
 * announced yet, and marks them announced (enemy_new counts them). Returns
 * the nearest such id, or 0.
 * With mark_only, just marks the ones in sight (a macro's start). skip is an
 * entity never reported (the macro's own target), or 0. With a local server
 * and truth, corpses are skipped; without one a corpse looks like a monster.
 */
function Agent_EnemyScan(
  mark_only: boolean,
  skip: number,
  truth: boolean,
): number {
  const me = clEntities[cl.viewentity];
  if (me === undefined || me === null) return 0;
  enemy_eye[0] = me.origin[0];
  enemy_eye[1] = me.origin[1];
  enemy_eye[2] = me.origin[2] + 22; // DEFAULT_VIEWHEIGHT, as Agent_Entities
  const use_truth = truth && sv.active === true;
  let best = 0, best_d = Infinity;
  enemy_new = 0;
  const n = Math.min(cl.numEntities, MAX_EDICTS);
  for (let i = 1; i < n; i++) {
    if (i === cl.viewentity || i === skip || enemy_known[i] !== 0) continue;
    const ent = clEntities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue; // not in view
    if (Agent_IsMonsterModel(ent) === false) continue;
    if (use_truth) {
      const ed = Agent_Edict(i);
      if (ed !== null && ed.v.health <= 0) continue; // corpse
    }
    const m = ent.model;
    for (let k = 0; k < 3; k++) {
      enemy_at[k] = ent.origin[k] + (m.mins[k] + m.maxs[k]) / 2;
    }
    if (Agent_LineOfSight(enemy_eye, enemy_at) === false) continue;
    if (Agent_BrushBlocks(enemy_eye, enemy_at, use_truth)) continue;
    enemy_known[i] = 1;
    if (mark_only) continue;
    enemy_new++;
    const d = Math.hypot(
      enemy_at[0] - enemy_eye[0],
      enemy_at[1] - enemy_eye[1],
      enemy_at[2] - enemy_eye[2],
    );
    if (d < best_d) {
      best_d = d;
      best = i;
      enemy_best_at.set(enemy_at);
    }
  }
  return best;
}

// The first line's reason for a new-enemy stop: the entity line of #num
function Agent_EnemyReason(num: number, truth: boolean): string {
  los_start.set(enemy_eye); // Agent_Describe measures from los_start
  const ed = truth && sv.active === true ? Agent_Edict(num) : null;
  const hp = ed !== null && (ed.v.flags & FL_MONSTER) !== 0 ?
    Math.round(ed.v.health) :
    null;
  return "new enemy " +
    Agent_EntityLine(
      Agent_Describe(
        num,
        Agent_ModelKind(clEntities[num]),
        enemy_best_at,
        hp,
        true,
      ),
    ) +
    (enemy_new > 1 ? " (+" + (enemy_new - 1) + " more)" : "") +
    ", stopped";
}

// TURN_TO AND ATTACK

const ATTACK_LOST_TICS = 36; // out of sight this long ends an attack
const ATTACK_AXE_REACH = 80; // the axe's trace is 64 units from the eye
const aim_eye = new Float32Array(3);
const aim_at = new Float32Array(3);

// The centre of entity num as the client sees it (aim_at); false if the
// client has no model for it
function Agent_AimPoint(num: number): boolean {
  const ent = clEntities[num];
  if (ent === undefined || ent === null || ent.model === null) return false;
  // origin plus the middle of the model's bounds (a brush entity's too)
  const m = ent.model;
  for (let k = 0; k < 3; k++) {
    aim_at[k] = ent.origin[k] + (m.mins[k] + m.maxs[k]) / 2;
  }
  return true;
}

// Points the view at aim_at from the eye; returns the distance
function Agent_AimView() {
  Agent_PlayerOrigin(aim_eye);
  aim_eye[2] += 22; // DEFAULT_VIEWHEIGHT, as Agent_Entities
  const dx = aim_at[0] - aim_eye[0];
  const dy = aim_at[1] - aim_eye[1];
  const dz = aim_at[2] - aim_eye[2];
  const flat = Math.hypot(dx, dy);
  if (flat > 0.5) {
    cl.viewangles[YAW] = Agent_AngleMod(Math.atan2(dy, dx) * 180 / Math.PI);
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
export function Agent_TurnTo(
  target: number | { yaw: number },
  opts: AgentObserveOpts = {},
): string {
  if (Agent_Ready() === false) throw new Error("turn_to: no game running");
  let label;
  if (typeof target === "number" && Number.isInteger(target) && target > 0) {
    if (Agent_AimPoint(target) === false) {
      throw new Error("turn_to: no entity #" + target);
    }
    Agent_AimView();
    label = "#" + target;
  } else if (
    target !== null && typeof target === "object" &&
    typeof target.yaw === "number" && Number.isFinite(target.yaw)
  ) {
    cl.viewangles[YAW] = Agent_AngleMod(target.yaw);
    cl.viewangles[PITCH] = 0;
    label = "yaw " + Math.round(cl.viewangles[YAW]);
  } else {
    throw new Error("turn_to: target must be an entity id (#N) or { yaw }");
  }
  return "turn_to " + label + ": yaw " +
    Math.round(cl.viewangles[YAW]) + " pitch " +
    Math.round(cl.viewangles[PITCH]) + "\n" + Agent_Observe(opts);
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
export function Agent_Attack(
  target: number,
  opts: AgentAttackOpts = {},
): Promise<string> {
  return Agent_Serial(() => Agent_AttackNow(target, opts));
}
async function Agent_AttackNow(target: number, opts: AgentAttackOpts) {
  if (agent_state.mode !== "lockstep") {
    throw new Error('attack needs lockstep mode: attach("lockstep") first');
  }
  if (Agent_Loading()) await Agent_Settle();
  if (Agent_Ready() === false) throw new Error("attack: no game running");
  if (Number.isInteger(target) === false || target <= 0) {
    throw new Error("attack: target must be an entity id (#N)");
  }
  if (target === cl.viewentity || Agent_AimPoint(target) === false) {
    throw new Error("attack: no entity #" + target);
  }

  const max_tics = Math.max(
    1,
    Math.min(
      ATTACK_MAX_TICS,
      Math.floor(Number(opts.max_tics ?? ATTACK_DEFAULT_TICS) || 0),
    ),
  );
  const map = Agent_MapName();
  const stop_on_enemy = opts.stop_on_enemy !== false;
  const truth = opts.truth !== false;
  if (stop_on_enemy) Agent_EnemyScan(true, target, truth);
  const finish = (why: string, tics: number) =>
    "attack #" + target + ": " + why + " (" + tics + " tics)\n" +
    Agent_Observe(opts);

  let why = "timeout";
  let tics = 0;
  let unseen = 0;

  try {
    for (; tics < max_tics;) {
      // Server truth: dead (health gone, or the edict freed or gibbed)
      if (sv.active === true) {
        const ed = Agent_Edict(target);
        if (
          ed === null || prGetString(ed.v.model) === "" ||
          ((ed.v.flags & FL_MONSTER) !== 0 && ed.v.health <= 0)
        ) {
          why = "killed";
          break;
        }
      }
      // After the kill check, so a killing shot reads "killed"
      if (stop_on_enemy && tics > 0) {
        const foe = Agent_EnemyScan(false, target, truth);
        if (foe !== 0) {
          why = Agent_EnemyReason(foe, truth);
          break;
        }
      }
      const ent = clEntities[target];
      if (
        ent === undefined || ent === null || ent.model === null ||
        ent.msgtime !== cl.mtime[0]
      ) {
        if (++unseen > ATTACK_LOST_TICS) {
          why = "gone (not in view)";
          break;
        }
        Agent_HoldButton("attack", false);
      } else {
        Agent_AimPoint(target);
        const dist = Agent_AimView();
        const visible = Agent_LineOfSight(aim_eye, aim_at);
        unseen = visible ? 0 : unseen + 1;
        if (unseen > ATTACK_LOST_TICS) {
          why = "out of sight";
          break;
        }

        if (game_client_state.agent.weaponLimit() === "melee") {
          if (dist > ATTACK_AXE_REACH) {
            why = "out of reach (axe only: get within " + ATTACK_AXE_REACH +
              " units)";
            break;
          }
        } else if (cl.stats[STAT_AMMO] <= 0) {
          why = "out of ammo";
          break;
        }
        Agent_HoldButton("attack", visible);
      }

      Agent_Tic();
      tics++;

      if (Agent_Loading() || Agent_MapName() !== map) {
        if (Agent_Loading()) await Agent_Settle();
        why = "level changed";
        break;
      }
      if (cl.stats[STAT_HEALTH] <= 0) {
        why = "died";
        break;
      }
      if (cl.intermission !== 0) {
        why = "level done (intermission)";
        break;
      }
    }
  } finally {
    Agent_ReleaseButtons();
  }

  return finish(why, tics);
}
const AGENT_LOAD_CMDS =
  /(^|[\s;])(map|changelevel|restart|load|connect|reconnect)(\s|;|$)/;

// True if console text starts a map load or connection
export function Agent_StartsLoad(text: string): boolean {
  return AGENT_LOAD_CMDS.test(text);
}

/**
 * Runs console text (e.g. 'map e1m2' or 'god'), lets it take effect, and
 * returns the console lines it printed.
 */
export function Agent_Command(text: unknown): Promise<string> {
  return Agent_Serial(() => Agent_CommandNow(text));
}
async function Agent_CommandNow(input: unknown) {
  if (agent_state.mode === "off") Agent_Attach("realtime");
  const first = agent_state.event_seq;
  const text = String(input);
  cbufAddText(text + "\n");
  // Run it now in both modes: in realtime, leaving it to the next frame
  // returned before it had run
  cbufExecute();
  if (Agent_Ready()) {
    const forwarded = Agent_Forwarding();
    // One frame lets it take effect (an impulse rides on the next move)
    if (agent_state.mode === "lockstep") Agent_Tic();
    else {
      const frame = host_timing.host_framecount;
      await Agent_WaitFor(() => host_timing.host_framecount !== frame, 1000);
    }
    if (forwarded) await Agent_WaitReply();
  }

  // Map loads fetch files before the server spawns: let those settle
  // (without tics) until the load shows, then run it to signon
  if (Agent_StartsLoad(text)) {
    const start = performance.now();
    while (Agent_Loading() === false && performance.now() - start < 2000) {
      await Agent_Yield();
    }
  }

  await Agent_Settle();
  // Return the unread events too, and mark them read, so the next
  // observation doesn't repeat them
  const lines = Agent_EventsSince(Math.min(first, agent_state.event_read));
  agent_state.event_read = agent_state.event_seq;
  return lines.join("\n");
}

// True while console text forwarded to the server (god, give, kill) is
// still on its way: queued in cls.message, or sent and not yet read (the
// loopback) or acknowledged (a remote server)
function Agent_Forwarding() {
  if (cls.demoplayback === true || cls.netcon === null) return false;
  return cls.message.cursize > 0 || NET_CanSendMessage(cls.netcon) === false;
}

// Commands the server runs print their reply over the connection. The
// reliable message waits a frame behind the frame's move (the server reads
// queued messages only up to an unreliable one, as in C), so a local server
// replies in the frame after the one that sends it; the client reads the
// reply at the end of that frame. The server runs a move as it reads it
// (sv_user.ts SV_RunCmd), so the player's QuakeC (PlayerPostThink's weapon
// switch, say) sees the command with the next move: one more frame. A remote
// server replies after its ack: allow two more frames, and that one. Lockstep
// runs the frames; realtime waits for them.
async function Agent_WaitReply() {
  await Agent_WaitFor(() => Agent_Forwarding() === false, 1000);
  const frames = sv.active === true ? 1 : 3;
  const frame = host_timing.host_framecount;
  await Agent_WaitFor(
    () => host_timing.host_framecount - frame >= frames,
    1000,
  );
}

/**
 * Starts a single-player map at a skill (0 easy to 3 nightmare). Host_Map_f
 * closes the console and menu, as in C. With listen (?listen beside ?map=)
 * the game keeps the maxplayers, deathmatch and coop it has, as
 * `-listen <n> +map` does.
 */
export function Agent_NewGame(
  map = "start",
  skill = 1,
  listen = false,
): Promise<string> {
  return Agent_Serial(() => Agent_NewGameNow(map, skill, listen));
}
async function Agent_NewGameNow(map: string, skill: number, listen: boolean) {
  if (/^[A-Za-z0-9_]+$/.test(map) === false) throw new Error("bad map name");
  skill = Math.max(0, Math.min(3, Math.floor(Number(skill) || 0)));
  if (agent_state.mode === "off") Agent_Attach("realtime");
  // A missing map leaves the running game alone (and fails at once, not
  // after the load timeout)
  if (await COM_EnsureFile("maps/" + map + ".bsp") !== true) {
    return 'no map "' + map + '"\n' + Agent_Observe();
  }
  Agent_ReleaseButtons(); // a held step's buttons don't carry into the new game
  const first = Math.min(agent_state.event_seq, agent_state.event_read);
  // Disconnect first, so the level counts as loaded only once the new one is
  // (the same map reloaded keeps its cached world model)
  cmdExecuteString("disconnect", srcCommand);
  const single = listen ? "" : "maxplayers 1\ndeathmatch 0\ncoop 0\n";
  await Agent_CommandNow("skill " + skill + "\n" + single + "map " + map);
  const ok = await Agent_WaitFor(() =>
    Agent_Ready() && Agent_MapName() === map.toLowerCase()
  );
  agent_state.event_read = first; // the load's events (level, intro text) come with the observation
  if (ok === false) return "failed to load " + map + "\n" + Agent_Observe();
  return Agent_Observe();
}

/**
 * Presses and releases one key, for menus and the console: a name from
 * AGENT_KEYS or a single character.
 */
export function Agent_Key(name: string, count: number = 1): string {
  if (agent_state.mode === "off") Agent_Attach("realtime");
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

  return Agent_UIText();
}

/**
 * Moves the menu cursor to a row and presses enter: the row with that id
 * (Agent_Menu), else that label, else the first whose label contains it. Only
 * menus with rows (M_MenuRows).
 */
export function Agent_MenuSelect(label: unknown): string {
  const open = Agent_Menu();
  if (open === null) {
    throw new Error("no labelled menu is open (" + Agent_UIText() + ")");
  }
  // the next key would be bound, the arrows included
  if (Agent_MenuState().grab) {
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

  for (
    let guard = 0;
    guard < rows.length && Agent_MenuState().cursor !== target;
    guard++
  ) {
    keyEvent(K_DOWNARROW, true);
    keyEvent(K_DOWNARROW, false);
  }

  keyEvent(K_ENTER, true);
  keyEvent(K_ENTER, false);
  return Agent_UIText();
}
