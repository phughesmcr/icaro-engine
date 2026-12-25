// Origin: Icaro
// Navigation graph for agents: walkable points sampled from a map's BSP,
// linked where the player can walk or drop between them, with A* queries.
//
// Web-only addition: not in id's C. Quake has no navigation mesh (the 2021
// rerelease's bot .nav files, src/fs/nav/kex_nav.ts, are commercial
// data and cover only its own maps), so the graph is generated here from the
// loaded world model, at map load in agent games
// (apps/headless/agent/level_graph.ts builds it on the level
// event, and apps/headless/agent/macros.ts's goto follows it).
// Nothing here touches window or document.
//
// How the graph is built (navBuild):
//   1. Floor faces (plane normal z > 0.7, not sky or liquid) of the world,
//      and the tops of doors and plats in their map positions, are sampled
//      on a grid (opts.grid, default 32 units). Each sample is settled onto
//      the floor with a hull 1 (player box) trace, and dropped if the player
//      box doesn't fit there. Samples nudged up to 16 units from the grid
//      point keep narrow places connected.
//   2. Each node is linked to the nodes in the 8 neighbouring grid cells
//      that the player can walk to, when a query first reaches it: most of a
//      large map's floor can be out of the player's reach (terrain under the
//      sky, say), and links cost far more than nodes. The move is simulated in steps of at
//      most 16 units (step up 18, move, settle down), as SV_StepMove does,
//      so stairs work and gaps in the floor break the link. A walk that
//      falls more than 18 units is a drop: a one-way link. From a node in
//      liquid, a higher neighbour near the surface is a swim link. A
//      neighbour the walk can't reach may be a jump link: up a ledge of up
//      to opts.jump (40) units, or over a short gap.
//   3. Entities from the entity lump mark nodes and links: func_door and
//      func_door_secret (links through a closed door's position), func_plat
//      (ride links between the plat's top and bottom positions),
//      trigger_teleport (links to the destination), trigger_changelevel
//      (exit nodes) and func_button (nodes that touch one).
//
// Brush entities are not in the world's clipping hull, so traces check
// their submodel hulls too: func_wall always blocks; doors and plats are
// only floors (a closed door doesn't block a link through it, but a bridge
// can be walked on), and a lowered plat also blocks nodes inside it.
//
// Coordinates are player origins (feet + 24), as the server stores them.
//
// Queries (navFindPath, navNearestNode) use scratch arrays owned by the graph,
// and allocate only to make room for the links they add. The path they return
// is overwritten by the next query on the same graph.

import {
  svHullPointContents,
  svRecursiveHullCheck,
} from "../../../src/sim/world_hull.ts";
import { Trace } from "../../../src/sim/trace.ts";
import { STEPSIZE } from "../../../src/sim/limits.ts";
import type { Hull } from "../../../src/sim/model/types_brush.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import { playerMaxs, playerMins } from "../../../src/sim/pmove/pmove_state.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import {
  SPAWNFLAG_NOT_DEATHMATCH,
  SPAWNFLAG_NOT_EASY,
  SPAWNFLAG_NOT_HARD,
  SPAWNFLAG_NOT_MEDIUM,
} from "../../../src/sim/edict_constants.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
} from "../../../src/sim/model/types_brush.ts";
import { surfaceVertex } from "../../../src/sim/model/types.ts";

// Node flags
export const NAV_NODE_WATER = 1; // origin is in liquid
export const NAV_NODE_SLIME = 2; // feet are in slime
export const NAV_NODE_DOOR = 4; // player box touches a door's closed position
export const NAV_NODE_PLAT = 8; // stands on a plat (top or bottom position)
export const NAV_NODE_TELEPORT = 16; // inside a trigger_teleport
export const NAV_NODE_EXIT = 32; // inside a trigger_changelevel
export const NAV_NODE_BUTTON = 64; // player box touches a func_button
export const NAV_NODE_MOVER = 128; // stands on a door or plat, not the world

// Link flags
export const NAV_LINK_DROP = 1; // falls more than a step: one-way
export const NAV_LINK_DOOR = 2; // passes through a door's closed position
export const NAV_LINK_PLAT = 4; // rides a plat up or down
export const NAV_LINK_TELEPORT = 8; // through a teleporter
export const NAV_LINK_MOVER = 16; // walks on a door or plat (a bridge)
export const NAV_LINK_SLIME = 32; // touches slime
export const NAV_LINK_WATER = 64; // touches water
export const NAV_LINK_SWIM = 128; // swims up out of liquid
export const NAV_LINK_EXIT = 256; // passes through a trigger_changelevel
export const NAV_LINK_JUMP = 512; // needs a jump (up a ledge or over a gap)

const SUBSTEP = 16; // longest walk simulation step
const FLOOR_Z = 0.7; // steepest walkable plane, as in svFlyMove
const MAX_WATER_DROP = 4096; // longest fall or sink into liquid linked

// doors.qc
const DOOR_GOLD_KEY = 8;
const DOOR_SILVER_KEY = 16;
const SECRET_YES_SHOOT = 16;

// Clip kinds
const CLIP_STATIC = 0; // blocks moves and fits (func_wall)
const CLIP_MOVER = 1; // a floor only: ignored when a trace starts inside it

/** navBuild options; any left out take DEFAULT_OPTS */
interface NavOpts {
  grid?: number;
  maxdrop?: number;
  jump?: number;
  skill?: number;
  deathmatch?: boolean;
}

/** navBuild options with the defaults filled in */
interface NavOptsFull {
  grid: number;
  maxdrop: number;
  jump: number;
  skill: number;
  deathmatch: boolean;
}

/** How a door or plat is opened (doorOpens) */
type NavOpens =
  | "trigger_or_shoot"
  | "trigger"
  | "shoot"
  | "gold_key"
  | "silver_key"
  | "touch";

/** An entity that targets a door or plat */
interface NavActivator {
  classname: string;
  /** its index in NavGraph.ents, or -1 */
  ent: number;
  message: string | null;
  /** its brush submodel (*n), or -1 */
  model: number;
}

/** An entity of the map the graph marks (NAV_CLASSES) */
export interface NavEnt {
  classname: string;
  targetname: string | null;
  target: string | null;
  /** brush submodel (*n), or -1 */
  model: number;
  origin: number[];
  /** the submodel's box in map position; null without one */
  mins: number[] | null;
  maxs: number[] | null;
  opens: NavOpens | null;
  activators: NavActivator[];
  map: string | null;
  message: string | null;
  /** func_plat: how far it lowers */
  drop?: number;
  /** info_teleport_destination: where the player lands */
  dest?: number[];
  /** the nodes it marks (markOrder classes only) */
  nodes?: number;
  /** trigger_teleport: the node at its destination, or -1; unset if it has no target */
  destNode?: number;
}

/** The path a query returns, overwritten by the next query on its graph */
interface NavPath {
  count: number;
  cost: number;
  node: Int32Array;
  /** xyz triples */
  pos: Float32Array;
  /** the link flags used to reach each waypoint */
  flags: Uint16Array;
}

/** What queries go around if they can (NavGraph.avoid) */
interface NavAvoid {
  /** NavGraph.ents indices: the links through them, and into nodes they mark */
  readonly ents: readonly number[];
  readonly links: readonly number[];
  /** what each adds to a link's cost */
  readonly cost: number;
}

/**
 * A walk graph (navBuild). Node n's links are linkStart[n] up to linkEnd[n];
 * both are -1 until a query or navLinkAll links it. Cells are CSR arrays.
 */
export interface NavGraph {
  name: string;
  grid: number;
  opts: NavOptsFull;
  nodeCount: number;
  nodePos: Float32Array;
  nodeFlags: Uint8Array;
  nodeEnt: Int16Array;
  /** the links so far: the arrays below can be longer */
  linkCount: number;
  linkStart: Int32Array;
  linkEnd: Int32Array;
  linkTo: Int32Array;
  linkFlags: Uint16Array;
  linkEnt: Int16Array;
  linkCost: Float32Array;
  avoid: NavAvoid | null;
  ents: NavEnt[];
  cellX0: number;
  cellY0: number;
  cellW: number;
  cellH: number;
  cellStart: Int32Array;
  cellNodes: Int32Array;
  worldmodel: Model;
  buildMs: number;
  traces: number;
  _g: Float32Array;
  _parent: Int32Array;
  _plink: Int32Array;
  _stamp: Uint32Array;
  _closed: Uint32Array;
  _gen: number;
  _heapNode: Int32Array;
  _heapF: Float32Array;
  /** adds the links of a node that has none yet */
  _link: (node: number) => void;
  path: NavPath;
}

