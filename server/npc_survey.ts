// Origin: Icaro
/**
 * The engine's side of the companion's own errands (server/npc_initiative.ts):
 * what is about that he or a player has seen, where he can walk to and back
 * from, cover and a flank, and the orders written to companion.qc.
 */
import {
  NAV_NODE_MOVER,
  NAV_NODE_SLIME,
  NAV_NODE_WATER,
} from "../src/core/nav.ts";
import { GetEdictFieldValue } from "../src/core/progs/pr_edict.ts";
import { type edict_t, PR_GetString } from "../src/core/progs/progs.ts";
import { sv, svs } from "../src/core/server/server.ts";
import { SV_NavCanReach, SV_NavGraph } from "../src/core/server/sv_nav.ts";
import { MOVE_NOMONSTERS, SV_Move } from "../src/core/server/world.ts";
import { COMP_DENY, companionOrder, standPoint } from "./npc_companion.ts";
import type { Body, Errand, Him, ItemKind, Thing } from "./npc_initiative.ts";
import type { MonsterFacts, PlayerFacts, TacticsFacts } from "./npc_tactics.ts";

type Vec = [number, number, number];

/** A thing is noticed once seen from this near */
const NOTICE = 1000;
/** And its way looked for once this near him or a player */
const CONSIDER = 1200;
/** A way found is trusted this long (ms) */
const WAY_MS = 4000;
/** Ways looked for in one scan: path finding is not free */
const WAYS_PER_LOOK = 6;
/** Door trigger fields reach 60 beyond the door, and his box 16 */
const DOOR_REACH = 72;
const STATE_BOTTOM = 1;
/** Cells of the places that have been visited */
const CELL = 256;

const ITEMS: Readonly<Record<string, ItemKind>> = {
  item_health: "health",
  item_shells: "shells",
  item_spikes: "nails",
  item_rockets: "rockets",
  item_cells: "cells",
  item_key1: "silver key",
  item_key2: "gold key",
  weapon_supershotgun: "supershotgun",
};

function str(ofs: number): string {
  return ofs ? PR_GetString(ofs) : "";
}

function center(e: edict_t): Vec {
  return [
    (e.v.absmin[0] + e.v.absmax[0]) / 2,
    (e.v.absmin[1] + e.v.absmax[1]) / 2,
    (e.v.absmin[2] + e.v.absmax[2]) / 2,
  ];
}

function distance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function cell(x: number, y: number, z: number): string {
  return `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${
    Math.floor(z / CELL)
  }`;
}

const AROUND = [[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]] as const;

const from = new Float32Array(3);
const to = new Float32Array(3);
const zero = new Float32Array(3);

/** Whether the world leaves a line from `a` to `b`, or only `at` is in it */
function clear(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  who: edict_t,
  at: edict_t | null = null,
): boolean {
  for (let k = 0; k < 3; k++) from[k] = a[k], to[k] = b[k];
  const t = SV_Move(from, zero, zero, to, MOVE_NOMONSTERS, who);
  return t.fraction >= 0.98 || (at !== null && t.ent === at);
}

function walkable(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return SV_NavCanReach(a, b, COMP_DENY);
}

export class EngineBody implements Body {
  private readonly noticed = new Set<number>();
  /** Doors seen open, by anyone: not news again once they close */
  private readonly opened = new Set<number>();
  private readonly visited = new Set<string>();
  private readonly ways = new Map<string, { at: Vec | null; when: number }>();
  private unexplored: { at: Vec | null; when: number } = {
    at: null,
    when: -Infinity,
  };

  constructor(private readonly companion: () => edict_t | null) {}

  reset(): void {
    this.noticed.clear();
    this.opened.clear();
    this.visited.clear();
    this.ways.clear();
    this.unexplored = { at: null, when: -Infinity };
  }

  private field(e: edict_t, name: string): number {
    const f = GetEdictFieldValue(e, name);
    return f === null ? 0 : e._fieldAccessor.getFloat(f.ofs);
  }

  private him(npc: edict_t): Him {
    const mode = this.field(npc, "comp_mode");
    const f = GetEdictFieldValue(npc, "comp_carry");
    const i = f === null ? 0 : npc._fieldAccessor.getInt32(f.ofs);
    const item = i > 0 ? sv.edicts![i] : undefined;
    return {
      alive: this.field(npc, "comp_dead") === 0,
      health: Math.max(0, npc.v.health),
      mode: mode === 1 ? "hold" : mode === 2 || mode === 3 ? "goto" : "follow",
      weapon: this.field(npc, "comp_weapon"),
      carrying: item === undefined || item.free ?
        null :
        ITEMS[str(item.v.classname)] ?? null,
    };
  }

