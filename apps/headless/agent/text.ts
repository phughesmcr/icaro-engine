// Origin: Icaro
// Icaro Engine: agent interface, what the caller reads
// Web-only: the status line, ui and entity lines.

import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import { hostState } from "../../../src/host/host_state.ts";
import { clGetPredictedPlayer } from "../../../src/client/predict/prediction.ts";
import { PF_NOCLIP } from "../../../src/net/protocol/protocol_defs.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import type { ClientMenuState } from "../../../src/game-api/game_module.ts";
import {
  PITCH,
  SOLID_BSP,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  YAW,
} from "../../../src/sim/limits.ts";
import { type Entity } from "../../../src/sim/entity_types.ts";
import {
  key_console,
  key_menu,
  key_message,
} from "../../../src/platform/key_codes.ts";
import {
  FL_MONSTER,
  MOVETYPE_NOCLIP,
} from "../../../src/sim/edict_constants.ts";
import { svRecursiveHullCheck } from "../../../src/sim/world_hull.ts";
import { Trace } from "../../../src/sim/trace.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import {
  agentEdict,
  agentEdictCount,
  agentServerActive,
  type AgentServerEdict,
} from "./server_link.ts";
import {
  agentBrushKind,
  type AgentEntities,
  type AgentEntity,
  type AgentFacts,
  type AgentLevel,
  agentMapName,
  type AgentMenu,
  type AgentPlayer,
  type AgentState,
  type AgentStatus,
  type AgentUI,
  type AgentUIFacts,
  TRIGGER_KINDS,
} from "./types.ts";
import {
  agentAngleDiff,
  agentAngleMod,
  agentReady,
  heldButtons,
} from "./clock.ts";

// OBSERVATIONS

const NO_MENU: ClientMenuState = {
  cursor: -1,
  grab: false,
  name: "none",
  rows: null,
};

/** The open menu, from the bound game. No game: a menu with nothing in it. */
export function agentMenuState(): ClientMenuState {
  const client = gameClientState.client;
  if (client === null) return NO_MENU;
  return client.menuState();
}

/**
 * The open menu as text: its name, the cursor and its rows (ids, labels, kinds
 * and values). Null when no menu has the keyboard, or the open one has no rows.
 */
export function agentMenu(): AgentMenu | null {
  if (keyState.keyDest !== key_menu) return null;
  const ms = agentMenuState();
  if (ms.rows === null) return null;
  return { menu: ms.name, cursor: ms.cursor, rows: ms.rows };
}

// One line describing what has keyboard focus
export function agentUIText(): string {
  if (keyState.keyDest === key_menu) {
    const ms = agentMenuState();
    const open = agentMenu();
    let s = "ui=menu:" + ms.name;
    if (open !== null) {
      s += " items=[" + open.rows.map((r, i) =>
        (i === ms.cursor ? ">" : "") + r.label +
        (r.value !== null ? ": " + r.value : "")
      ).join("|") + "]";
    } else if (ms.cursor >= 0) s += " cursor=" + ms.cursor;
    return s + " (keys: up/down/enter/escape)";
  }

  if (keyState.keyDest === key_console) {
    return "ui=console (escape closes; or use icaro.cmd)";
  }
  if (keyState.keyDest === key_message) return "ui=chat";
  return "ui=game";
}

/** Whether a game is up: what the status line's state= says, or "game" */
export function agentState(): AgentState {
  if (cls.demoplayback) return "demo";
  if (cls.state !== ca_connected) return "disconnected";
  if (cls.signon !== SIGNONS || cl.worldmodel === null) return "loading";
  return "game";
}

/** agentUIText's focus and menu, as fields */
export function agentUI(): AgentUI {
  if (keyState.keyDest === key_menu) {
    // a menu without rows still has its name and cursor, as in agentUIText
    const ms = agentMenuState();
    const menu = agentMenu() ??
      {
        menu: ms.name,
        cursor: ms.cursor,
        rows: [],
      };
    return { focus: "menu", menu };
  }
  if (keyState.keyDest === key_console) {
    return { focus: "console", menu: null };
  }
  if (keyState.keyDest === key_message) return { focus: "chat", menu: null };
  return { focus: "game", menu: null };
}

/** The status line's level facts, as fields; null until a game is up */
export function agentLevel(): AgentLevel | null {
  if (agentState() !== "game") return null;
  const st = cl.stats;
  return {
    map: agentMapName(),
    time: cl.time,
    intermission: cl.intermission !== 0,
    kills: st[STAT_MONSTERS],
    total_kills: st[STAT_TOTALMONSTERS],
    secrets: st[STAT_SECRETS],
    total_secrets: st[STAT_TOTALSECRETS],
  };
}

