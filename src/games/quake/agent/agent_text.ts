// Icaro Engine: agent interface, what the caller reads
// Web-only, no C counterpart: the status line, ui and entity lines.

import {
  ca_connected,
  cl,
  cl_entities,
  cls,
  type entity_t,
  SIGNONS,
} from "../../../core/client/client.ts";
import {
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_AXE,
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_QUAD,
  IT_SUIT,
  PITCH,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  YAW,
} from "../quakedef.ts";
import { M_AgentState, M_MenuRows } from "../menu.ts";
import { key_console, key_menu, key_message } from "../../../core/keys.ts";
import { FL_MONSTER, sv } from "../../../core/server/server.ts";
import { type edict_t, PR_GetString } from "../../../core/progs/progs.ts";
import { SV_RecursiveHullCheck, trace_t } from "../../../core/server/world.ts";
import { key_state } from "../../../core/key_state.ts";
import type { Vec3Read } from "../../../core/mathlib.ts";
import {
  Agent_BrushKind,
  Agent_KeyList,
  Agent_Keys,
  Agent_MapName,
  type AgentEntities,
  type AgentEntity,
  type AgentLevel,
  type AgentMenu,
  type AgentPlayer,
  type AgentState,
  type AgentUI,
  ARMOR_SKINS,
  MENU_NAMES,
  MODEL_KINDS,
  SKIP_MODEL,
  TRIGGER_KINDS,
  WEAPON_NAMES,
} from "./agent_core.ts";
import { Agent_Ready, held_buttons } from "./agent_clock.ts";

// OBSERVATIONS

/**
 * The open menu as text: its name, the cursor and its rows (ids, labels, kinds
 * and values: M_MenuRows). Null when no menu has the keyboard, or the open one
 * has no rows.
 */
export function Agent_Menu(): AgentMenu | null {
  if (key_state.key_dest !== key_menu) return null;
  const rows = M_MenuRows();
  if (rows === null) return null;
  const ms = M_AgentState();
  return { menu: MENU_NAMES[ms.state]!, cursor: ms.cursor, rows: rows };
}

// One line describing what has keyboard focus
export function Agent_UIText() {
  if (key_state.key_dest === key_menu) {
    const ms = M_AgentState();
    const open = Agent_Menu();
    let s = "ui=menu:" + (MENU_NAMES[ms.state] ?? ms.state);
    if (open !== null) {
      s += " items=[" + open.rows.map((r, i) =>
        (i === ms.cursor ? ">" : "") + r.label +
        (r.value !== null ? ": " + r.value : "")
      ).join("|") + "]";
    } else if (ms.cursor >= 0) s += " cursor=" + ms.cursor;
    return s + " (keys: up/down/enter/escape)";
  }

  if (key_state.key_dest === key_console) {
    return "ui=console (escape closes; or use icaro.cmd)";
  }
  if (key_state.key_dest === key_message) return "ui=chat";
  return "ui=game";
}

// The server sends the weapon as a byte (SV_WriteClientdataToMessage), so
// the axe (4096) arrives as 0
export function Agent_HoldsAxe() {
  return cl.stats[STAT_ACTIVEWEAPON] === 0 && (cl.items & IT_AXE) !== 0;
}
function Agent_Weapon() {
  const w = cl.stats[STAT_ACTIVEWEAPON];
  if (Agent_HoldsAxe()) return "axe";
  if (w === 0) return "none"; // no weapon, and not the axe
  for (const [bit, name] of WEAPON_NAMES) {
    if (w === bit) return name;
  }
  return String(w);
}
function Agent_PowerupList(items: number): string[] {
  const p = [];
  if (items & IT_QUAD) p.push("quad");
  if (items & IT_INVULNERABILITY) p.push("pent");
  if (items & IT_INVISIBILITY) p.push("ring");
  if (items & IT_SUIT) p.push("suit");
  return p;
}
function Agent_ArmorType(items: number): "green" | "yellow" | "red" | null {
  if (items & IT_ARMOR3) return "red";
  if (items & IT_ARMOR2) return "yellow";
  if (items & IT_ARMOR1) return "green";
  return null;
}

/** Whether a game is up: what the status line's state= says, or "game" */
export function Agent_State(): AgentState {
  if (cls.demoplayback) return "demo";
  if (cls.state !== ca_connected) return "disconnected";
  if (cls.signon !== SIGNONS || cl.worldmodel === null) return "loading";
  return "game";
}

/** Agent_UIText's focus and menu, as fields */
export function Agent_UI(): AgentUI {
  if (key_state.key_dest === key_menu) {
    // a menu without rows still has its name and cursor, as in Agent_UIText
    const ms = M_AgentState();
    const menu = Agent_Menu() ??
      {
        menu: MENU_NAMES[ms.state] ?? String(ms.state),
        cursor: ms.cursor,
        rows: [],
      };
    return { focus: "menu", menu };
  }
  if (key_state.key_dest === key_console) {
    return { focus: "console", menu: null };
  }
  if (key_state.key_dest === key_message) return { focus: "chat", menu: null };
  return { focus: "game", menu: null };
}