/** An entity lump entry: its keys and values */
type NavLumpEnt = Record<string, string>;

/** A brush entity's clipping hull, as the traces test it */
interface NavClip {
  ent: number;
  kind: number;
  headnode: number;
  offset: Float32Array;
  emins: Float32Array;
  emaxs: Float32Array;
  blocksFit: boolean;
  platLow: boolean;
}

/** The clips near each square of the map, so a trace needn't test them all */
interface NavClipIndex {
  readonly x0: number;
  readonly y0: number;
  readonly w: number;
  readonly h: number;
  /** by square: indices into bClips, ascending */
  readonly cells: (readonly number[])[];
  /** every index, for a trace longer than CLIP_REACH */
  readonly all: readonly number[];
}

const FIRST_LINKS = 1024; // room for links and the open list, doubled as needed
const CLIP_CELL = 256; // side of an index square, units
const CLIP_REACH = 128; // the widest trace looked up; build traces cross a grid step or two

const DEFAULT_OPTS: NavOptsFull = {
  grid: 32, // sample spacing, units
  maxdrop: 256, // longest drop linked (fall damage starts near 270)
  jump: 40, // highest jump linked (a standing jump peaks near 45); 0 for none
  skill: 1, // entity lump filter, as edLoadFromFile
  deathmatch: false,
};

// TRACES (sampling and linking)

// TypeScript keeps a narrowed tr.startsolid across navTrace() calls, so a
// check after an earlier "=== true" one reads it as a plain boolean
const tr = new Trace();
const trSub = new Trace();
const tStart = new Float32Array(3);
const tEnd = new Float32Array(3);
const tStartL = new Float32Array(3);
const tEndL = new Float32Array(3);
const tPoint = new Float32Array(3);

// Build context: set by navBuild for the traces below, which run only
// inside it (so they read the hulls with !)
let bHull1: Hull | null = null;
let bHull0: Hull | null = null;
let bClips: readonly NavClip[] = [];
let bClipIndex: NavClipIndex | null = null;
let traceHitClip = -1; // clip the last trace stopped on, -1 for the world

/** Points the traces below at a map, until clearTraceWorld */
function setTraceWorld(
  worldmodel: Model,
  clips: readonly NavClip[],
  index: NavClipIndex,
): void {
  bHull1 = worldmodel.hulls[1];
  bHull0 = worldmodel.hulls[0];
  bClips = clips;
  bClipIndex = index;
}

/** Lets go of the map, so one that has ended can be freed */
function clearTraceWorld(): void {
  bHull1 = null;
  bHull0 = null;
  bClips = [];
  bClipIndex = null;
}

/** Indexes clips by the CLIP_CELL squares their boxes touch */
function indexClips(
  clips: readonly NavClip[],
  mins: Vec3Read,
  maxs: Vec3Read,
): NavClipIndex {
  const x0 = Math.floor(mins[0] / CLIP_CELL);
  const y0 = Math.floor(mins[1] / CLIP_CELL);
  const w = Math.floor(maxs[0] / CLIP_CELL) - x0 + 1;
  const h = Math.floor(maxs[1] / CLIP_CELL) - y0 + 1;
  const cells = Array.from({ length: w * h }, (): number[] => []);
  for (const [i, { emins, emaxs }] of clips.entries()) {
    // CLIP_REACH wider on the low side: clipsNear looks up a trace's low corner
    const cx1 = clipCell(emaxs[0], x0, w), cy1 = clipCell(emaxs[1], y0, h);
    for (let cy = clipCell(emins[1] - CLIP_REACH, y0, h); cy <= cy1; cy++) {
      for (let cx = clipCell(emins[0] - CLIP_REACH, x0, w); cx <= cx1; cx++) {
        cells[cx + cy * w].push(i);
      }
    }
  }
  return { x0, y0, w, h, cells, all: [...clips.keys()] };
}

/** The index column (or row) of a coordinate; those outside go to the edge */
function clipCell(v: number, first: number, count: number): number {
  return Math.min(Math.max(Math.floor(v / CLIP_CELL) - first, 0), count - 1);
}

/** The clips a trace within these bounds could touch, in bClips' order */
function clipsNear(
  index: NavClipIndex,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): readonly number[] {
  if (x1 - x0 > CLIP_REACH || y1 - y0 > CLIP_REACH) return index.all;
  return index.cells[
    clipCell(x0, index.x0, index.w) + clipCell(y0, index.y0, index.h) * index.w
  ];
}

function traceReset(t: Trace, end: Vec3Read): void {
  t.allsolid = true;
  t.startsolid = false;
  t.inopen = false;
  t.inwater = false;
  t.fraction = 1;
  t.endpos[0] = end[0];
  t.endpos[1] = end[1];
  t.endpos[2] = end[2];
  t.plane.normal[0] = 0;
  t.plane.normal[1] = 0;
  t.plane.normal[2] = 0;
  t.plane.dist = 0;
  t.ent = null;
}

// Player-box trace from tStart to tEnd against the world and the clips
// (movers too when movers is true). The result is in tr; traceHitClip
// says what it stopped on. Like svMoveInto with MOVE_NOMONSTERS, but on
// submodel hulls straight from the world model, so no server is needed.
function navTrace(movers: boolean): void {
  traceReset(tr, tEnd);
  traceHitClip = -1;
  svRecursiveHullCheck(
    bHull1!,
    bHull1!.firstclipnode,
    0,
    1,
    tStart,
    tEnd,
    tr,
  );
  if (tr.allsolid === true || tr.startsolid === true) {
    return;
  }

  const lo0 = Math.min(tStart[0], tEnd[0]),
    hi0 = Math.max(tStart[0], tEnd[0]);
  const lo1 = Math.min(tStart[1], tEnd[1]),
    hi1 = Math.max(tStart[1], tEnd[1]);
  const lo2 = Math.min(tStart[2], tEnd[2]),
    hi2 = Math.max(tStart[2], tEnd[2]);
  const near = clipsNear(bClipIndex!, lo0, hi0, lo1, hi1);
  for (let n = 0; n < near.length; n++) {
    const i = near[n];
    const c = bClips[i];
    if (c.kind === CLIP_MOVER && movers !== true) {
      continue;
    }
    if (
      hi0 < c.emins[0] || lo0 > c.emaxs[0] || hi1 < c.emins[1] ||
      lo1 > c.emaxs[1] || hi2 < c.emins[2] || lo2 > c.emaxs[2]
    ) {
      continue;
    }

    for (let k = 0; k < 3; k++) {
      tStartL[k] = tStart[k] - c.offset[k];
      tEndL[k] = tEnd[k] - c.offset[k];
    }

    traceReset(trSub, tEndL);
    svRecursiveHullCheck(
      bHull1!,
      c.headnode,
      0,
      1,
      tStartL,
      tEndL,
      trSub,
    );
    if (trSub.startsolid === true) {
      if (c.kind === CLIP_MOVER) {
        continue; // inside a door: it will open (or is the floor of another)
      }
      tr.startsolid = true;
      tr.fraction = 0;
      tr.endpos[0] = tStart[0];
      tr.endpos[1] = tStart[1];
      tr.endpos[2] = tStart[2];
      traceHitClip = i;
      return;
    }

    if (trSub.fraction < tr.fraction) {
      tr.fraction = trSub.fraction;
      tr.endpos[0] = trSub.endpos[0] + c.offset[0];
      tr.endpos[1] = trSub.endpos[1] + c.offset[1];
      tr.endpos[2] = trSub.endpos[2] + c.offset[2];
      tr.plane.normal[0] = trSub.plane.normal[0];
      tr.plane.normal[1] = trSub.plane.normal[1];
      tr.plane.normal[2] = trSub.plane.normal[2];
      traceHitClip = i;
    }
  }
}