// Noclip keeps FL_ONGROUND, so the client's onground is stale in the air. The
// server's edict says where there is one; else what view.ts's vInNoclip reads
function agentNoclips(ed: AgentServerEdict | null): boolean {
  if (ed !== null) return ed.v.movetype === MOVETYPE_NOCLIP;
  if (hostState.noclipAnglehack) return true;
  const predicted = clGetPredictedPlayer(cl.playerentity - 1);
  return predicted !== null && (predicted.flags & PF_NOCLIP) !== 0;
}

/**
 * The status line's player facts, as fields, not rounded; null until a game.
 * With truth and a local server, impulse is the one the game hasn't acted on.
 */
export function agentPlayer(truth = true): AgentPlayer | null {
  if (agentState() !== "game") return null;
  const me = clEntities[cl.playerentity];
  if (me === undefined || me === null) return null;
  const st = cl.stats;
  const ed = truth === true && agentServerActive() ?
    agentEdict(cl.playerentity) :
    null;
  // impulse and held are filled after the combat fields, so a kept JSON
  // observation lists them last, as it always has. The assertion is the
  // incomplete object; the return is complete.
  const player = {
    x: me.origin[0],
    y: me.origin[1],
    z: me.origin[2],
    yaw: cl.viewangles[YAW],
    pitch: cl.viewangles[PITCH],
    vx: cl.velocity[0],
    vy: cl.velocity[1],
    vz: cl.velocity[2],
    ground: cl.onground && agentNoclips(ed) === false,
    water: cl.inwater,
    dead: st[STAT_HEALTH] <= 0,
    hp: st[STAT_HEALTH],
  } as AgentPlayer;
  const combat = gameClientState.agent.combat();
  if (combat !== null) {
    player.armor = combat.armor;
    player.armor_type = combat.armor_type;
    player.weapon = combat.weapon;
    player.ammo = combat.ammo;
    player.shells = combat.shells;
    player.nails = combat.nails;
    player.rockets = combat.rockets;
    player.cells = combat.cells;
    player.keys = combat.keys;
    player.powerups = combat.powerups;
  }
  player.impulse = ed !== null ? ed.v.impulse : null;
  player.held = [...heldButtons];
  return player;
}

/** The status line's facts, as fields rounded as it rounds them */
export function agentStatus(truth = true): AgentStatus | null {
  const level = agentLevel();
  if (level === null) return null;
  const st = cl.stats;
  const me = clEntities[cl.playerentity];
  const noclip = agentNoclips(
    truth === true && agentServerActive() ? agentEdict(cl.playerentity) : null,
  );
  const { clause: _, ...combat } = gameClientState.agent.combat() ??
    { clause: "" };
  return {
    ...level,
    time: Number(cl.time.toFixed(1)),
    dead: st[STAT_HEALTH] <= 0,
    hp: st[STAT_HEALTH],
    ...combat,
    pos: me !== undefined && me !== null ?
      [
        Math.round(me.origin[0]),
        Math.round(me.origin[1]),
        Math.round(me.origin[2]),
      ] :
      null,
    yaw: Math.round(cl.viewangles[YAW]),
    pitch: Math.round(cl.viewangles[PITCH]),
    ground: cl.onground && noclip === false,
    water: cl.inwater,
    noclip,
  };
}

/** agentUIText's facts, as fields */
export function agentUIFacts(): AgentUIFacts {
  const { focus, menu } = agentUI();
  return {
    focus,
    menu: menu === null ? null : {
      name: menu.menu,
      cursor: menu.cursor,
      items: menu.rows.map(({ label, value }) => ({ label, value })),
    },
  };
}

