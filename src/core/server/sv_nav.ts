// Origin: Icaro
// The server's walk graph, and the two builtins that give QuakeC a way along
// it. A game's QuakeC walks (walkmove, ten thinks a second); the engine, which
// has the map's graph (src/core/nav.ts), says where to walk next. FTEQW
// has the same split in route_calculate (engine/server/sv_move.c): the engine
// plans, with a mask of link kinds the walker refuses, and QuakeC walks the
// nodes. Here the answer is one waypoint at a time, so there is no callback:
//
//   vector(entity ent, vector dest, float deny) nav_next = #0:nav_next;
//     The next point to walk to on the way from ent to dest. dest itself when
//     they are at the same node or past the last one; '0 0 0' when there is
//     no path. `deny` is a mask of NAV_LINK_* flags (nav.ts) the path may not
//     use. Doors that open only with a key or by shooting are never used.
//   vector(entity leader, float mindist, float maxdist) nav_spot = #0:nav_spot;
//     A node mindist to maxdist from leader, on the same part of the map, that
//     no client can see, preferring the one behind leader; '0 0 0' if none.
//
// The graph is built on first use after a level loads (hundreds of
// milliseconds; 3.7 s on the largest LibreQuake maps), then kept for the
// level. A host that can keep files sets a NavCache (SV_SetNavCache): the
// graph is saved under the map's name, its BSP's hash and the skill, and read
// back on the next visit.

import { Con_DPrintf } from "../common.ts";
import { COM_LoadFile } from "../pak.ts";
import {
  Nav_Build,
  Nav_Components,
  Nav_Export,
  Nav_FindPathNodes,
  NAV_FORMAT,
  Nav_Import,
  NAV_LINK_DOOR,
  Nav_NearestNode,
  type NavGraph,
} from "../nav.ts";
import { G_EDICT, G_FLOAT, G_VECTOR } from "../progs/progs.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import { deathmatch, skill, sv, svs } from "./server.ts";
import { MOVE_NOMONSTERS, SV_MoveInto, trace_t } from "./world.ts";

/** A link the walker may not use costs this much more, so no real path does */
const BAN_COST = 1e6;

/** How far from a node an origin may be and still start or end a path there */
const NEAR_FROM = 128;
const NEAR_TO = 256;

/** How near a path node (units) counts as standing on it */
const AT_NODE = 40;

interface Level {
  world: object;
  graph: NavGraph | null;
  /** Milliseconds the build took */
  built_ms: number;
  components: Int32Array | null;
  /** deny mask -> link_cost with the banned links priced out */
  masked: Map<number, Float32Array>;
}

let level: Level | null = null;

/** Where a host keeps built graphs; load returns null for a miss */
export interface NavCache {
  load(key: string): Uint8Array | null;
  save(key: string, data: Uint8Array): void;
}
let nav_cache: NavCache | null = null;

/** Keep built graphs with `cache` (null for none). */
export function SV_SetNavCache(cache: NavCache | null): void {
  nav_cache = cache;
}