// True if the player box fits at p: not in the world, a func_wall or a
// lowered plat
function navFits(p: Vec3Read): boolean {
  if (
    svHullPointContents(bHull1!, bHull1!.firstclipnode, p) === CONTENTS_SOLID
  ) {
    return false;
  }

  const near = clipsNear(bClipIndex!, p[0], p[0], p[1], p[1]);
  for (let n = 0; n < near.length; n++) {
    const c = bClips[near[n]];
    if (c.blocksFit !== true) {
      continue;
    }
    if (
      p[0] < c.emins[0] || p[0] > c.emaxs[0] || p[1] < c.emins[1] ||
      p[1] > c.emaxs[1] || p[2] < c.emins[2] || p[2] > c.emaxs[2]
    ) {
      continue;
    }
    tPoint[0] = p[0] - c.offset[0];
    tPoint[1] = p[1] - c.offset[1];
    tPoint[2] = p[2] - c.offset[2];
    if (
      svHullPointContents(bHull1!, c.headnode, tPoint) === CONTENTS_SOLID
    ) {
      return false;
    }
  }

  return true;
}

function pointContents0(x: number, y: number, z: number): number {
  tPoint[0] = x;
  tPoint[1] = y;
  tPoint[2] = z;
  return svHullPointContents(bHull0!, bHull0!.firstclipnode, tPoint);
}

function isLiquid(c: number): boolean {
  return c <= CONTENTS_WATER && c !== CONTENTS_SOLID;
}

// ENTITY LUMP

// The entity lump as a list of key/value objects (edParseEdict's input)
function parseEntities(text: string | null | undefined): NavLumpEnt[] {
  const out: NavLumpEnt[] = [];
  if (text === null || text === undefined) {
    return out;
  }

  const re = /"([^"]*)"|([{}])/g;
  let cur: NavLumpEnt | null = null,
    key: string | null = null,
    m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[2] === "{") {
      cur = {};
      key = null;
    } else if (m[2] === "}") {
      if (cur !== null) {
        out.push(cur);
      }
      cur = null;
    } else if (cur !== null) {
      if (key === null) {
        key = m[1];
      } else {
        cur[key] = m[1];
        key = null;
      }
    }
  }

  return out;
}

// edLoadFromFile's skill and deathmatch filter
function entitySpawns(e: NavLumpEnt, opts: NavOptsFull): boolean {
  const sf = e.spawnflags !== undefined ? (parseInt(e.spawnflags) | 0) : 0;
  if (opts.deathmatch === true) {
    return (sf & SPAWNFLAG_NOT_DEATHMATCH) === 0;
  }
  if (opts.skill === 0) {
    return (sf & SPAWNFLAG_NOT_EASY) === 0;
  }
  if (opts.skill === 1) {
    return (sf & SPAWNFLAG_NOT_MEDIUM) === 0;
  }
  return (sf & SPAWNFLAG_NOT_HARD) === 0;
}

function parseVec(s: string | undefined): number[] {
  const v = [0, 0, 0];
  if (s === undefined) {
    return v;
  }
  const p = s.trim().split(/\s+/);
  for (let i = 0; i < 3 && i < p.length; i++) {
    v[i] = Number(p[i]) || 0;
  }
  return v;
}

// How a door or plat is opened, from doors.qc and plats.qc spawn functions
function doorOpens(e: NavLumpEnt): NavOpens {
  const sf = e.spawnflags !== undefined ? (parseInt(e.spawnflags) | 0) : 0;
  if (e.classname === "func_door_secret") {
    if (e.targetname !== undefined) {
      return (sf & SECRET_YES_SHOOT) !== 0 ? "trigger_or_shoot" : "trigger";
    }
    return "shoot";
  }

  if (e.classname === "func_door") {
    if ((sf & DOOR_GOLD_KEY) !== 0) {
      return "gold_key";
    }
    if ((sf & DOOR_SILVER_KEY) !== 0) {
      return "silver_key";
    }
    if (e.health !== undefined && Number(e.health) > 0) {
      return "shoot";
    }
  }

  return e.targetname !== undefined ? "trigger" : "touch";
}

const NAV_CLASSES = new Set([
  "func_door",
  "func_door_secret",
  "func_plat",
  "func_button",
  "func_wall",
  "trigger_teleport",
  "info_teleport_destination",
  "trigger_changelevel",
]);

// BUILD

// Vertices of surface s in the xy plane, into xs/ys; returns the count
function surfacePolygon(
  model: Model,
  s: number,
  xs: Float64Array,
  ys: Float64Array,
): number {
  const n = model.surfaces!.numedges[s];
  for (let i = 0; i < n; i++) {
    const v = surfaceVertex(model, s, i, 1);
    xs[i] = model.vertexes![v];
    ys[i] = model.vertexes![v + 1];
  }

  return n;
}

// Point in a convex polygon (either winding), edges included
function inPolygon(
  xs: Float64Array,
  ys: Float64Array,
  n: number,
  x: number,
  y: number,
): boolean {
  let pos = false, neg = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const c = (xs[i] - xs[j]) * (y - ys[j]) - (ys[i] - ys[j]) * (x - xs[j]);
    if (c > 0.01) pos = true;
    else if (c < -0.01) neg = true;
    if (pos === true && neg === true) {
      return false;
    }
  }

  return true;
}

// Nudges tried when the player doesn't fit at a grid point
const NUDGES = [
  0,
  0,
  8,
  0,
  -8,
  0,
  0,
  8,
  0,
  -8,
  8,
  8,
  -8,
  8,
  8,
  -8,
  -8,
  -8,
  16,
  0,
  -16,
  0,
  0,
  16,
  0,
  -16,
];
const MAX_NUDGE = Math.max(...NUDGES); // on either axis

/**
 * Builds the walk graph for a loaded brush model (sv.worldmodel or
 * cl.worldmodel). opts: grid (32), maxdrop (256), jump (40), skill (1),
 * deathmatch (false).
 */