// Status line: one line of numbers that matter every turn
export function agentStatusText(truth = true): string {
  if (cls.demoplayback) {
    return 'state=demo (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.state !== ca_connected) {
    return 'state=disconnected (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.signon !== SIGNONS || cl.worldmodel === null) return "state=loading";

  const st = cl.stats;
  const me = clEntities[cl.playerentity];
  const org = me !== undefined && me !== null ? me.origin : null;
  let s = agentMapName() + " t=" + cl.time.toFixed(1);
  if (cl.intermission !== 0) s += " INTERMISSION";
  else if (st[STAT_HEALTH] <= 0) s += " DEAD";
  s += " hp=" + st[STAT_HEALTH];
  const combat = gameClientState.agent.combat();
  if (combat !== null) s += combat.clause;
  s += " kills=" + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS] +
    " secrets=" + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS];
  if (org !== null) {
    s += " pos=" + Math.round(org[0]) + "," + Math.round(org[1]) + "," +
      Math.round(org[2]);
  }
  s += " yaw=" + Math.round(cl.viewangles[YAW]) + " pitch=" +
    Math.round(cl.viewangles[PITCH]);
  // setpos leaves noclip on
  const noclip = agentNoclips(
    truth === true && agentServerActive() ? agentEdict(cl.playerentity) : null,
  );
  s += cl.onground && noclip === false ? " ground" : " air";
  if (cl.inwater) s += " water";
  if (noclip) s += " noclip";
  return s;
}

// Scratch for the line-of-sight trace (Golden Rule #4)
const losTrace = new Trace();
export const losStart = new Float32Array(3);
const losEnd = new Float32Array(3);
export function agentLineOfSight(from: Vec3Read, to: Vec3Read): boolean {
  return agentWorldTrace(from, to) === 1;
}

