// Origin: Icaro
// What games/companion's icaro_companion can be ordered to do, and what the
// brain tells the model about it: the targets the map offers, and the order
// written into the companion's fields for QuakeC to carry out. The model sees
// ids and words; the positions stay here.

import { GetEdictFieldValue } from "../src/core/progs/pr_edict.ts";
import { type edict_t, PR_GetString } from "../src/core/progs/progs.ts";
import { AngleVectors } from "../src/core/mathlib.ts";
import {
  Nav_NearestNode,
  NAV_NODE_MOVER,
  NAV_NODE_SLIME,
  NAV_NODE_WATER,
} from "../src/core/nav.ts";
import { FL_MONSTER, sv, svs } from "../src/core/server/server.ts";
import { SV_NavCanReach, SV_NavGraph } from "../src/core/server/sv_nav.ts";
import { MOVE_NOMONSTERS, SV_Move } from "../src/core/server/world.ts";
import type { NpcCompanion, NpcTarget } from "./npc_brain.ts";

export const COMPANION_CLASS = "icaro_companion";

/** comp_order values QuakeC takes (games/companion/qc/companion.qc) */
const ORDER_FOLLOW = 1;
const ORDER_HOLD = 2;
const ORDER_GOTO = 3;
const ORDER_ATTACK = 4;
const ORDER_GIVE = 5;
/** Seconds on his way back from an errand before nav_spot may bring him */
const RETURN_S = 10;

/** Targets besides players and spots: the nearest this many are offered */
export const COMPANION_TARGET_MAX = 20;

/** A monster, door or item farther than this is not offered */
const FAR = 2400;

/** A door's `items` bits that name its key */
const IT_KEY1 = 131072;
const IT_KEY2 = 262144;

/** Landmarks offered: per kind, per kind the speaker's line names, in all */
const LANDMARK_KIND = 2;
const LANDMARK_WANTED = 4;
const LANDMARK_MAX = 10;

/** The classnames that are landmarks, and the kind each is (`KIND_WORDS`) */
const LANDMARKS: Readonly<Record<string, string>> = {
  plat: "plat",
  train: "train",
  trigger_teleport: "teleport",
  trigger_push: "push",
};

const LANDMARK_NAME: Readonly<Record<string, string>> = {
  plat: "platform",
  train: "train",
  teleport: "teleporter",
  push: "jump pad",
  water: "pool",
  slime: "slime pit",
};

const LANDMARK_WHAT: Readonly<Record<string, string>> = {
  plat: "a platform that rides up and down",
  train: "a train that rides a track",
  teleport: "a teleporter",
  push: "a jump pad",
  water: "a pool of water",
  slime: "a pit of slime that burns",
};
const NODE_REACH = 160;
/** The same for a lift, a train, a teleporter or a pad: he waits beside it */
const MOVER_REACH = 384;

const NAMES: readonly [RegExp, string][] = [
  [/^monster_army$/, "soldier"],
  [/^monster_dog$/, "dog"],
  [/^monster_ogre(_marksman)?$/, "ogre"],
  [/^monster_zombie$/, "zombie"],
  [/^monster_demon1$/, "fiend"],
  [/^monster_shambler$/, "shambler"],
  [/^monster_knight$/, "knight"],
  [/^monster_hell_knight$/, "death knight"],
  [/^monster_wizard$/, "scrag"],
  [/^monster_enforcer$/, "enforcer"],
  [/^monster_fish$/, "rotfish"],
  [/^monster_shalrath$/, "vore"],
  [/^monster_tarbaby$/, "spawn"],
  [/^monster_boss$/, "chthon"],
  [/^item_health$/, "health pack"],
  [/^item_armor1$/, "green armor"],
  [/^item_armor2$/, "yellow armor"],
  [/^item_armorInv$/, "red armor"],
  [/^item_shells$/, "shells"],
  [/^item_spikes$/, "nails"],
  [/^item_rockets$/, "rockets"],
  [/^item_cells$/, "cells"],
  [/^item_key1$/, "silver key"],
  [/^item_key2$/, "gold key"],
  [/^weapon_supershotgun$/, "double shotgun"],
  [/^weapon_nailgun$/, "nailgun"],
  [/^weapon_supernailgun$/, "super nailgun"],
  [/^weapon_grenadelauncher$/, "grenade launcher"],
  [/^weapon_rocketlauncher$/, "rocket launcher"],
  [/^weapon_lightning$/, "thunderbolt"],
];