export function navBuild(
  worldmodel: Model,
  opts: NavOpts = {},
): NavGraph {
  const t0 = performance.now();
  const o = { ...DEFAULT_OPTS, ...opts };
  const G = o.grid;

  // entities
  const lump = parseEntities(worldmodel.entities);
  const ents: NavEnt[] = [];
  const byTargetname = new Map<string, number[]>();
  const lumpToEnt = new Map<number, number>();
  for (let i = 0; i < lump.length; i++) {
    const e = lump[i];
    if (NAV_CLASSES.has(e.classname) !== true || entitySpawns(e, o) !== true) {
      continue;
    }

    const rec: NavEnt = {
      classname: e.classname,
      targetname: e.targetname !== undefined ? e.targetname : null,
      target: e.target !== undefined ? e.target : null,
      model: -1,
      origin: parseVec(e.origin),
      mins: null,
      maxs: null,
      opens: null,
      activators: [],
      map: e.map !== undefined ? e.map : null,
      message: e.message !== undefined ? e.message : null,
    };

    if (e.model !== undefined && e.model.charAt(0) === "*") {
      const n = parseInt(e.model.slice(1));
      const sm = worldmodel.submodels![n]; // a loaded brush model
      if (n > 0 && sm !== undefined) {
        rec.model = n;
        rec.mins = [
          sm.mins[0] + rec.origin[0],
          sm.mins[1] + rec.origin[1],
          sm.mins[2] + rec.origin[2],
        ];
        rec.maxs = [
          sm.maxs[0] + rec.origin[0],
          sm.maxs[1] + rec.origin[1],
          sm.maxs[2] + rec.origin[2],
        ];
      }
    }

    if (rec.mins === null && rec.classname !== "info_teleport_destination") {
      continue;
    }

    if (
      rec.classname === "func_door" || rec.classname === "func_door_secret" ||
      rec.classname === "func_plat"
    ) {
      rec.opens = doorOpens(e);
    }

    if (rec.classname === "func_plat") {
      // plats.qc: pos2_z = origin_z - height, or size_z - 8
      // (a height of 0 counts as unset, as in the QuakeC's if ( self.height ))
      const h = e.height !== undefined && Number(e.height) !== 0 ?
        Number(e.height) :
        (rec.maxs![2] - rec.mins![2]) - 8; // a plat has a submodel (above)
      rec.drop = h;
    }

    if (rec.classname === "info_teleport_destination") {
      // misc.qc / triggers.qc: origin + '0 0 27', then the player is
      // put 32 units forward along mangle
      const yaw = e.angle !== undefined ?
        Number(e.angle) :
        (e.mangle !== undefined ?
          parseVec(e.mangle)[1] :
          parseVec(e.angles)[1]);
      const a = yaw * Math.PI / 180;
      rec.dest = [
        rec.origin[0] + 32 * Math.cos(a),
        rec.origin[1] + 32 * Math.sin(a),
        rec.origin[2] + 27,
      ];
    }

    lumpToEnt.set(i, ents.length);
    if (rec.targetname !== null) {
      if (byTargetname.has(rec.targetname) !== true) {
        byTargetname.set(rec.targetname, []);
      }
      byTargetname.get(rec.targetname)!.push(ents.length); // set above
    }

    ents.push(rec);
  }

  // Who fires each door or plat: any lump entity that targets it
  for (let i = 0; i < lump.length; i++) {
    const e = lump[i];
    if (entitySpawns(e, o) !== true) {
      continue;
    }
    for (const key of ["target", "killtarget"]) {
      const list = e[key] !== undefined ? byTargetname.get(e[key]) : undefined;
      if (list === undefined) {
        continue;
      }
      const me = lumpToEnt.get(i);
      for (const j of list) {
        const rec = ents[j];
        if (rec.opens === null) {
          continue;
        }
        rec.activators.push({
          classname: e.classname,
          ent: me !== undefined ? me : -1,
          message: e.message !== undefined ? e.message : null,
          model: e.model !== undefined && e.model.charAt(0) === "*" ?
            parseInt(e.model.slice(1)) :
            -1,
        });
      }
    }
  }

  // clipping hulls of brush entities
  const clips: NavClip[] = [];
  function addClip(
    ent: number,
    kind: number,
    dz: number,
    blocksFit: boolean,
  ): void {
    const rec = ents[ent];
    const sm = worldmodel.submodels![rec.model];
    const offset = new Float32Array([
      rec.origin[0],
      rec.origin[1],
      rec.origin[2] + dz,
    ]);
    // hull 1 solids grow by the player box: mins - VEC_HULL_MAX, maxs - VEC_HULL_MIN
    const emins = new Float32Array(3), emaxs = new Float32Array(3);
    for (let k = 0; k < 3; k++) {
      emins[k] = sm.mins[k] + offset[k] - playerMaxs[k] - 1;
      emaxs[k] = sm.maxs[k] + offset[k] - playerMins[k] + 1;
    }

    clips.push({
      ent,
      kind,
      headnode: sm.headnode[1],
      offset,
      emins,
      emaxs,
      blocksFit,
      platLow: dz !== 0,
    });
  }

  for (let i = 0; i < ents.length; i++) {
    const c = ents[i].classname;
    if (c === "func_wall") {
      addClip(i, CLIP_STATIC, 0, true);
    } else if (c === "func_door" || c === "func_door_secret") {
      addClip(i, CLIP_MOVER, 0, false);
    } else if (c === "func_plat") {
      addClip(i, CLIP_MOVER, 0, false);
      addClip(i, CLIP_MOVER, -ents[i].drop!, true); // set for every plat
    }
  }

  const wmins = worldmodel.mins, wmaxs = worldmodel.maxs;
  const clipIndex = indexClips(clips, wmins, wmaxs);
  setTraceWorld(worldmodel, clips, clipIndex);

  // sample floors
  const gx0 = Math.floor(wmins[0] / G) - 1, gy0 = Math.floor(wmins[1] / G) - 1;
  const gw = Math.floor(wmaxs[0] / G) + 2 - gx0,
    gh = Math.floor(wmaxs[1] / G) + 2 - gy0;
  // each cell's nodes, as a list: its last node, and from each to the one before
  const cellLast = new Int32Array(gw * gh).fill(-1);
  const cellPrev: number[] = [];
  const px: number[] = [],
    py: number[] = [],
    pz: number[] = [],
    pcell: number[] = [],
    pclip: number[] = [];
  const xs = new Float64Array(64), ys = new Float64Array(64);

  const surfaces = worldmodel.surfaces!, planes = worldmodel.planes!;

  /** Whether a node in the cell stands within 20 units of height z */
  function sampledAt(cell: number, z: number): boolean {
    for (let j = cellLast[cell]; j !== -1; j = cellPrev[j]) {
      if (Math.abs(pz[j] - z) < 20) return true;
    }
    return false;
  }

  function sampleSurface(s: number, clip: NavClip | null): void {
    const plane = surfaces.plane[s], flags = surfaces.flags[s];
    const nx = planes.normal[plane * 3], ny = planes.normal[plane * 3 + 1];
    let nz = planes.normal[plane * 3 + 2];
    const slope = nz;
    if ((flags & SURF_PLANEBACK) !== 0) {
      nz = -nz;
    }
    if (nz <= FLOOR_Z || (flags & (SURF_DRAWSKY | SURF_DRAWTURB)) !== 0) {
      return;
    }
    if (surfaces.numedges[s] > xs.length) {
      return;
    }

    const n = surfacePolygon(worldmodel, s, xs, ys);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (xs[i] < x0) x0 = xs[i];
      if (xs[i] > x1) x1 = xs[i];
      if (ys[i] < y0) y0 = ys[i];
      if (ys[i] > y1) y1 = ys[i];
    }

    const pd = planes.dist[plane];
    const dz = clip !== null ? clip.offset[2] : 0;
    // Kept inside the grid's outer cells: a door can lie outside the world's
    // box, where the player never is
    const gxEnd = Math.min(Math.floor(x1 / G), gx0 + gw - 2);
    const gyEnd = Math.min(Math.floor(y1 / G), gy0 + gh - 2);
    for (let gx = Math.max(Math.ceil(x0 / G), gx0 + 1); gx <= gxEnd; gx++) {
      for (let gy = Math.max(Math.ceil(y0 / G), gy0 + 1); gy <= gyEnd; gy++) {
        const x = gx * G, y = gy * G;
        if (inPolygon(xs, ys, n, x, y) !== true) {
          continue;
        }
        const cell = (gx - gx0) + (gy - gy0) * gw;
        const fz = (pd - nx * x - ny * y) / slope + dz;

        if (sampledAt(cell, fz + 24) === true) {
          continue;
        }

        for (let k = 0; k < NUDGES.length; k += 2) {
          const sx = x + NUDGES[k], sy = y + NUDGES[k + 1];
          const sz = (pd - nx * sx - ny * sy) / slope + dz + 24;
          // The box rests up to a step above the face where it
          // overlaps a ledge, so start a step up; under a low
          // ceiling, start just above the face instead
          tStart[0] = sx;
          tStart[1] = sy;
          tStart[2] = sz + STEPSIZE + 1;
          tEnd[0] = sx;
          tEnd[1] = sy;
          tEnd[2] = sz - 16;
          navTrace(true);
          if (tr.startsolid === true || tr.allsolid === true) {
            tStart[2] = sz + 1;
            navTrace(true);
          }

          if (
            tr.startsolid === true || tr.allsolid === true ||
            tr.fraction === 1 || tr.plane.normal[2] <= FLOOR_Z
          ) {
            continue;
          }
          if (navFits(tr.endpos) !== true) {
            continue;
          }
          const ez = tr.endpos[2];
          const fc = pointContents0(sx, sy, ez - 23);
          if (fc === CONTENTS_LAVA) {
            break;
          }

          if (sampledAt(cell, ez) === true) {
            break;
          }

          cellPrev.push(cellLast[cell]);
          cellLast[cell] = px.length;
          px.push(sx);
          py.push(sy);
          pz.push(ez);
          pcell.push(cell);
          // the floor actually reached: next to another door's top,
          // that door may be the one stood on
          pclip.push(
            traceHitClip !== -1 &&
              clips[traceHitClip].kind === CLIP_MOVER ?
              traceHitClip :
              -1,
          );
          break;
        }
      }
    }
  }

  for (let i = 0; i < worldmodel.nummodelsurfaces; i++) {
    sampleSurface(worldmodel.firstmodelsurface + i, null);
  }

  for (const c of clips) {
    if (c.kind !== CLIP_MOVER) {
      continue;
    }
    const sm = worldmodel.submodels![ents[c.ent].model];
    for (let i = 0; i < sm.numfaces; i++) {
      sampleSurface(sm.firstface + i, c);
    }
  }

  const N = px.length;
  const nodePos = new Float32Array(N * 3);
  const nodeFlags = new Uint8Array(N);
  const nodeEnt = new Int16Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    nodePos[i * 3] = px[i];
    nodePos[i * 3 + 1] = py[i];
    nodePos[i * 3 + 2] = pz[i];
    let f = 0;
    if (isLiquid(pointContents0(px[i], py[i], pz[i]))) {
      f |= NAV_NODE_WATER;
    }
    if (pointContents0(px[i], py[i], pz[i] - 23) === CONTENTS_SLIME) {
      f |= NAV_NODE_SLIME;
    }
    if (pclip[i] !== -1) {
      const c = clips[pclip[i]];
      f |= NAV_NODE_MOVER;
      nodeEnt[i] = c.ent;
      if (ents[c.ent].classname === "func_plat") {
        f |= NAV_NODE_PLAT;
      }
    }

    nodeFlags[i] = f;
  }

  const { cellStart, cellNodes } = indexCells(gw * gh, pcell);

  /** The nodes within reach units of a box, seen from above */
  function* nodesNear(
    mins: Vec3Read,
    maxs: Vec3Read,
    reach: number,
  ): Generator<number> {
    const r = reach + MAX_NUDGE;
    const x0 = Math.max(Math.ceil((mins[0] - r) / G) - gx0, 0);
    const x1 = Math.min(Math.floor((maxs[0] + r) / G) - gx0, gw - 1);
    const y0 = Math.max(Math.ceil((mins[1] - r) / G) - gy0, 0);
    const y1 = Math.min(Math.floor((maxs[1] + r) / G) - gy0, gh - 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cell = x + y * gw;
        for (let j = cellStart[cell]; j < cellStart[cell + 1]; j++) {
          yield cellNodes[j];
        }
      }
    }
  }

  // entity marks on nodes
  function boxTouches(
    i: number,
    mins: Vec3Read,
    maxs: Vec3Read,
    grow: number,
  ): boolean {
    for (let k = 0; k < 3; k++) {
      const p = nodePos[i * 3 + k];
      if (
        p + playerMaxs[k] + grow < mins[k] ||
        p + playerMins[k] - grow > maxs[k]
      ) {
        return false;
      }
    }

    return true;
  }

  // True if node i stands on the top of brush entity e
  function standsOn(i: number, e: number): boolean {
    return pclip[i] !== -1 && clips[pclip[i]].ent === e;
  }

  // True if the player can walk from node i into the box (within reach):
  // a clear trace to the nearest origin where the player box touches it
  function canReach(i: number, mins: Vec3Read, maxs: Vec3Read): boolean {
    for (let k = 0; k < 3; k++) {
      const p = nodePos[i * 3 + k];
      const lo = mins[k] - playerMaxs[k], hi = maxs[k] - playerMins[k];
      tStart[k] = p;
      tEnd[k] = k === 2 ? p : Math.min(Math.max(p, lo), hi);
    }

    if (
      nodePos[i * 3 + 2] < mins[2] - playerMaxs[2] ||
      nodePos[i * 3 + 2] > maxs[2] - playerMins[2]
    ) {
      return false;
    }
    navTrace(false);
    return tr.startsolid !== true && tr.fraction === 1;
  }

  // [ classname, flag, reach ]: reach also marks nodes a grid step away
  // that can walk into it (slipgates and buttons sit in wall openings)
  const nodeTele = new Int16Array(N); // the teleporter a TELEPORT node is in
  const markOrder: [string, number, boolean][] = [
    ["func_button", NAV_NODE_BUTTON, true],
    ["func_door", NAV_NODE_DOOR, false],
    ["func_door_secret", NAV_NODE_DOOR, false],
    ["trigger_changelevel", NAV_NODE_EXIT, true],
    ["trigger_teleport", NAV_NODE_TELEPORT, true],
  ];
  for (const [cls, flag, reach] of markOrder) {
    for (const [e, rec] of ents.entries()) {
      if (rec.classname !== cls) {
        continue;
      }
      rec.nodes = 0;
      // triggers.qc teleport_touch: a teleporter with a targetname
      // works only just after it is fired (monster spawns)
      if (cls === "trigger_teleport" && rec.targetname !== null) {
        continue;
      }
      // these classes are brush entities: mins and maxs are set
      for (const i of nodesNear(rec.mins!, rec.maxs!, playerMaxs[0] + G)) {
        if (
          boxTouches(i, rec.mins!, rec.maxs!, 0) !== true &&
          (reach !== true || boxTouches(i, rec.mins!, rec.maxs!, G) !== true ||
            canReach(i, rec.mins!, rec.maxs!) !== true)
        ) {
          continue;
        }
        // a door's own top isn't "at" the door
        if (flag === NAV_NODE_DOOR && standsOn(i, e) === true) {
          continue;
        }
        nodeFlags[i] |= flag;
        nodeEnt[i] = e;
        if (flag === NAV_NODE_TELEPORT) {
          nodeTele[i] = e;
        }
        rec.nodes!++; // zeroed above
      }
    }
  }

  // navNearestNode, which places the teleport destinations, needs no links
  const graph: NavGraph = {
    name: worldmodel.name,
    grid: G,
    opts: o,
    nodeCount: N,
    nodePos,
    nodeFlags,
    nodeEnt,
    linkCount: 0,
    linkStart: new Int32Array(N).fill(-1),
    linkEnd: new Int32Array(N).fill(-1),
    linkTo: new Int32Array(FIRST_LINKS),
    linkFlags: new Uint16Array(FIRST_LINKS),
    linkEnt: new Int16Array(FIRST_LINKS),
    linkCost: new Float32Array(FIRST_LINKS),
    avoid: null,
    ents,
    cellX0: gx0,
    cellY0: gy0,
    cellW: gw,
    cellH: gh,
    cellStart,
    cellNodes,
    worldmodel,
    buildMs: 0,
    traces: 0,
    _g: new Float32Array(N),
    _parent: new Int32Array(N),
    _plink: new Int32Array(N),
    _stamp: new Uint32Array(N),
    _closed: new Uint32Array(N),
    _gen: 0,
    _heapNode: new Int32Array(FIRST_LINKS),
    _heapF: new Float32Array(FIRST_LINKS),
    _link: linkNode,
    path: {
      count: 0,
      cost: 0,
      node: new Int32Array(N),
      pos: new Float32Array(N * 3),
      flags: new Uint16Array(N),
    },
  };

  // Teleport destinations, and the triggers a walk can pass through
  const sweepTrig: number[] = [];
  for (let e = 0; e < ents.length; e++) {
    const rec = ents[e];
    if (rec.classname === "trigger_changelevel") {
      sweepTrig.push(e);
      continue;
    }

    if (
      rec.classname !== "trigger_teleport" || rec.targetname !== null ||
      rec.target === null
    ) {
      continue;
    }
    rec.destNode = -1;
    const dl = byTargetname.get(rec.target);
    if (dl === undefined || ents[dl[0]].dest === undefined) {
      continue;
    }
    rec.destNode = navNearestNode(graph, ents[dl[0]].dest!, 128); // checked above
    if (rec.destNode >= 0) {
      sweepTrig.push(e);
    }
  }

  // links
  const pa = new Float32Array(3);
  let walkEnt = -1; // the trigger walk() last touched

  // Simulated walk from node a to node b: link flags, -1 if it fails, or
  // -2 if it touches a teleporter (walkEnt) on the way. movers false
  // walks as if every door and plat had moved away; maxdrop is the
  // longest fall allowed.
  function walk(
    a: number,
    b: number,
    movers: boolean,
    maxdrop: number,
  ): number {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    const dx = bx - ax, dy = by - ay;
    const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy) / SUBSTEP);
    let flags = 0;
    walkEnt = -1;
    pa[0] = ax;
    pa[1] = ay;
    pa[2] = az;
    for (let s = 1; s <= steps; s++) {
      const tx = ax + dx * s / steps, ty = ay + dy * s / steps;

      // step up
      tStart[0] = pa[0];
      tStart[1] = pa[1];
      tStart[2] = pa[2];
      tEnd[0] = pa[0];
      tEnd[1] = pa[1];
      tEnd[2] = pa[2] + STEPSIZE;
      navTrace(false);
      graph.traces++;
      if (tr.startsolid === true) {
        return -1;
      }
      const uz = tr.endpos[2];

      // move
      tStart[2] = uz;
      tEnd[0] = tx;
      tEnd[1] = ty;
      tEnd[2] = uz;
      navTrace(false);
      graph.traces++;
      if (tr.startsolid || tr.fraction < 1) {
        return -1;
      }

      // settle down, as far as a drop allows
      tStart[0] = tx;
      tStart[1] = ty;
      tEnd[2] = uz - STEPSIZE - maxdrop;
      navTrace(movers);
      graph.traces++;
      if (
        tr.startsolid || tr.fraction === 1 ||
        tr.plane.normal[2] <= FLOOR_Z
      ) {
        return -1;
      }

      const nz = tr.endpos[2];

      // triggers touched on the way (falling through one, too)
      const x0 = Math.min(pa[0], tx) + playerMins[0],
        x1 = Math.max(pa[0], tx) + playerMaxs[0];
      const y0 = Math.min(pa[1], ty) + playerMins[1],
        y1 = Math.max(pa[1], ty) + playerMaxs[1];
      for (const e of sweepTrig) {
        const r = ents[e];
        // triggers are brush entities: mins and maxs are set
        if (
          x1 < r.mins![0] || x0 > r.maxs![0] || y1 < r.mins![1] ||
          y0 > r.maxs![1] || uz + playerMaxs[2] < r.mins![2] ||
          nz + playerMins[2] > r.maxs![2]
        ) {
          continue;
        }
        walkEnt = e;
        if (r.classname === "trigger_teleport") {
          return -2; // teleported here: the caller links to the destination
        }
        flags |= NAV_LINK_EXIT;
      }

      if (pa[2] - nz > STEPSIZE) {
        flags |= NAV_LINK_DROP;
      }
      if (
        traceHitClip !== -1 && clips[traceHitClip].kind === CLIP_MOVER
      ) {
        flags |= NAV_LINK_MOVER;
      }
      const fc = pointContents0(tx, ty, nz - 23);
      if (fc === CONTENTS_LAVA) {
        return -1;
      }
      if (fc === CONTENTS_SLIME) {
        flags |= NAV_LINK_SLIME;
      }
      pa[0] = tx;
      pa[1] = ty;
      pa[2] = nz;
    }

    if (Math.abs(pa[2] - bz) > 1) {
      return -1;
    }
    return flags;
  }

  // Swim up from node a (origin in liquid) to the higher node b: the
  // column above a is open and liquid up to near b's floor, so the player
  // can swim up and climb out (a water jump, sv_user.c / CheckWaterJump);
  // then the move across at b's height is clear. Link flags, or -1
  function swim(a: number, b: number): number {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    if (bz <= az || isLiquid(pointContents0(ax, ay, bz - 24 - 16)) !== true) {
      return -1;
    }
    tStart[0] = ax;
    tStart[1] = ay;
    tStart[2] = az;
    tEnd[0] = ax;
    tEnd[1] = ay;
    tEnd[2] = bz;
    navTrace(false);
    graph.traces++;
    if (tr.startsolid === true || tr.fraction < 1) {
      return -1;
    }
    tStart[2] = bz;
    tEnd[0] = bx;
    tEnd[1] = by;
    navTrace(false);
    graph.traces++;
    if (tr.startsolid || tr.fraction < 1) {
      return -1;
    }
    return NAV_LINK_SWIM;
  }

  // Jump from node a to neighbour b: straight up o.jump units, across at
  // that height, then down onto b (sv_user.c jump velocity 270 with
  // sv_gravity 800 peaks near 45). Covers ledges and short gaps. Where
  // the ceiling is low, crossing just above b's height is tried too.
  // Link flags, or -1
  function jump(a: number, b: number): number {
    const az = nodePos[a * 3 + 2], bz = nodePos[b * 3 + 2];
    if (bz > az + o.jump - 2) {
      return -1;
    }
    if (jumpAt(a, b, az + o.jump) === true) {
      return jumpTrig(a, b, az + o.jump) === true ? -1 : NAV_LINK_JUMP;
    }
    if (bz + 1 > az && jumpAt(a, b, bz + 1) === true) {
      return jumpTrig(a, b, bz + 1) === true ? -1 : NAV_LINK_JUMP;
    }
    return -1;
  }

  // Whether a jump's box (up to top) touches a teleporter or exit trigger:
  // such jumps aren't linked, as walk() alone handles those triggers
  function jumpTrig(a: number, b: number, top: number): boolean {
    const ax = nodePos[a * 3], ay = nodePos[a * 3 + 1];
    const bx = nodePos[b * 3], by = nodePos[b * 3 + 1];
    const z0 = Math.min(nodePos[a * 3 + 2], nodePos[b * 3 + 2]) +
      playerMins[2];
    const z1 = top + playerMaxs[2];
    const x0 = Math.min(ax, bx) + playerMins[0],
      x1 = Math.max(ax, bx) + playerMaxs[0];
    const y0 = Math.min(ay, by) + playerMins[1],
      y1 = Math.max(ay, by) + playerMaxs[1];
    for (const e of sweepTrig) {
      const r = ents[e];
      // as in walk(): mins and maxs are set
      if (
        x1 < r.mins![0] || x0 > r.maxs![0] || y1 < r.mins![1] ||
        y0 > r.maxs![1] || z1 < r.mins![2] || z0 > r.maxs![2]
      ) {
        continue;
      }
      return true;
    }

    return false;
  }

  function jumpAt(a: number, b: number, top: number): boolean {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    tStart[0] = ax;
    tStart[1] = ay;
    tStart[2] = az;
    tEnd[0] = ax;
    tEnd[1] = ay;
    tEnd[2] = top;
    navTrace(false);
    graph.traces++;
    if (tr.startsolid === true || tr.fraction < 1) {
      return false;
    }
    tStart[2] = top;
    tEnd[0] = bx;
    tEnd[1] = by;
    navTrace(false);
    graph.traces++;
    if (tr.startsolid || tr.fraction < 1) {
      return false;
    }
    tStart[0] = bx;
    tStart[1] = by;
    tEnd[2] = bz - 1;
    navTrace(true);
    graph.traces++;
    return !tr.startsolid && tr.fraction < 1 &&
      Math.abs(tr.endpos[2] - bz) <= 1;
  }

  /** Adds a link from the node linkNode is at */
  function addLink(
    b: number,
    flags: number,
    ent: number,
    cost: number,
  ): void {
    const l = graph.linkCount++;
    if (l === graph.linkTo.length) growLinks(graph);
    graph.linkTo[l] = b;
    graph.linkFlags[l] = flags;
    graph.linkEnt[l] = ent;
    graph.linkCost[l] = cost;
  }

  function dist(a: number, b: number): number {
    const dx = nodePos[b * 3] - nodePos[a * 3];
    const dy = nodePos[b * 3 + 1] - nodePos[a * 3 + 1];
    const dz = nodePos[b * 3 + 2] - nodePos[a * 3 + 2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  const doors: number[] = [];
  for (let e = 0; e < ents.length; e++) {
    if (
      ents[e].classname === "func_door" ||
      ents[e].classname === "func_door_secret"
    ) {
      doors.push(e);
    }
  }

  /** The door whose closed position a or b touches, or -1 */
  function doorBetween(a: number, b: number): number {
    if (((nodeFlags[a] | nodeFlags[b]) & NAV_NODE_DOOR) === 0) {
      return -1;
    }
    for (const d of doors) {
      const { mins, maxs } = ents[d]; // doors are brush entities: these are set
      if (
        (boxTouches(a, mins!, maxs!, 0) === true ||
          boxTouches(b, mins!, maxs!, 0) === true) &&
        standsOn(a, d) !== true && standsOn(b, d) !== true
      ) {
        return d;
      }
    }
    return -1;
  }

  const teleSeen = new Set<number>();

  /** Links node a to the neighbours the player can get to from it */
  function linkMoves(a: number): void {
    // a node in a teleporter leads only to its destination
    // (one whose destination has no node walks on as usual)
    // destNode is unset on a teleporter with no target: undefined >= 0 is
    // false, so the ! below only quiets the type
    if (
      (nodeFlags[a] & NAV_NODE_TELEPORT) !== 0 &&
      ents[nodeTele[a]].destNode! >= 0
    ) {
      const te = nodeTele[a];
      addLink(ents[te].destNode!, NAV_LINK_TELEPORT, te, 16);
      return;
    }

    teleSeen.clear();
    const cell = pcell[a];
    const cx = cell % gw, cy = (cell - cx) / gw;
    const az = nodePos[a * 3 + 2];
    // stairs climb a few steps per link; swimming up can climb more
    const maxrise = (nodeFlags[a] & NAV_NODE_WATER) !== 0 ?
      1024 :
      STEPSIZE * 2.5;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) {
          continue;
        }
        // no node is in the grid's outer cells, so every neighbour is on it
        const near = (cx + ox) + (cy + oy) * gw;
        for (let j = cellStart[near]; j < cellStart[near + 1]; j++) {
          const b = cellNodes[j];
          const dz = nodePos[b * 3 + 2] - az;
          // liquid breaks a fall (and swimming down is no fall)
          const maxdrop = (nodeFlags[b] & NAV_NODE_WATER) !== 0 ?
            MAX_WATER_DROP :
            o.maxdrop;
          if (dz > maxrise || dz < -(maxdrop + STEPSIZE)) {
            continue;
          }
          let flags = walk(a, b, true, maxdrop);
          // floor under a door's closed position (e1m3's sinking
          // floor): reachable once the door has opened
          if (
            flags === -1 &&
            ((nodeFlags[a] | nodeFlags[b]) & NAV_NODE_DOOR) !== 0
          ) {
            flags = walk(a, b, false, maxdrop);
            if (flags >= 0) {
              flags |= NAV_LINK_DOOR;
            }
          }

          if (flags === -2) {
            // walked or fell into a teleporter
            if (
              teleSeen.has(walkEnt) !== true &&
              ents[walkEnt].destNode! >= 0 // as above
            ) {
              teleSeen.add(walkEnt);
              addLink(
                ents[walkEnt].destNode!,
                NAV_LINK_TELEPORT,
                walkEnt,
                16,
              );
            }

            continue;
          }

          const exitEnt = walkEnt;
          if (flags < 0 && (nodeFlags[a] & NAV_NODE_WATER) !== 0) {
            flags = swim(a, b);
          }
          if (
            flags < 0 && o.jump > 0 && (nodeFlags[a] & NAV_NODE_WATER) === 0
          ) {
            flags = jump(a, b);
          }
          if (flags < 0) {
            continue;
          }

          let ent = -1;
          let cost = dist(a, b);
          if ((flags & NAV_LINK_JUMP) !== 0) {
            cost += 32;
          }
          const door = doorBetween(a, b);
          if (door !== -1) {
            flags |= NAV_LINK_DOOR;
            ent = door;
            cost += 32;
          }

          // the mover is what b (or a) stands on: nodeEnt may name a
          // button or trigger instead
          if ((flags & NAV_LINK_MOVER) !== 0 && ent === -1) {
            ent = pclip[b] !== -1 ?
              clips[pclip[b]].ent :
              (pclip[a] !== -1 ? clips[pclip[a]].ent : -1);
          }
          if ((flags & NAV_LINK_EXIT) !== 0) {
            // reaching b this way changes level (e1m6 falls into it)
            ent = exitEnt;
            nodeFlags[b] |= NAV_NODE_EXIT;
            nodeEnt[b] = exitEnt;
          }
          if (((nodeFlags[a] | nodeFlags[b]) & NAV_NODE_WATER) !== 0) {
            flags |= NAV_LINK_WATER;
            cost *= 1.5;
          }

          if (((nodeFlags[a] | nodeFlags[b]) & NAV_NODE_SLIME) !== 0) {
            flags |= NAV_LINK_SLIME;
          }
          if ((flags & NAV_LINK_SLIME) !== 0) {
            cost = cost * 4 + 64;
          }
          addLink(b, flags, ent, cost);
        }
      }
    }
  }

  /** Links a node on a plat to the same place at the plat's other height */
  function linkPlatRides(a: number): void {
    const clip = pclip[a] !== -1 ? clips[pclip[a]] : null;
    if (clip === null || ents[clip.ent].classname !== "func_plat") {
      return;
    }
    const cell = pcell[a];
    for (let j = cellStart[cell]; j < cellStart[cell + 1]; j++) {
      const b = cellNodes[j];
      const other = pclip[b] !== -1 ? clips[pclip[b]] : null;
      if (
        other === null || other.ent !== clip.ent ||
        other.platLow === clip.platLow
      ) {
        continue;
      }
      const cost = Math.abs(nodePos[a * 3 + 2] - nodePos[b * 3 + 2]) + 64;
      addLink(b, NAV_LINK_PLAT | NAV_LINK_MOVER, clip.ent, cost);
    }
  }

  function linkNode(a: number): void {
    setTraceWorld(worldmodel, clips, clipIndex);
    graph.linkStart[a] = graph.linkCount;
    linkMoves(a);
    linkPlatRides(a);
    graph.linkEnd[a] = graph.linkCount;
    clearTraceWorld();
  }

  // Linking marks the nodes that a move into an exit ends at, and the marks
  // have to be there before any query: link the nodes near exits now. In node
  // order, as the last mark on a node stays
  const nearExits = new Set<number>();
  for (const e of sweepTrig) {
    const { classname, mins, maxs } = ents[e];
    if (classname !== "trigger_changelevel") {
      continue;
    }
    // a move goes to the next cell, and its ends can be nudged apart
    const reach = playerMaxs[0] + G + 2 * MAX_NUDGE;
    for (const i of nodesNear(mins!, maxs!, reach)) nearExits.add(i); // a trigger's are set
  }
  for (const i of [...nearExits].sort((a, b) => a - b)) linkNode(i);

  clearTraceWorld();
  graph.buildMs = performance.now() - t0;
  return graph;
}