/** The status line's level facts, as fields; null until a game is up */
export function Agent_Level(): AgentLevel | null {
  if (Agent_State() !== "game") return null;
  const st = cl.stats;
  return {
    map: Agent_MapName(),
    time: cl.time,
    intermission: cl.intermission !== 0,
    kills: st[STAT_MONSTERS],
    total_kills: st[STAT_TOTALMONSTERS],
    secrets: st[STAT_SECRETS],
    total_secrets: st[STAT_TOTALSECRETS],
  };
}

/**
 * The status line's player facts, as fields, not rounded; null until a game.
 * With truth and a local server, impulse is the one the game hasn't acted on.
 */
export function Agent_Player(truth = true): AgentPlayer | null {
  if (Agent_State() !== "game") return null;
  const me = cl_entities[cl.viewentity];
  if (me === undefined || me === null) return null;
  const st = cl.stats;
  const ed = truth === true && sv.active === true ?
    Agent_Edict(cl.viewentity) :
    null;
  return {
    x: me.origin[0],
    y: me.origin[1],
    z: me.origin[2],
    yaw: cl.viewangles[YAW],
    pitch: cl.viewangles[PITCH],
    vx: cl.velocity[0],
    vy: cl.velocity[1],
    vz: cl.velocity[2],
    ground: cl.onground,
    water: cl.inwater,
    dead: st[STAT_HEALTH] <= 0,
    hp: st[STAT_HEALTH],
    armor: st[STAT_ARMOR],
    armor_type: Agent_ArmorType(cl.items),
    weapon: Agent_Weapon(),
    ammo: st[STAT_AMMO],
    shells: st[STAT_SHELLS],
    nails: st[STAT_NAILS],
    rockets: st[STAT_ROCKETS],
    cells: st[STAT_CELLS],
    keys: Agent_KeyList(cl.items),
    powerups: Agent_PowerupList(cl.items),
    impulse: ed !== null ? ed.v.impulse : null,
    held: [...held_buttons],
  };
}

// Status line: one line of numbers that matter every turn
export function Agent_StatusText() {
  if (cls.demoplayback) {
    return 'state=demo (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.state !== ca_connected) {
    return 'state=disconnected (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.signon !== SIGNONS || cl.worldmodel === null) return "state=loading";

  const st = cl.stats;
  const me = cl_entities[cl.viewentity];
  const org = me !== undefined && me !== null ? me.origin : null;
  const armor = Agent_ArmorType(cl.items);
  const pu = Agent_PowerupList(cl.items).join("+");
  let s = Agent_MapName() + " t=" + cl.time.toFixed(1);
  if (cl.intermission !== 0) s += " INTERMISSION";
  else if (st[STAT_HEALTH] <= 0) s += " DEAD";
  s += " hp=" + st[STAT_HEALTH] + " armor=" + st[STAT_ARMOR] +
    (armor !== null ? "(" + armor + ")" : "");
  s += " weapon=" + Agent_Weapon() + " ammo=" + st[STAT_AMMO];
  s += " [sh" + st[STAT_SHELLS] + " nl" + st[STAT_NAILS] + " rk" +
    st[STAT_ROCKETS] + " ce" + st[STAT_CELLS] + "]";
  s += " keys=" + Agent_Keys(cl.items) + (pu !== "" ? " powerups=" + pu : "");
  s += " kills=" + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS] +
    " secrets=" + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS];
  if (org !== null) {
    s += " pos=" + Math.round(org[0]) + "," + Math.round(org[1]) + "," +
      Math.round(org[2]);
  }
  s += " yaw=" + Math.round(cl.viewangles[YAW]) + " pitch=" +
    Math.round(cl.viewangles[PITCH]);
  s += cl.onground ? " ground" : " air";
  if (cl.inwater) s += " water";
  return s;
}

// Scratch for the line-of-sight trace (Golden Rule #4)
const los_trace = new trace_t();
export const los_start = new Float32Array(3);
const los_end = new Float32Array(3);
export function Agent_LineOfSight(from: Vec3Read, to: Vec3Read): boolean {
  return Agent_WorldTrace(from, to) === 1;
}
export function Agent_ModelKind(ent: entity_t): string | null {
  const name = ent.model!.name; // callers skip entities with no model
  if (name.charCodeAt(0) === 42) return null; // '*': brush entity, kind from the server
  const base = name.replace(/^(progs|maps)\//, "").replace(
    /\.(mdl|spr|bsp)$/,
    "",
  );
  if (SKIP_MODEL.test(base)) return "";
  if (base === "armor") return ARMOR_SKINS[ent.skinnum] ?? "armor";
  return MODEL_KINDS[base] ?? base;
}

// The server's edict for a client entity, when this game runs a local server
export function Agent_Edict(num: number): edict_t | null {
  if (sv.active !== true || num >= sv.num_edicts) return null;
  const ed = sv.edicts![num]; // an active server has its edicts
  return ed === undefined || ed === null || ed.free === true ? null : ed;
}