/** The classname as words a player would say */
export function companionName(cls: string): string {
  for (const [re, name] of NAMES) if (re.test(cls)) return name;
  return cls.replace(/^(monster|item|weapon|func|trigger)_/, "").replace(
    /_/g,
    " ",
  );
}

function str(ofs: number): string {
  return ofs === 0 ? "" : PR_GetString(ofs);
}

function isItem(cls: string): boolean {
  return /^(item_(?!artifact_envirosuit$)\w+|weapon_\w+)$/.test(cls) &&
    !/^item_(?:flag|teleport)/.test(cls);
}

/** The middle of an entity's box (a brush's origin is the world's) */
function center(e: edict_t, out: Float32Array): Float32Array {
  for (let k = 0; k < 3; k++) {
    out[k] = (e.v.absmin[k] + e.v.absmax[k]) / 2;
  }
  return out;
}

const scratch = new Float32Array(3);
const eye = new Float32Array(3);
const far = new Float32Array(3);
const fwd = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);
const zero = new Float32Array(3);

/** The links the companion's walk refuses (`COMP_DENY` in companion.qc) */
export const COMP_DENY = 796;

const stood: { n: number; d: number }[] = [];

/**
 * Where to stand to be at `p`: the nearest node of the walk graph, which is
 * on the floor, or null when the graph has none near. With `from`, the nearest
 * one he can walk to from there (the node nearest a door is often on the door,
 * which his walk refuses), or null when there is none.
 */
export function standPoint(
  p: Float32Array | readonly number[],
  from: ArrayLike<number> | null = null,
  reach: number = NODE_REACH,
): [number, number, number] | null {
  const graph = SV_NavGraph();
  if (graph === null) return null;
  const q = graph.node_pos;
  let n = Nav_NearestNode(graph, p, reach);
  if (n < 0) return null;
  if (
    from !== null &&
    !SV_NavCanReach(from, [q[n * 3], q[n * 3 + 1], q[n * 3 + 2]], COMP_DENY)
  ) {
    stood.length = 0;
    for (let i = 0; i < graph.node_count; i++) {
      const d = dist3([q[i * 3], q[i * 3 + 1], q[i * 3 + 2]], p);
      // beside a mover, on the floor: its own nodes are what his walk refuses
      if (reach > NODE_REACH && (graph.node_flags[i] & NAV_NODE_MOVER) !== 0) {
        continue;
      }
      if (d <= reach && i !== n) stood.push({ n: i, d });
    }
    stood.sort((a, b) => a.d - b.d);
    n = -1;
    for (let k = 0; k < stood.length && k < 24; k++) {
      const i = stood[k].n;
      if (
        SV_NavCanReach(from, [q[i * 3], q[i * 3 + 1], q[i * 3 + 2]], COMP_DENY)
      ) {
        n = i;
        break;
      }
    }
    if (n < 0) return null;
  }
  return [q[n * 3], q[n * 3 + 1], q[n * 3 + 2]];
}

/**
 * Where `p` is from the speaker's eyes ("ahead of you, above you"), and
 * whether they can see it; empty and undefined with no speaker.
 */