/** Spatial index: nodes by grid cell (CSR) */
function indexCells(
  ncells: number,
  pcell: readonly number[],
): Pick<NavGraph, "cellStart" | "cellNodes"> {
  const cellStart = new Int32Array(ncells + 1);
  for (let i = 0; i < pcell.length; i++) {
    cellStart[pcell[i] + 1]++;
  }
  for (let i = 0; i < ncells; i++) {
    cellStart[i + 1] += cellStart[i];
  }
  const fill = cellStart.slice(0, ncells);
  const cellNodes = new Int32Array(pcell.length);
  for (let i = 0; i < pcell.length; i++) {
    cellNodes[fill[pcell[i]]++] = i;
  }
  return { cellStart, cellNodes };
}

/** Doubles the room for links */
function growLinks(graph: NavGraph): void {
  const size = graph.linkTo.length * 2;
  const { linkTo, linkFlags, linkEnt, linkCost } = graph;
  graph.linkTo = new Int32Array(size);
  graph.linkTo.set(linkTo);
  graph.linkFlags = new Uint16Array(size);
  graph.linkFlags.set(linkFlags);
  graph.linkEnt = new Int16Array(size);
  graph.linkEnt.set(linkEnt);
  graph.linkCost = new Float32Array(size);
  graph.linkCost.set(linkCost);
}