/** FNV-1a over a file's bytes, 8 hex digits */
function hashBytes(data: ArrayBuffer): string {
  const b = new Uint8Array(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) {
    h = Math.imul(h ^ b[i], 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The cache key of the loaded level, or null if its BSP can't be read */
function cacheKey(): string | null {
  const bsp = COM_LoadFile(sv.modelname);
  if (bsp === null) return null;
  return sv.name + "-" + hashBytes(bsp) + "-s" + ((skill.value + 0.5) | 0) +
    (deathmatch.value !== 0 ? "d" : "") + "-v" + NAV_FORMAT;
}

/** The last path an entity was given, so a walk is planned once, not per think */
interface Route {
  deny: number;
  from: number;
  to: number;
  count: number;
  nodes: Int32Array;
  pos: Float32Array;
}
const routes = new Map<number, Route>();

const scratch_trace = new trace_t();
const zero = new Float32Array(3);
const start = new Float32Array(3);
const end = new Float32Array(3);

/** Milliseconds the level's graph took to build, or -1 before it has */
export function SV_NavBuildMs(): number {
  return level !== null && level.graph !== null ? level.built_ms : -1;
}

/** The walk graph of the loaded level, built on first use; null if it can't be */
export function SV_NavGraph(): NavGraph | null {
  const world = sv.worldmodel;
  if (world === null || sv.active !== true) return null;
  if (level === null || level.world !== world) {
    level = {
      world,
      graph: null,
      built_ms: 0,
      components: null,
      masked: new Map(),
    };
    routes.clear();
    const t0 = performance.now();
    const key = nav_cache !== null ? cacheKey() : null;
    let cached = false;
    try {
      if (nav_cache !== null && key !== null) {
        const bytes = nav_cache.load(key);
        if (bytes !== null) level.graph = Nav_Import(bytes, world);
        cached = level.graph !== null;
      }
      if (level.graph === null) {
        level.graph = Nav_Build(world, {
          skill: (skill.value + 0.5) | 0,
          deathmatch: deathmatch.value !== 0,
        });
        if (nav_cache !== null && key !== null) {
          try {
            nav_cache.save(key, Nav_Export(level.graph));
          } catch { /* a cache that can't be written is only slower */ }
        }
      }
    } catch (e) {
      Con_DPrintf(
        "nav: no graph for " + sv.name + " (" +
          (e instanceof Error ? e.message : String(e)) + ")\n",
      );
    }
    level.built_ms = performance.now() - t0;
    if (level.graph !== null) {
      Con_DPrintf(
        "nav: " + sv.name + ": " + level.graph.node_count + " nodes in " +
          level.built_ms.toFixed(0) + " ms" + (cached ? " (saved)" : "") + "\n",
      );
    }
  }
  return level.graph;
}

/** link_cost with the links `deny` names, and key and shoot-only doors, priced out */
function maskedCosts(lv: Level, graph: NavGraph, deny: number): Float32Array {
  let m = lv.masked.get(deny);
  if (m === undefined) {
    m = new Float32Array(graph.link_cost);
    for (let l = 0; l < graph.link_count; l++) {
      const f = graph.link_flags[l];
      let ban = (f & deny) !== 0;
      if (!ban && (f & NAV_LINK_DOOR) !== 0) {
        const e = graph.link_ent[l];
        const opens = e >= 0 ? graph.ents[e]?.opens ?? null : null;
        ban = opens === "gold_key" || opens === "silver_key" ||
          opens === "shoot";
      }
      if (ban) m[l] += BAN_COST;
    }
    lv.masked.set(deny, m);
  }
  return m;
}

/** The route from `from` to `to` (nodes), planned afresh only when they change */
function routeFor(
  lv: Level,
  graph: NavGraph,
  index: number,
  from: number,
  to: number,
  deny: number,
): Route | null {
  let r = routes.get(index);
  if (r !== undefined && r.from === from && r.to === to && r.deny === deny) {
    return r.count > 0 ? r : null;
  }
  const base = graph.link_cost;
  graph.link_cost = maskedCosts(lv, graph, deny);
  let path;
  try {
    path = Nav_FindPathNodes(graph, from, to);
  } finally {
    graph.link_cost = base;
  }
  if (path === null || path.cost >= BAN_COST) {
    routes.set(index, {
      deny,
      from,
      to,
      count: 0,
      nodes: new Int32Array(0),
      pos: new Float32Array(0),
    });
    return null;
  }
  r = {
    deny,
    from,
    to,
    count: path.count,
    nodes: path.node.slice(0, path.count),
    pos: path.pos.slice(0, path.count * 3),
  };
  routes.set(index, r);
  return r;
}

/**
 * Whether a walker at `from` has a way to `dest` that `deny` (nav_next's mask)
 * leaves open: the server's own check, for what it offers a companion to go to.
 */
export function SV_NavCanReach(
  from: ArrayLike<number>,
  dest: ArrayLike<number>,
  deny: number,
): boolean {
  const graph = SV_NavGraph();
  if (graph === null || level === null) return false;
  const a = Nav_NearestNode(graph, from, NEAR_FROM);
  const b = Nav_NearestNode(graph, dest, NEAR_TO);
  if (a < 0 || b < 0) return false;
  if (a === b) return true;
  return routeFor(level, graph, -1, a, b, deny) !== null;
}

/** vector nav_next(entity ent, vector dest, float deny) */
export function PF_nav_next(): void {
  const ret = G_VECTOR(OFS_RETURN);
  ret[0] = ret[1] = ret[2] = 0;
  const graph = SV_NavGraph();
  if (graph === null || level === null) return;
  const ent = G_EDICT(OFS_PARM0);
  const dest = G_VECTOR(OFS_PARM1);
  const deny = G_FLOAT(OFS_PARM2) | 0;
  const o = ent.v.origin;

  const a = Nav_NearestNode(graph, o, NEAR_FROM);
  const b = Nav_NearestNode(graph, dest, NEAR_TO);
  if (a < 0 || b < 0) return;
  if (a === b) {
    ret[0] = dest[0];
    ret[1] = dest[1];
    ret[2] = dest[2];
    return;
  }
  const r = routeFor(level, graph, ent.index, a, b, deny);
  if (r === null) return;

  // The path node nearest the walker, then the one after it unless the walker
  // is not yet at it
  let k = 0;
  let best = Infinity;
  for (let i = 0; i < r.count; i++) {
    const dx = r.pos[i * 3] - o[0],
      dy = r.pos[i * 3 + 1] - o[1],
      dz = r.pos[i * 3 + 2] - o[2];
    const d = dx * dx + dy * dy + dz * dz * 0.25;
    if (d < best) {
      best = d;
      k = i;
    }
  }
  const dxy = Math.hypot(r.pos[k * 3] - o[0], r.pos[k * 3 + 1] - o[1]);
  const next = dxy < AT_NODE ? k + 1 : k;
  if (next >= r.count) {
    ret[0] = dest[0];
    ret[1] = dest[1];
    ret[2] = dest[2];
    return;
  }
  ret[0] = r.pos[next * 3];
  ret[1] = r.pos[next * 3 + 1];
  ret[2] = r.pos[next * 3 + 2];
}

/** Whether any client can see the point p (a trace from its eye) */
function seenByClient(p: Float32Array): boolean {
  if (svs.clients === null || sv.edicts === null) return false;
  for (let i = 0; i < svs.maxclients; i++) {
    const c = svs.clients[i];
    if (c === undefined || c.active !== true) continue;
    const e = sv.edicts[i + 1];
    if (e === undefined || e.free) continue;
    start[0] = e.v.origin[0] + e.v.view_ofs[0];
    start[1] = e.v.origin[1] + e.v.view_ofs[1];
    start[2] = e.v.origin[2] + e.v.view_ofs[2];
    SV_MoveInto(start, zero, zero, p, MOVE_NOMONSTERS, e, scratch_trace);
    if (scratch_trace.fraction === 1) return true;
  }
  return false;
}

/** vector nav_spot(entity leader, float mindist, float maxdist) */
export function PF_nav_spot(): void {
  const ret = G_VECTOR(OFS_RETURN);
  ret[0] = ret[1] = ret[2] = 0;
  const graph = SV_NavGraph();
  if (graph === null || level === null) return;
  const leader = G_EDICT(OFS_PARM0);
  const mind = G_FLOAT(OFS_PARM1);
  const maxd = G_FLOAT(OFS_PARM2);
  const o = leader.v.origin;
  const home = Nav_NearestNode(graph, o, NEAR_FROM);
  if (home < 0) return;
  level.components ??= Nav_Components(graph);
  const comp = level.components[home];

  // behind the leader: opposite its view direction on the floor plane
  const yaw = leader.v.angles[1] * Math.PI / 180;
  const fx = Math.cos(yaw), fy = Math.sin(yaw);

  let bestScore = -Infinity;
  let best = -1;
  const pos = graph.node_pos;
  for (let n = 0; n < graph.node_count; n++) {
    const dx = pos[n * 3] - o[0],
      dy = pos[n * 3 + 1] - o[1],
      dz = pos[n * 3 + 2] - o[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < mind || d > maxd) continue;
    if (level.components[n] !== comp) continue;
    // behind scores up to 1, far from mind and maxd edges scores a little
    const behind = d > 0 ? -(dx * fx + dy * fy) / d : 0;
    const score = behind - Math.abs(d - (mind + maxd) / 2) / (maxd - mind);
    if (score <= bestScore) continue;
    end[0] = pos[n * 3];
    end[1] = pos[n * 3 + 1];
    end[2] = pos[n * 3 + 2];
    if (seenByClient(end)) continue;
    bestScore = score;
    best = n;
  }
  if (best < 0) return;
  ret[0] = pos[best * 3];
  ret[1] = pos[best * 3 + 1];
  ret[2] = pos[best * 3 + 2];
}