function whereIs(
  who: edict_t | null,
  p: ArrayLike<number>,
  e: edict_t | null,
): { text: string; visible: boolean | undefined } {
  if (who === null) return { text: "", visible: undefined };
  const o = who.v.origin;
  for (let k = 0; k < 3; k++) eye[k] = o[k] + who.v.view_ofs[k];
  AngleVectors(who.v.v_angle, fwd, right, up);
  const dx = p[0] - eye[0], dy = p[1] - eye[1];
  const h = Math.hypot(dx, dy);
  let text: string;
  if (h < 64) text = "right by you";
  else {
    const fl = Math.hypot(fwd[0], fwd[1]);
    const a = fl > 0.1 ? (dx * fwd[0] + dy * fwd[1]) / (fl * h) : 1;
    const b = (dx * right[0] + dy * right[1]) /
      (Math.hypot(right[0], right[1]) * h);
    text = a >= 0.5 ?
      "ahead of you" :
      a <= -0.5 ?
      "behind you" :
      b > 0 ?
      "on your right" :
      "on your left";
  }
  const dz = p[2] - o[2];
  if (dz >= 96) text += ", above you";
  else if (dz <= -96) text += ", below you";
  for (let k = 0; k < 3; k++) far[k] = p[k];
  const t = SV_Move(eye, zero, zero, far, MOVE_NOMONSTERS, who);
  const visible = t.fraction >= 0.98 || (e !== null && t.ent === e);
  return { text, visible };
}

/** Say where a target is from the speaker, and note whether they see it */
function relate(
  t: NpcTarget,
  who: edict_t | null,
  p: ArrayLike<number>,
  e: edict_t | null,
): void {
  const w = whereIs(who, p, e);
  if (w.visible === undefined) return;
  t.description += `, ${w.text}, ${w.visible ? "in sight" : "out of sight"}`;
  t.visible = w.visible;
}

/** A landmark (`KIND_WORDS`' kinds) the brain lists by its kind */
function landmark(key: string, distance: number, token: string): NpcTarget {
  return {
    token,
    kind: "landmark",
    landmark: key,
    name: LANDMARK_NAME[key],
    description: LANDMARK_WHAT[key],
    distance,
    inUse: false,
    slot: -1,
  };
}

/**
 * Up to two pools or slime pits he can swim to: the nearest water nodes of
 * the walk graph he can reach, at least 512 units apart.
 */
function poolsNear(
  o: Float32Array,
): { at: [number, number, number]; slime: boolean }[] {
  const graph = SV_NavGraph();
  const out: { at: [number, number, number]; slime: boolean }[] = [];
  if (graph === null) return out;
  const q = graph.node_pos;
  const cand: { n: number; d: number }[] = [];
  for (let i = 0; i < graph.node_count; i++) {
    if ((graph.node_flags[i] & (NAV_NODE_WATER | NAV_NODE_SLIME)) === 0) {
      continue;
    }
    const d = dist3([q[i * 3], q[i * 3 + 1], q[i * 3 + 2]], o);
    if (d <= FAR) cand.push({ n: i, d });
  }
  cand.sort((a, b) => a.d - b.d);
  const skip: [number, number, number][] = [];
  let tried = 0;
  for (const { n } of cand) {
    if (out.length >= 2 || tried >= 12) break;
    const at: [number, number, number] = [q[n * 3], q[n * 3 + 1], q[n * 3 + 2]];
    if (skip.some((s) => dist3(s, at) < 512)) continue;
    tried++;
    skip.push(at);
    if (!SV_NavCanReach(o, at, COMP_DENY)) continue;
    // he is sent to the bottom: his walk takes the drop and the dive there,
    // and stalls at the edge of a pool on some of the surface nodes
    let deep = at;
    let low = 1e9;
    const near = cand.filter((c) =>
      dist3([q[c.n * 3], q[c.n * 3 + 1], q[c.n * 3 + 2]], at) <= 192
    ).sort((a, b) => q[a.n * 3 + 2] - q[b.n * 3 + 2]);
    for (let k = 0; k < near.length && k < 4; k++) {
      const m = near[k].n;
      const z = q[m * 3 + 2];
      if (z >= low || z >= at[2]) continue;
      const p: [number, number, number] = [q[m * 3], q[m * 3 + 1], z];
      if (SV_NavCanReach(o, p, COMP_DENY)) {
        deep = p;
        low = z;
        break;
      }
    }
    out.push({ at: deep, slime: (graph.node_flags[n] & NAV_NODE_SLIME) !== 0 });
  }
  return out;
}