/** Doubles the room in the open list until it holds count entries */
function growHeap(graph: NavGraph, count: number): void {
  let size = graph._heapNode.length;
  while (size < count) size *= 2;
  const { _heapNode, _heapF } = graph;
  graph._heapNode = new Int32Array(size);
  graph._heapNode.set(_heapNode);
  graph._heapF = new Float32Array(size);
  graph._heapF.set(_heapF);
}

/** Links every node, for a reader of the whole graph: slow on a large map */
export function navLinkAll(graph: NavGraph): void {
  for (let n = 0; n < graph.nodeCount; n++) {
    if (graph.linkEnd[n] === -1) graph._link(n);
  }
}

// QUERIES

const NEAREST_K = 8;
const nearNode = new Int32Array(NEAREST_K);
const nearScore = new Float64Array(NEAREST_K);
const losTrace = new Trace();
const losStart = new Float32Array(3);
const losEnd = new Float32Array(3);

// Line of sight (hull 0) from p to node i in graph's world
function nodeVisible(graph: NavGraph, p: Vec3Read, i: number): boolean {
  const hull = graph.worldmodel.hulls[0];
  losStart[0] = p[0];
  losStart[1] = p[1];
  losStart[2] = p[2];
  if (
    svHullPointContents(hull, hull.firstclipnode, losStart) === CONTENTS_SOLID
  ) {
    losStart[2] += 16; // an item origin on the floor
  }
  losEnd[0] = graph.nodePos[i * 3];
  losEnd[1] = graph.nodePos[i * 3 + 1];
  losEnd[2] = graph.nodePos[i * 3 + 2];
  traceReset(losTrace, losEnd);
  svRecursiveHullCheck(
    hull,
    hull.firstclipnode,
    0,
    1,
    losStart,
    losEnd,
    losTrace,
  );
  return losTrace.startsolid !== true && losTrace.allsolid !== true &&
    losTrace.fraction === 1;
}