/**
 * The nearest entities the client knows about, with the yaw and pitch change
 * that would face each one (so `yaw` can be passed straight to Agent_Step).
 * With a local server, `truth` adds monster health, brush entity kinds and
 * the level's exits and teleporters.
 */
export function Agent_Entities(max = 10, truth = true): AgentEntities {
  if (Agent_Ready() === false) return [];
  const me = cl_entities[cl.viewentity];
  if (me === undefined || me === null) return [];
  const useTruth = truth === true && sv.active === true;

  los_start[0] = me.origin[0];
  los_start[1] = me.origin[1];
  los_start[2] = me.origin[2] + 22; // DEFAULT_VIEWHEIGHT

  const list: AgentEntities = [];
  for (let i = 1; i < cl.num_entities; i++) {
    if (i === cl.viewentity) continue;
    const ent = cl_entities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue; // not in the latest update: out of view
    let kind: string | null | undefined = Agent_ModelKind(ent);
    if (kind === "") continue;

    const ed = useTruth ? Agent_Edict(i) : null;
    let hp: number | null = null;
    let facing: number | null = null;
    if (kind === null) {
      // Brush entity: report doors, buttons and lifts at their centre
      if (ed === null) continue;
      kind = Agent_BrushKind(ed);
      if (kind === undefined) continue;
      los_end[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      los_end[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      los_end[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
    } else {
      // The model's centre: item origins sit on the floor
      const m = ent.model;
      los_end[0] = ent.origin[0] + (m.mins[0] + m.maxs[0]) / 2;
      los_end[1] = ent.origin[1] + (m.mins[1] + m.maxs[1]) / 2;
      los_end[2] = ent.origin[2] + (m.mins[2] + m.maxs[2]) / 2;
      facing = ent.angles[YAW];
      if (ed !== null && (ed.v.flags & FL_MONSTER) !== 0) {
        if (ed.v.health <= 0) continue; // corpse
        hp = Math.round(ed.v.health);
      }
    }

    list.push(Agent_Describe(i, kind, los_end, hp, true, facing));
  }

  if (useTruth) {
    for (let i = 1; i < sv.num_edicts; i++) {
      const ed = Agent_Edict(i);
      if (ed === null) continue;
      const kind = TRIGGER_KINDS[PR_GetString(ed.v.classname)];
      if (kind === undefined) continue;
      los_end[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      los_end[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      los_end[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
      list.push(Agent_Describe(i, kind, los_end, null, false));
    }
  }

  list.sort((a, b) => a.dist - b.dist);
  list.more = Math.max(0, list.length - max);
  if (list.length > max) list.length = max;
  return list;
}
export function Agent_Describe(
  num: number,
  kind: string | null,
  pos: Vec3Read,
  hp: number | null,
  check_los: boolean,
  facing: number | null = null,
): AgentEntity {
  const dx = pos[0] - los_start[0];
  const dy = pos[1] - los_start[1];
  const dz = pos[2] - los_start[2];
  const flat = Math.hypot(dx, dy);
  let yaw = Math.atan2(dy, dx) * 180 / Math.PI - cl.viewangles[YAW];
  yaw = ((yaw % 360) + 540) % 360 - 180;
  // Quake pitch is positive looking down
  const pitch = -Math.atan2(dz, flat) * 180 / Math.PI - cl.viewangles[PITCH];
  return {
    id: num,
    kind: kind,
    dist: Math.round(Math.hypot(flat, dz)),
    yaw: Math.round(yaw),
    pitch: Math.round(pitch),
    dz: Math.round(dz),
    visible: check_los ? Agent_LineOfSight(los_start, pos) : null,
    hp: hp,
    facing: facing === null ? null : (Math.round(facing) % 360 + 360) % 360,
    x: Math.round(pos[0]),
    y: Math.round(pos[1]),
    z: Math.round(pos[2]),
  };
}
export function Agent_EntityLine(e: AgentEntity): string {
  let s = "#" + e.id + " " + e.kind + " " + e.dist + "u yaw" +
    (e.yaw >= 0 ? "+" : "") + e.yaw;
  if (Math.abs(e.pitch) >= 5) {
    s += " pitch" + (e.pitch >= 0 ? "+" : "") + e.pitch;
  }
  if (e.visible === false) s += " hidden";
  if (e.hp !== null) s += " hp" + e.hp;
  return s;
}

// Fraction of the way from a to b a hull 0 world trace gets (1: clear; 0
// from inside a wall). Leaves the trace in los_trace.
export function Agent_WorldTrace(from: Vec3Read, to: Vec3Read): number {
  if (cl.worldmodel === null || cl.worldmodel.hulls === undefined) return 1;
  los_trace.allsolid = false;
  los_trace.startsolid = false;
  los_trace.inopen = false;
  los_trace.inwater = false;
  los_trace.fraction = 1;
  los_trace.ent = null;
  los_trace.endpos[0] = to[0];
  los_trace.endpos[1] = to[1];
  los_trace.endpos[2] = to[2];
  SV_RecursiveHullCheck(cl.worldmodel.hulls[0], 0, 0, 1, from, to, los_trace);
  return los_trace.allsolid ? 0 : los_trace.fraction;
}