function dist3(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The ids of the spots a player can mean, in the order they are offered */
export const SPOT_IDS = [
  "spot_look",
  "spot_center",
  "spot_corner_ne",
  "spot_corner_nw",
  "spot_corner_se",
  "spot_corner_sw",
] as const;

/**
 * The walk-graph points around `who`: where they look, the middle of the room
 * they stand in, and its four corners (north is +y). The room is the box the
 * floor plane gives from their feet along the four axes.
 */
export function companionSpots(
  who: edict_t,
): { id: string; what: string; at: [number, number, number] }[] {
  const out: { id: string; what: string; at: [number, number, number] }[] = [];
  const o = who.v.origin;
  for (let k = 0; k < 3; k++) eye[k] = o[k] + who.v.view_ofs[k];
  const dist = (dx: number, dy: number): number => {
    far[0] = eye[0] + dx * 1536;
    far[1] = eye[1] + dy * 1536;
    far[2] = eye[2];
    const t = SV_Move(eye, zero, zero, far, MOVE_NOMONSTERS, who);
    return t.fraction * 1536;
  };
  const taken: [number, number, number][] = [];
  const add = (id: string, what: string, p: Float32Array | number[]) => {
    const at = standPoint(p);
    if (at === null || taken.some((q) => dist3(q, at) < 96)) return;
    taken.push(at);
    out.push({ id, what, at });
  };

  AngleVectors(who.v.v_angle, fwd, right, up);
  far[0] = eye[0] + fwd[0] * 700;
  far[1] = eye[1] + fwd[1] * 700;
  far[2] = eye[2] + fwd[2] * 700;
  const t = SV_Move(eye, zero, zero, far, MOVE_NOMONSTERS, who);
  for (let k = 0; k < 3; k++) {
    scratch[k] = eye[k] + (far[k] - eye[k]) * t.fraction - fwd[k] * 24;
  }
  add("spot_look", "the spot the speaker is looking at", scratch);

  const x0 = eye[0] - dist(-1, 0);
  const x1 = eye[0] + dist(1, 0);
  const y0 = eye[1] - dist(0, -1);
  const y1 = eye[1] + dist(0, 1);
  const inset = 48;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const floor = o[2];
  if (x1 - x0 > 2 * inset + 64 && y1 - y0 > 2 * inset + 64) {
    add("spot_center", "the middle of the room the speaker is in", [
      cx,
      cy,
      floor,
    ]);
    add("spot_corner_ne", "the north-east corner of that room", [
      x1 - inset,
      y1 - inset,
      floor,
    ]);
    add("spot_corner_nw", "the north-west corner of that room", [
      x0 + inset,
      y1 - inset,
      floor,
    ]);
    add("spot_corner_se", "the south-east corner of that room", [
      x1 - inset,
      y0 + inset,
      floor,
    ]);
    add("spot_corner_sw", "the south-west corner of that room", [
      x0 + inset,
      y0 + inset,
      floor,
    ]);
  }
  return out;
}

/** The token a spot gets: it carries the point, which the model never sees */
export function spotToken(
  id: string,
  at: readonly [number, number, number],
): string {
  return `spot:${id}:${at.map((v) => Math.round(v)).join(",")}`;
}

/** The point inside a spot token, or null */
export function parseSpot(token: string): [number, number, number] | null {
  const m = /^spot:[a-z_]+:(-?\d+),(-?\d+),(-?\d+)$/.exec(token);
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * The targets of the companion: every player (to follow), the spots around
 * the speaker, and the nearest doors, buttons, items, the exit and monsters.
 * `tokenOf` names an entity as the world names it everywhere else.
 */
export function companionTargets(
  npc: edict_t,
  speaker: edict_t | null,
  tokenOf: (e: edict_t) => string,
  clean: (s: string, max: number) => string,
  wanted: readonly string[] = [],
): NpcTarget[] {
  const o = npc.v.origin;
  const near: NpcTarget[] = [];
  const counts = { door: 0, button: 0, item: 0, monster: 0, exit: 0 };
  const found: {
    t: NpcTarget;
    kind: keyof typeof counts;
    e: edict_t;
  }[] = [];
  const marks: {
    t: NpcTarget;
    key: string;
    e: edict_t | null;
    p: [number, number, number];
  }[] = [];
  for (let i = svs.maxclients + 1; i < sv.num_edicts; i++) {
    const e = sv.edicts![i];
    if (e.free) continue;
    const cls = str(e.v.classname);
    let kind: keyof typeof counts | null = null;
    // id's func_door sets its classname to "door" when it spawns
    if (cls === "door") kind = "door";
    else if (cls === "func_button") kind = "button";
    else if (cls === "trigger_changelevel") kind = "exit";
    else if (
      (e.v.flags & FL_MONSTER) !== 0 && cls.startsWith("monster_") &&
      e.v.health > 0
    ) kind = "monster";
    else if (isItem(cls) && e.v.model !== 0 && e.v.solid !== 0) kind = "item";
    if (kind === null) {
      const key = LANDMARKS[cls];
      if (key === undefined) continue;
      const c = center(e, scratch);
      const d = dist3(c, o);
      if (d > FAR) continue;
      const at = standPoint(c, o, MOVER_REACH);
      if (at === null) continue;
      marks.push({
        t: landmark(key, dist3(at, o), tokenOf(e)),
        key,
        e,
        p: [c[0], c[1], c[2]],
      });
      continue;
    }
    const c = center(e, scratch);
    const at = kind === "monster" ? null : standPoint(c, o);
    if (kind !== "monster" && at === null) continue;
    const d = dist3(c, o);
    if (d > FAR) continue;
    // "already there" is about where he would stand
    const here = at !== null ? dist3(at, o) : d;
    const keys = Math.trunc(e.v.items);
    const name = kind === "exit" ?
      "exit" :
      kind === "door" ?
      (keys & IT_KEY1) !== 0 ?
        "silver key door" :
        (keys & IT_KEY2) !== 0 ?
        "gold key door" :
        "door" :
      kind === "button" ?
      "button" :
      companionName(cls);
    found.push({
      kind,
      t: {
        token: tokenOf(e),
        kind: kind === "exit" ? "exit" : kind,
        name: clean(name, 32),
        description: clean(
          kind === "monster" ?
            `a ${name}, alive` :
            kind === "exit" ?
            "the way out of the level" :
            kind === "door" ?
            `a ${name}` :
            kind === "button" ?
            "a button" :
            `a ${name} lying on the floor`,
          120,
        ),
        distance: kind === "monster" ? d : here,
        inUse: false,
        slot: -1,
      },
      e,
    });
  }
  const lead: NpcTarget[] = [];
  for (let i = 0; i < svs.maxclients; i++) {
    const c = svs.clients![i];
    if (c == null || !c.active || !c.spawned || c.edict === null) continue;
    lead.push({
      token: tokenOf(c.edict),
      kind: "player",
      name: clean(c.name, 24) || "player",
      description:
        "a player; go with them, stay beside them and fight for them",
      distance: dist3(c.edict.v.origin, o),
      inUse: false,
      slot: i,
      id: `follow_player_${i + 1}`,
      follow: true,
    });
  }
  // The kinds the line names are not cut off by nearer things
  found.sort((a, b) =>
    Number(!wanted.includes(a.kind)) - Number(!wanted.includes(b.kind)) ||
    a.t.distance - b.t.distance
  );
  let taken = 0;
  for (const { t, kind, e } of found) {
    if (taken >= COMPANION_TARGET_MAX) break;
    taken++;
    if (kind === "door" || kind === "button" || kind === "exit") {
      relate(t, speaker, center(e, scratch), e);
    }
    counts[kind]++;
    t.id = kind === "exit" ? "exit" : `${kind}_${counts[kind]}`;
    if (kind === "exit" && counts.exit > 1) {
      t.id = `exit_${counts.exit}`;
    }
    near.push(t);
  }

  if (speaker !== null) {
    for (const s of companionSpots(speaker)) {
      if (!SV_NavCanReach(o, s.at, COMP_DENY)) continue;
      near.push({
        token: spotToken(s.id, s.at),
        kind: "spot",
        name: s.id.replace(/_/g, " "),
        description: s.what,
        distance: dist3(s.at, o),
        inUse: false,
        slot: -1,
        id: s.id,
      });
    }
  }
  for (const p of poolsNear(o)) {
    const at = p.at;
    const key = p.slime ? "slime" : "water";
    marks.push({
      t: landmark(key, dist3(at, o), spotToken("landmark", at)),
      key,
      e: null,
      p: at,
    });
  }
  const out: NpcTarget[] = [];
  const per: Record<string, number> = {};
  marks.sort((a, b) =>
    Number(!wanted.includes(a.key)) - Number(!wanted.includes(b.key)) ||
    a.t.distance - b.t.distance
  );
  for (const { t, key, e, p } of marks) {
    if (out.length >= LANDMARK_MAX) break;
    const n = per[key] ?? 0;
    if (n >= (wanted.includes(key) ? LANDMARK_WANTED : LANDMARK_KIND)) continue;
    per[key] = n + 1;
    t.id = `${key}_${n + 1}`;
    relate(t, speaker, p, e);
    out.push(t);
  }
  return [...lead, ...near, ...out];
}

/** What the model is told about his state */
export function companionStatus(
  npc: edict_t,
  nameOfPlayer: (e: edict_t) => string | null,
  nearestPlayer: () => edict_t | null,
): NpcCompanion {
  const acc = npc._fieldAccessor;
  const f = (name: string) => GetEdictFieldValue(npc, name);
  const mode = f("comp_mode");
  const lead = f("comp_leaderent");
  const enemy = f("comp_enemy");
  const m = mode !== null ? acc.getFloat(mode.ofs) : 0;
  let leader: string | null = null;
  const li = lead !== null ? acc.getInt32(lead.ofs) : 0;
  const le = li > 0 ? sv.edicts![li] : undefined;
  const lp = le !== undefined && !le.free ? le : nearestPlayer();
  if (lp !== null && lp !== undefined) leader = nameOfPlayer(lp);
  let what: string | null = null;
  const ei = enemy !== null ? acc.getInt32(enemy.ofs) : 0;
  const ee = ei > 0 ? sv.edicts![ei] : undefined;
  if (ee !== undefined && !ee.free && ee.v.health > 0) {
    what = companionName(str(ee.v.classname));
  }
  return {
    health: Math.max(0, Math.round(npc.v.health)),
    // companion.qc's Companion_Spawn
    maxHealth: 150,
    // 3: on his way to hand something over (COMP_GIVE)
    mode: m === 1 ? "hold" : m === 2 || m === 3 ? "goto" : "follow",
    leader,
    enemy: what,
  };
}

/**
 * Write the order for `token` into the companion: null holds his place, a
 * player is followed, a monster is killed, anything else is walked to. FALSE
 * when what it names is gone or has no way to it.
 */
export function companionGoal(
  npc: edict_t,
  token: string | null,
  tokenOf: (e: edict_t) => string,
): boolean {
  const order = GetEdictFieldValue(npc, "comp_order");
  const ent = GetEdictFieldValue(npc, "comp_orderent");
  const pos = GetEdictFieldValue(npc, "comp_orderpos");
  if (order === null || ent === null || pos === null) return false;
  const acc = npc._fieldAccessor;
  let kind = ORDER_HOLD;
  let index = 0;
  let at: [number, number, number] = [0, 0, 0];
  if (token !== null) {
    const spot = parseSpot(token);
    if (spot !== null) {
      kind = ORDER_GOTO;
      at = spot;
    } else {
      index = Number(token.split(":")[1]);
      if (token.startsWith("player:")) index += 1;
      const e = Number.isInteger(index) && index > 0 ?
        sv.edicts![index] :
        undefined;
      if (e === undefined || e.free || tokenOf(e) !== token) return false;
      if (index <= svs.maxclients) {
        const c = svs.clients![index - 1];
        if (c == null || !c.active || !c.spawned) return false;
        kind = ORDER_FOLLOW;
      } else if ((e.v.flags & FL_MONSTER) !== 0) {
        if (e.v.health <= 0) return false;
        kind = ORDER_ATTACK;
      } else {
        const p = standPoint(
          center(e, scratch),
          npc.v.origin,
          LANDMARKS[str(e.v.classname)] !== undefined ?
            MOVER_REACH :
            NODE_REACH,
        );
        if (p === null) return false;
        kind = ORDER_GOTO;
        at = p;
      }
    }
  }
  // a player's order, not an errand of his own
  setOwn(npc, 0, 0, null, 0);
  acc.setInt32(ent.ofs, index);
  acc.setVector(pos.ofs, at);
  acc.setFloat(order.ofs, kind);
  return true;
}

/** companion.qc's errand fields, written with an order */
function setOwn(
  npc: edict_t,
  errand: number,
  flags: number,
  face: readonly number[] | null,
  until: number,
): void {
  const set = (name: string, v: number) => {
    const f = GetEdictFieldValue(npc, name);
    if (f !== null) npc._fieldAccessor.setFloat(f.ofs, v);
  };
  set("comp_errand", errand);
  set("comp_flags", flags);
  set("comp_until", until);
  set("comp_done", 0);
  const f = GetEdictFieldValue(npc, "comp_facepos");
  if (f !== null) {
    npc._fieldAccessor.setVector(
      f.ofs,
      face === null ? [0, 0, 0] : [face[0], face[1], face[2]],
    );
  }
}

/** An order of his own (server/npc_initiative.ts) */
export interface OwnOrder {
  kind: "go" | "follow" | "attack" | "give";
  /** An edict: what to take or press, the monster, or the player */
  target: number;
  at: readonly number[] | null;
  flags: number;
  face: readonly number[] | null;
  secs: number;
}

const OWN_KIND = {
  go: ORDER_GOTO,
  follow: ORDER_FOLLOW,
  attack: ORDER_ATTACK,
  give: ORDER_GIVE,
} as const;

/** FALSE when this progs has no errands, or what the order names is gone */
export function companionOrder(npc: edict_t, o: OwnOrder): boolean {
  const order = GetEdictFieldValue(npc, "comp_order");
  const ent = GetEdictFieldValue(npc, "comp_orderent");
  const pos = GetEdictFieldValue(npc, "comp_orderpos");
  const errand = GetEdictFieldValue(npc, "comp_errand");
  if (order === null || ent === null || pos === null || errand === null) {
    return false;
  }
  if (o.target > 0) {
    const e = sv.edicts![o.target];
    if (e === undefined || e.free) return false;
  }
  // following is no errand: it has no end, and he is not brought back on it
  const own = o.kind === "follow" ? 0 : 1;
  setOwn(npc, own, o.flags, o.face, sv.time + o.secs);
  const nocatch = GetEdictFieldValue(npc, "comp_nocatch");
  if (nocatch !== null) {
    npc._fieldAccessor.setFloat(nocatch.ofs, sv.time + RETURN_S);
  }
  const acc = npc._fieldAccessor;
  acc.setInt32(ent.ofs, o.target);
  acc.setVector(
    pos.ofs,
    o.at === null ? [0, 0, 0] : [o.at[0], o.at[1], o.at[2]],
  );
  acc.setFloat(order.ofs, OWN_KIND[o.kind]);
  return true;
}