/**
 * The node closest to p (a player origin; an item origin on the floor works
 * too) within maxdist units, preferring nodes in line of sight and at the
 * same height. -1 if there is none.
 */
export function navNearestNode(
  graph: NavGraph,
  p: Vec3Read,
  maxdist = 256,
): number {
  const G = graph.grid;
  const cx = Math.round(p[0] / G) - graph.cellX0;
  const cy = Math.round(p[1] / G) - graph.cellY0;
  // a node can sit 16 units off its cell's sample point (NUDGES)
  const r = Math.ceil((maxdist + 16) / G) + 1;
  const pos = graph.nodePos;
  let count = 0;
  const max2 = maxdist * maxdist;

  for (
    let y = Math.max(0, cy - r);
    y <= Math.min(graph.cellH - 1, cy + r);
    y++
  ) {
    for (
      let x = Math.max(0, cx - r);
      x <= Math.min(graph.cellW - 1, cx + r);
      x++
    ) {
      const c = x + y * graph.cellW;
      for (let j = graph.cellStart[c]; j < graph.cellStart[c + 1]; j++) {
        const i = graph.cellNodes[j];
        const dx = pos[i * 3] - p[0],
          dy = pos[i * 3 + 1] - p[1],
          dz = pos[i * 3 + 2] - p[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > max2) {
          continue;
        }
        // height differences count double: prefer this floor
        const score = d2 + 3 * dz * dz;
        if (count === NEAREST_K && score >= nearScore[NEAREST_K - 1]) {
          continue;
        }

        let k = count < NEAREST_K ? count++ : NEAREST_K - 1;
        while (k > 0 && nearScore[k - 1] > score) {
          nearScore[k] = nearScore[k - 1];
          nearNode[k] = nearNode[k - 1];
          k--;
        }

        nearScore[k] = score;
        nearNode[k] = i;
      }
    }
  }

  if (count === 0) {
    return -1;
  }
  for (let k = 0; k < count; k++) {
    if (nodeVisible(graph, p, nearNode[k]) === true) {
      return nearNode[k];
    }
  }
  return nearNode[0];
}