  look(
    _facts: TacticsFacts,
    now: number,
  ): { him: Him; things: Thing[] } | null {
    const npc = this.companion();
    // a progs without errands (another game's): nothing to decide
    if (npc === null || GetEdictFieldValue(npc, "comp_errand") === null) {
      return null;
    }
    const players: edict_t[] = [];
    for (let i = 0; i < svs.maxclients; i++) {
      const c = svs.clients![i];
      if (c != null && c.active && c.spawned && c.edict !== null) {
        if (c.edict.v.health > 0) players.push(c.edict);
      }
    }
    if (players.length === 0) return null;
    const viewers = [...players, npc];
    for (const v of viewers) {
      const o = v.v.origin;
      this.visited.add(cell(o[0], o[1], o[2]));
    }
    const things: Thing[] = [];
    const doors: Vec[] = [];
    let ways = WAYS_PER_LOOK;
    const leader = players.reduce((a, b) =>
      distance(b.v.origin, npc.v.origin) < distance(a.v.origin, npc.v.origin) ?
        b :
        a
    );
    const sighted = (e: edict_t, i: number, at: Vec): boolean => {
      if (this.noticed.has(i)) return true;
      for (const v of viewers) {
        if (distance(v.v.origin, at) > NOTICE) continue;
        const eye = [v.v.origin[0], v.v.origin[1], v.v.origin[2] + 22];
        if (clear(eye, at, v, e)) {
          this.noticed.add(i);
          return true;
        }
      }
      return false;
    };
    /** Where he stands to reach it, when he can get there and back */
    const way = (
      key: string,
      goal: Vec,
      reach: number,
      fits: (at: Vec) => boolean,
    ): Vec | null => {
      const known = this.ways.get(key);
      if (known !== undefined && now - known.when < WAY_MS) return known.at;
      if (ways <= 0) return known?.at ?? null;
      ways--;
      const p = standPoint(goal, npc.v.origin, reach);
      const at = p !== null && fits(p) && walkable(p, leader.v.origin) ?
        p :
        null;
      this.ways.set(key, { at, when: now });
      return at;
    };
    for (let i = svs.maxclients + 1; i < sv.num_edicts; i++) {
      const e = sv.edicts![i];
      if (e.free || e === npc) continue;
      const cls = str(e.v.classname);
      let kind: Thing["kind"];
      let item: ItemKind | undefined;
      let reach = 160;
      if (cls === "door") {
        // shot, switched or one that starts open: not one to walk up to
        if (this.field(e, "state") !== STATE_BOTTOM) this.opened.add(i);
        if (
          e.v.health > 0 || e.v.targetname !== 0 ||
          (e.v.spawnflags & 1) !== 0 || this.opened.has(i)
        ) continue;
        // 8 and 16: DOOR_GOLD_KEY and DOOR_SILVER_KEY
        kind = (e.v.spawnflags & 24) !== 0 ? "locked" : "door";
        reach = 384;
      } else if (cls === "func_button") {
        if (e.v.health > 0 || this.field(e, "state") !== STATE_BOTTOM) continue;
        kind = "button";
      } else if (cls === "trigger_changelevel") {
        kind = "exit";
        reach = 384;
      } else if (cls === "item_weapon" || ITEMS[cls] !== undefined) {
        // taken ones are not solid triggers
        if (e.v.solid !== 1) continue;
        kind = "item";
        item = ITEMS[cls] ??
          ((e.v.spawnflags & 2) !== 0 ?
            "rockets" :
            (e.v.spawnflags & 4) !== 0 ?
            "nails" :
            "shells");
      } else continue;
      const at = center(e);
      if (!viewers.some((v) => distance(v.v.origin, at) <= CONSIDER)) continue;
      if (!sighted(e, i, at)) continue;
      if (kind === "locked") {
        things.push({ key: `${i}`, kind, index: i, at, origin: at });
        continue;
      }
      // the two leaves of one doorway are one door
      if (kind === "door") {
        if (doors.some((d) => distance(d, at) < 128)) continue;
        doors.push(at);
      }
      const stand = way(`${i}`, at, reach, (p) => {
        if (kind !== "door") return true;
        const dx = Math.max(e.v.absmin[0] - p[0], 0, p[0] - e.v.absmax[0]);
        const dy = Math.max(e.v.absmin[1] - p[1], 0, p[1] - e.v.absmax[1]);
        return Math.hypot(dx, dy) < DOOR_REACH;
      });
      if (stand === null) continue;
      // an item itself, when the node by it is close: that is where it is taken
      const spot: Vec = kind === "item" && distance(stand, at) < 64 ?
        [e.v.origin[0], e.v.origin[1], stand[2]] :
        stand;
      things.push({
        key: `${i}`,
        kind,
        index: i,
        at: spot,
        origin: at,
        item,
      });
    }
    const unseen = this.beyond(leader.v.origin, npc.v.origin, now);
    if (unseen !== null) {
      things.push({
        key: cell(unseen[0], unseen[1], unseen[2]),
        kind: "unexplored",
        index: 0,
        at: unseen,
        origin: unseen,
      });
    }
    return { him: this.him(npc), things };
  }