// Whether the segment from a to b crosses the box of a brush entity in the
// latest update (a closed door, a lift, a func_wall). agentLineOfSight traces
// only the world. With a local server, brush entities that aren't solid
// (func_illusionary) don't block. A box holding either end doesn't block, so
// a player standing inside a door's or lift's box sees through it.
export function agentBrushBlocks(
  a: Vec3Read,
  b: Vec3Read,
  truth: boolean,
): boolean {
  for (let i = 1; i < cl.numEntities; i++) {
    const ent = clEntities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue;
    const m = ent.model;
    if (m.name.charCodeAt(0) !== 42) continue; // '*': brush model
    if (truth) {
      const ed = agentEdict(i);
      if (ed !== null && ed.v.solid !== SOLID_BSP) continue;
    }
    let t0 = 0, t1 = 1, insideA = true, insideB = true;
    for (let k = 0; k < 3 && t0 <= t1; k++) {
      const lo = ent.origin[k] + m.mins[k], hi = ent.origin[k] + m.maxs[k];
      if (a[k] < lo || a[k] > hi) insideA = false;
      if (b[k] < lo || b[k] > hi) insideB = false;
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
    if (t0 <= t1 && insideA === false && insideB === false) return true;
  }
  return false;
}
export function agentModelKind(ent: Entity): string | null {
  const name = ent.model!.name; // callers skip entities with no model
  if (name.charCodeAt(0) === 42) return null; // '*': brush entity, kind from the server
  const base = name.replace(/^(progs|maps)\//, "").replace(
    /\.(mdl|spr|bsp)$/,
    "",
  );
  return gameClientState.agent.modelKind(base, ent.skinnum);
}

/**
 * The nearest entities the client knows about, with the yaw and pitch change
 * that would face each one (so `yaw` can be passed straight to agentStep).
 * With a local server, `truth` adds monster health, brush entity kinds and
 * the level's exits and teleporters. With seen, only those in the player's
 * line of sight, past walls and brush entities, are listed and counted.
 */
export function agentEntities(
  max = 10,
  truth = true,
  seen = false,
): AgentEntities {
  if (agentReady() === false) return [];
  const me = clEntities[cl.playerentity];
  if (me === undefined || me === null) return [];
  const useTruth = truth === true && agentServerActive();

  losStart[0] = me.origin[0];
  losStart[1] = me.origin[1];
  losStart[2] = me.origin[2] + 22; // DEFAULT_VIEWHEIGHT

  const list: AgentEntities = [];
  for (let i = 1; i < cl.numEntities; i++) {
    if (i === cl.playerentity) continue;
    const ent = clEntities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue; // not in the latest update: out of view
    let kind: string | null | undefined = agentModelKind(ent);
    if (kind === "") continue;

    const ed = useTruth ? agentEdict(i) : null;
    let hp: number | null = null;
    let facing: number | null = null;
    if (kind === null) {
      // Brush entity: report doors, buttons and lifts at their centre
      if (ed === null) continue;
      kind = agentBrushKind(ed);
      if (kind === undefined) continue;
      losEnd[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      losEnd[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      losEnd[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
    } else {
      // The model's centre: item origins sit on the floor
      const m = ent.model;
      losEnd[0] = ent.origin[0] + (m.mins[0] + m.maxs[0]) / 2;
      losEnd[1] = ent.origin[1] + (m.mins[1] + m.maxs[1]) / 2;
      losEnd[2] = ent.origin[2] + (m.mins[2] + m.maxs[2]) / 2;
      facing = ent.angles[YAW];
      if (ed !== null && (ed.v.flags & FL_MONSTER) !== 0) {
        if (ed.v.health <= 0) continue; // corpse
        hp = Math.round(ed.v.health);
      }
    }

    const d = agentDescribe(i, kind, losEnd, hp, true, facing);
    // seen: a closed door or a lift hides it too, as for agentEnemyScan; any
    // brush box counts, as only truth knows which aren't solid
    if (
      seen &&
      (d.visible === false || agentBrushBlocks(losStart, losEnd, false))
    ) continue;
    list.push(d);
  }

  if (useTruth) {
    for (let i = 1; i < agentEdictCount(); i++) {
      const ed = agentEdict(i);
      if (ed === null) continue;
      const kind = TRIGGER_KINDS[ed.v.classname];
      if (kind === undefined) continue;
      losEnd[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      losEnd[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      losEnd[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
      list.push(agentDescribe(i, kind, losEnd, null, false));
    }
  }

  list.sort((a, b) => a.dist - b.dist);
  list.more = Math.max(0, list.length - max);
  if (list.length > max) list.length = max;
  return list;
}
export function agentDescribe(
  num: number,
  kind: string | null,
  pos: Vec3Read,
  hp: number | null,
  checkLos: boolean,
  facing: number | null = null,
): AgentEntity {
  const dx = pos[0] - losStart[0];
  const dy = pos[1] - losStart[1];
  const dz = pos[2] - losStart[2];
  const flat = Math.hypot(dx, dy);
  let yaw = Math.atan2(dy, dx) * 180 / Math.PI - cl.viewangles[YAW];
  yaw = agentAngleDiff(yaw);
  // Quake pitch is positive looking down
  const pitch = -Math.atan2(dz, flat) * 180 / Math.PI - cl.viewangles[PITCH];
  return {
    id: num,
    kind: kind,
    dist: Math.round(Math.hypot(flat, dz)),
    yaw: Math.round(yaw),
    pitch: Math.round(pitch),
    dz: Math.round(dz),
    visible: checkLos ? agentLineOfSight(losStart, pos) : null,
    hp: hp,
    facing: facing === null ? null : agentAngleMod(Math.round(facing)),
    x: Math.round(pos[0]),
    y: Math.round(pos[1]),
    z: Math.round(pos[2]),
  };
}
// Degrees off the view's pitch from which an entity's line gives it
const PITCH_SHOWN = 5;

/** agentEntityLine's facts, as fields */
export function agentEntityFacts(e: AgentEntity): AgentFacts["entities"][0] {
  return {
    id: e.id,
    kind: e.kind,
    dist: e.dist,
    yaw: e.yaw,
    ...(Math.abs(e.pitch) >= PITCH_SHOWN ? { pitch: e.pitch } : {}),
    hidden: e.visible === false,
    ...(e.hp !== null ? { hp: e.hp } : {}),
  };
}
export function agentEntityLine(e: AgentEntity): string {
  let s = "#" + e.id + " " + e.kind + " " + e.dist + "u yaw" +
    (e.yaw >= 0 ? "+" : "") + e.yaw;
  if (Math.abs(e.pitch) >= PITCH_SHOWN) {
    s += " pitch" + (e.pitch >= 0 ? "+" : "") + e.pitch;
  }
  if (e.visible === false) s += " hidden";
  if (e.hp !== null) s += " hp" + e.hp;
  return s;
}

// Fraction of the way from a to b a hull 0 world trace gets (1: clear; 0
// from inside a wall). Leaves the trace in losTrace.
function agentWorldTrace(from: Vec3Read, to: Vec3Read): number {
  if (cl.worldmodel === null || cl.worldmodel.hulls === undefined) return 1;
  losTrace.allsolid = false;
  losTrace.startsolid = false;
  losTrace.inopen = false;
  losTrace.inwater = false;
  losTrace.fraction = 1;
  losTrace.ent = null;
  losTrace.endpos[0] = to[0];
  losTrace.endpos[1] = to[1];
  losTrace.endpos[2] = to[2];
  svRecursiveHullCheck(cl.worldmodel.hulls[0], 0, 0, 1, from, to, losTrace);
  return losTrace.allsolid ? 0 : losTrace.fraction;
}