// Straight-line distance. Teleport links (cost 16) make it overestimate,
// so a path that could use a teleporter may not be the shortest
function heuristic(graph: NavGraph, a: number, b: number): number {
  const pos = graph.nodePos;
  const dx = pos[b * 3] - pos[a * 3],
    dy = pos[b * 3 + 1] - pos[a * 3 + 1],
    dz = pos[b * 3 + 2] - pos[a * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** What going around avoid adds to link l's cost */
function avoidCost(graph: NavGraph, avoid: NavAvoid, l: number): number {
  let cost = avoid.links.includes(l) ? avoid.cost : 0;
  if (
    avoid.ents.includes(graph.linkEnt[l]) ||
    avoid.ents.includes(graph.nodeEnt[graph.linkTo[l]])
  ) {
    cost += avoid.cost;
  }
  return cost;
}

/**
 * A* from node start to node goal. Returns graph.path (count, cost, node,
 * pos as xyz triples, and flags: the link flags used to reach each waypoint)
 * or null. graph.path is overwritten by the next query: copy what you keep.
 */
export function navFindPathNodes(
  graph: NavGraph,
  start: number,
  goal: number,
): NavPath | null {
  if (
    start < 0 || goal < 0 || start >= graph.nodeCount ||
    goal >= graph.nodeCount
  ) {
    return null;
  }

  const g = graph._g, parent = graph._parent, plink = graph._plink;
  const stamp = graph._stamp, closed = graph._closed;
  let hn = graph._heapNode, hf = graph._heapF;
  const ls = graph.linkStart, le = graph.linkEnd;
  let lt = graph.linkTo, lc = graph.linkCost;
  const avoid = graph.avoid;
  const gen = ++graph._gen;

  stamp[start] = gen;
  g[start] = 0;
  parent[start] = -1;
  plink[start] = -1;
  let size = 0;
  // push
  hn[0] = start;
  hf[0] = heuristic(graph, start, goal);
  size = 1;

  let found = false;
  while (size > 0) {
    // pop
    const n = hn[0];
    size--;
    if (size > 0) {
      const ln = hn[size], lf = hf[size];
      let i = 0;
      while (true) {
        let c = i * 2 + 1;
        if (c >= size) break;
        if (c + 1 < size && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= lf) break;
        hn[i] = hn[c];
        hf[i] = hf[c];
        i = c;
      }

      hn[i] = ln;
      hf[i] = lf;
    }

    if (closed[n] === gen) {
      continue;
    }
    closed[n] = gen;
    if (n === goal) {
      found = true;
      break;
    }

    if (le[n] === -1) {
      graph._link(n);
      lt = graph.linkTo; // they may have grown
      lc = graph.linkCost;
    }
    if (size + le[n] - ls[n] > hn.length) {
      growHeap(graph, size + le[n] - ls[n]);
      hn = graph._heapNode;
      hf = graph._heapF;
    }

    const gn = g[n];
    for (let l = ls[n]; l < le[n]; l++) {
      const m = lt[l];
      if (closed[m] === gen) {
        continue;
      }
      const ng = gn + lc[l] +
        (avoid !== null ? avoidCost(graph, avoid, l) : 0);
      if (stamp[m] === gen && ng >= g[m]) {
        continue;
      }
      stamp[m] = gen;
      g[m] = ng;
      parent[m] = n;
      plink[m] = l;

      // push (lazy: stale entries are skipped by closed[])
      const f = ng + heuristic(graph, m, goal);
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hf[p] <= f) break;
        hn[i] = hn[p];
        hf[i] = hf[p];
        i = p;
      }

      hn[i] = m;
      hf[i] = f;
    }
  }

  if (found !== true) {
    return null;
  }

  const path = graph.path;
  let count = 0;
  for (let n = goal; n !== -1; n = parent[n]) {
    count++;
  }
  path.count = count;
  path.cost = g[goal];
  let k = count - 1;
  for (let n = goal; n !== -1; n = parent[n], k--) {
    path.node[k] = n;
    path.pos[k * 3] = graph.nodePos[n * 3];
    path.pos[k * 3 + 1] = graph.nodePos[n * 3 + 1];
    path.pos[k * 3 + 2] = graph.nodePos[n * 3 + 2];
    path.flags[k] = plink[n] >= 0 ? graph.linkFlags[plink[n]] : 0;
  }

  return path;
}

/**
 * A path from point from to point to (player origins), through the nodes
 * nearest each. Returns graph.path (see navFindPathNodes) or null.
 */
export function navFindPath(
  graph: NavGraph,
  from: Vec3Read,
  to: Vec3Read,
): NavPath | null {
  const a = navNearestNode(graph, from);
  if (a < 0) {
    return null;
  }
  const b = navNearestNode(graph, to);
  if (b < 0) {
    return null;
  }
  return navFindPathNodes(graph, a, b);
}

/**
 * Connected components with links taken as two-way; for diagnostics. Returns
 * an Int32Array of component ids (allocates).
 */
export function navComponents(graph: NavGraph): Int32Array {
  navLinkAll(graph);
  const N = graph.nodeCount;
  const parent = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    parent[i] = i;
  }
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }

    return i;
  };

  for (let a = 0; a < N; a++) {
    for (let l = graph.linkStart[a]; l < graph.linkEnd[a]; l++) {
      const ra = find(a), rb = find(graph.linkTo[l]);
      if (ra !== rb) {
        parent[ra] = rb;
      }
    }
  }

  for (let i = 0; i < N; i++) {
    parent[i] = find(i);
  }
  return parent;
}