  /** The nearest place 500 to 900 from the leader that none of them has been */
  private beyond(
    leader: ArrayLike<number>,
    him: ArrayLike<number>,
    now: number,
  ): Vec | null {
    const u = this.unexplored;
    if (now - u.when < WAY_MS) return u.at;
    u.when = now;
    u.at = null;
    const graph = SV_NavGraph();
    if (graph === null) return null;
    const q = graph.node_pos;
    const found: { at: Vec; d: number }[] = [];
    for (let i = 0; i < graph.node_count; i++) {
      if (this.wet(graph.node_flags[i])) continue;
      const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2];
      const d = Math.hypot(x - leader[0], y - leader[1], z - leader[2]);
      if (d < 500 || d >= 900 || this.seenNear(x, y, z)) continue;
      found.push({ at: [x, y, z], d });
    }
    found.sort((a, b) => a.d - b.d);
    // the nearest he can walk to and back from, of a few spread among them
    for (let k = 0; k < found.length && k < 100; k += 20) {
      const { at } = found[k];
      if (walkable(him, at) && walkable(at, leader)) {
        u.at = at;
        break;
      }
    }
    return u.at;
  }

  private seenNear(x: number, y: number, z: number): boolean {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        if (this.visited.has(cell(x + i * CELL, y + j * CELL, z))) return true;
      }
    }
    return false;
  }

  private wet(flags: number): boolean {
    return (flags & (NAV_NODE_MOVER | NAV_NODE_WATER | NAV_NODE_SLIME)) !== 0;
  }

  /** The graph's dry nodes within `reach` of `at`, nearest first */
  private nodes(at: ArrayLike<number>, reach: number): Vec[] {
    const graph = SV_NavGraph();
    if (graph === null) return [];
    const q = graph.node_pos;
    const out: { p: Vec; d: number }[] = [];
    for (let i = 0; i < graph.node_count; i++) {
      if (this.wet(graph.node_flags[i])) continue;
      const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2];
      const d = Math.hypot(x - at[0], y - at[1], z - at[2]);
      if (d <= reach) out.push({ p: [x, y, z], d });
    }
    return out.sort((a, b) => a.d - b.d).map((n) => n.p);
  }

  private players(): edict_t[] {
    const out: edict_t[] = [];
    for (let i = 0; i < svs.maxclients; i++) {
      const c = svs.clients![i];
      if (c != null && c.active && c.edict !== null && c.edict.v.health > 0) {
        out.push(c.edict);
      }
    }
    return out;
  }

  cover(facts: TacticsFacts): Vec | null {
    const npc = this.companion();
    if (npc === null) return null;
    const threats = facts.monsters.filter((m) => m.awake && m.seen).slice(0, 3);
    if (threats.length === 0) return null;
    const players = this.players();
    let tries = 0;
    for (const p of this.nodes(npc.v.origin, 450)) {
      if (!players.some((e) => distance(e.v.origin, p) < 700)) continue;
      // hidden there and a step either way, as he stops near it, not on it
      const hidden = threats.every((m) =>
        AROUND.every(([x, y]) =>
          !clear(
            [m.origin[0], m.origin[1], m.origin[2] + 24],
            [p[0] + x, p[1] + y, p[2] + 16],
            npc,
          )
        )
      );
      if (!hidden) continue;
      if (walkable(npc.v.origin, p)) return p;
      if (++tries > 6) break;
    }
    return null;
  }

  flank(m: MonsterFacts, player: PlayerFacts): Vec | null {
    const npc = this.companion();
    if (npc === null) return null;
    const ax = player.origin[0] - m.origin[0];
    const ay = player.origin[1] - m.origin[1];
    const al = Math.hypot(ax, ay);
    if (al < 64) return null;
    let tries = 0;
    for (const p of this.nodes(npc.v.origin, 500)) {
      const bx = p[0] - m.origin[0], by = p[1] - m.origin[1];
      const d = Math.hypot(bx, by);
      if (d < 128 || d > 450) continue;
      const cos = (ax * bx + ay * by) / (al * d);
      // 60 to 150 degrees off the player's line
      if (cos > 0.5 || cos < -0.87) continue;
      if (!clear([p[0], p[1], p[2] + 22], m.origin, npc)) continue;
      if (walkable(npc.v.origin, p) && walkable(p, player.origin)) return p;
      if (++tries > 6) break;
    }
    return null;
  }

  run(o: Errand): boolean {
    const npc = this.companion();
    if (npc === null) return false;
    const target = o.player !== undefined ?
      Number(o.player.split(":")[1]) + 1 :
      o.target ?? 0;
    return companionOrder(npc, {
      kind: o.kind,
      target,
      at: o.at ?? null,
      flags: o.flags ?? 0,
      face: o.face ?? null,
      secs: o.secs,
    });
  }

  release(): void {
    const npc = this.companion();
    if (npc === null) return;
    companionOrder(npc, {
      kind: "follow",
      target: 0,
      at: null,
      flags: 0,
      face: null,
      secs: 0,
    });
  }

  done(): number {
    const npc = this.companion();
    if (npc === null) return 0;
    const f = GetEdictFieldValue(npc, "comp_done");
    if (f === null) return 0;
    const v = npc._fieldAccessor.getFloat(f.ofs);
    if (v !== 0) npc._fieldAccessor.setFloat(f.ofs, 0);
    return v;
  }
}
