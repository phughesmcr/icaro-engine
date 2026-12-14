// Origin: Icaro
// Icaro Engine: agent interface, map tier
// Web-only: the ASCII map over the walk grid.

import { MAP_DEFAULT_SIZE, MAP_MAX_SIZE } from "./limits.ts";
import { cl, clEntities } from "../../../src/client/session.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import { SOLID_BSP, STEPSIZE, YAW } from "../../../src/sim/engine_defs.ts";
import { sv } from "../../../src/host/server_defs.ts";
import { FL_MONSTER } from "../../../src/sim/edict_constants.ts";
import { prGetString } from "../../../src/vm/progs.ts";
import { svHullPointContents } from "../../../src/server/world.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SKY,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import { NAV_NODE_SLIME, NAV_NODE_WATER } from "./walk_grid.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import { agentBrushKind, type AgentMapView, TRIGGER_KINDS } from "./types.ts";
import { agentNav } from "./level_graph.ts";
import { agentAngleMod, agentReady } from "./clock.ts";
import { agentEdict, agentLineOfSight, agentModelKind } from "./text.ts";

// MAP TIER

const MAP_CELL = 32; // units per cell: the walk graph's grid
const MAP_STEP = STEPSIZE; // floor this much off your height is level
const MAP_LEDGE = 64; // higher floor drawn as '+'; above that the cell is a wall
const MAP_DROP = 256; // lower floor drawn as '-' (the graph's longest drop)
const MAP_ENT_DZ = 128; // entities this far above or below aren't drawn
const MAP_N = MAP_MAX_SIZE * MAP_MAX_SIZE;

// Cell state
const MAP_SOLID = 1; // the world is solid at body height
const MAP_BRUSH = 2; // a brush entity (door, lift, wall) fills body height
export const MAP_REACHED = 4; // the flood from your cell got here
const MAP_NODE = 8; // a walk graph node stands here
const mapX = new Float32Array(MAP_N); // sample point of each cell
const mapY = new Float32Array(MAP_N);
const mapZ = new Float32Array(MAP_N); // its floor's player origin z, or yours
export const mapState = new Uint8Array(MAP_N);
export const mapGlyph = new Uint8Array(MAP_N);
const mapQueue = new Int16Array(MAP_N);
const mapPoint = new Float32Array(3);
const mapA = new Float32Array(3);
const mapB = new Float32Array(3);
const mapMe = new Float32Array(3);

// Glyphs: one character per cell
const G_FLOOR = 46; // '.' floor within a step of your height
const G_HIGH = 43; // '+' floor a ledge above (up to 64 units)
const G_LOW = 45; // '-' floor below (a drop)
const G_WALL = 35; // '#'
const G_WATER = 126; // '~'
const G_SLIME = 33; // '!' slime or lava
const G_NONE = 32; // ' ' nothing to stand on, or not seen

/** Glyph for an entity kind on the map tier; 0 for none. */
function agentMapGlyph(kind: string): number {
  const glyph = gameClientState.agent.mapGlyph(kind);
  if (glyph !== 0) return glyph;
  if (kind === "player") return 80; // 'P'
  if (kind === "door") return 68; // 'D'
  if (kind === "button") return 66; // 'B'
  if (kind === "lift" || kind === "train") return 76; // 'L'
  if (kind === "exit") return 69; // 'E'
  if (kind === "teleport") return 84; // 'T'
  if (kind === "secret_door" || kind === "gate") return G_WALL;
  return 105; // 'i': anything else the game left unnamed
}

/** The cell index of world point (x, y), or -1 outside the map. */
function agentMapCell(
  n: number,
  x: number,
  y: number,
  cos: number,
  sin: number,
): number {
  const R = (n - 1) / 2;
  const dx = x - mapMe[0], dy = y - mapMe[1];
  const fwd = dx * cos + dy * sin;
  const right = dx * sin - dy * cos;
  const r = R - Math.round(fwd / MAP_CELL);
  const c = R + Math.round(right / MAP_CELL);
  if (r < 0 || r >= n || c < 0 || c >= n) return -1;
  return r * n + c;
}

// Marks the cells whose sample point lies in the box, flat, where the box
// spans body height over the cell's floor. Returns how many it marked.
function agentMapBox(
  n: number,
  mins: Vec3Read,
  maxs: Vec3Read,
  glyph: number,
  block: boolean,
): number {
  let marked = 0;
  for (let i = 0; i < n * n; i++) {
    if (mapX[i] < mins[0] || mapX[i] > maxs[0]) continue;
    if (mapY[i] < mins[1] || mapY[i] > maxs[1]) continue;
    // body from a step above the feet (origin - 24 + 18) to the head (+32)
    if (maxs[2] <= mapZ[i] - 6 || mins[2] >= mapZ[i] + 32) continue;
    if (!block && (mapState[i] & (MAP_SOLID | MAP_BRUSH)) !== 0) continue;
    if (block) mapState[i] |= MAP_BRUSH;
    if (glyph !== 0) mapGlyph[i] = glyph;
    marked++;
  }
  return marked;
}

// Whether a player can see across from cell a to neighbour b: a world trace
// at the higher of their two heights, so a ledge or a drop isn't a wall
function agentMapOpen(a: number, b: number): boolean {
  const z = Math.max(mapZ[a], mapZ[b]);
  mapA[0] = mapX[a];
  mapA[1] = mapY[a];
  mapA[2] = z;
  mapB[0] = mapX[b];
  mapB[1] = mapY[b];
  mapB[2] = z;
  return agentLineOfSight(mapA, mapB);
}

/**
 * The map tier: an n x n ASCII grid of 32-unit cells around the player,
 * egocentric (you are '^' at the centre, facing up; left is left). Floors
 * come from the walk graph (apps/headless/agent/walk_grid.ts), walls and liquids
 * from the world's
 * hull 0, and doors, lifts and walls from brush entities' boxes. Only cells
 * a flood from your cell reaches (through cells open at body height, with no
 * wall between) are drawn, so rooms behind walls stay hidden. Entities in
 * view are drawn over the floor; with a local server and `truth`, exits and
 * teleporters too, and brush entities get their kind. Returns null before a
 * level is loaded.
 */
export function agentMap(
  size = MAP_DEFAULT_SIZE,
  truth = true,
): AgentMapView | null {
  const n = agentMapFill(size, truth);
  if (n === 0) return null;
  const centre = (n * n - 1) / 2;
  const rows = [];
  for (let r = 0; r < n; r++) {
    let s = "";
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (i === centre) s += "^";
      else if ((mapState[i] & MAP_REACHED) === 0) s += " ";
      else s += String.fromCharCode(mapGlyph[i]);
    }
    rows.push(s.trimEnd());
  }
  return {
    size: n,
    cell: MAP_CELL,
    yaw: agentAngleMod(Math.round(cl.viewangles[YAW])),
    x: Math.round(mapMe[0]),
    y: Math.round(mapMe[1]),
    z: Math.round(mapMe[2]),
    rows,
  };
}

/**
 * agentMap's cells without the strings (the rl tier reads them): fills
 * mapState and mapGlyph for an n x n grid and returns n, or 0 before a
 * level is loaded. A cell is drawn if MAP_REACHED is set in mapState.
 */
export function agentMapFill(size: number, truth: boolean): number {
  if (agentReady() === false) return 0;
  const me = clEntities[cl.playerentity];
  const world = cl.worldmodel;
  if (me === undefined || me === null || world === null) return 0;
  if (world.hulls === undefined) return 0;
  let n = Number.isFinite(size) ? Math.floor(size) : MAP_DEFAULT_SIZE;
  n = Math.max(5, Math.min(MAP_MAX_SIZE, n));
  if ((n & 1) === 0) n++;
  const R = (n - 1) / 2;
  const useTruth = truth === true && sv.active === true;
  const graph = agentNav();
  const hull0 = world.hulls[0];

  mapMe[0] = me.origin[0];
  mapMe[1] = me.origin[1];
  mapMe[2] = me.origin[2];
  const yaw = cl.viewangles[YAW];
  const cos = Math.cos(yaw * Math.PI / 180);
  const sin = Math.sin(yaw * Math.PI / 180);

  // Floors and walls
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      const fwd = (R - r) * MAP_CELL, right = (c - R) * MAP_CELL;
      const x = mapMe[0] + fwd * cos + right * sin;
      const y = mapMe[1] + fwd * sin - right * cos;
      mapX[i] = x;
      mapY[i] = y;
      mapZ[i] = mapMe[2];
      mapState[i] = 0;
      mapGlyph[i] = G_NONE;

      // The graph node in this cell nearest your height
      let best = -1, bestDz = 0;
      if (graph !== null) {
        const cx = Math.round(x / graph.grid) - graph.cellX0;
        const cy = Math.round(y / graph.grid) - graph.cellY0;
        if (cx >= 0 && cx < graph.cellW && cy >= 0 && cy < graph.cellH) {
          const cell = cx + cy * graph.cellW;
          for (
            let j = graph.cellStart[cell];
            j < graph.cellStart[cell + 1];
            j++
          ) {
            const k = graph.cellNodes[j];
            const dz = graph.nodePos[k * 3 + 2] - mapMe[2];
            if (dz > MAP_LEDGE || dz < -MAP_DROP) continue;
            if (best === -1 || Math.abs(dz) < Math.abs(bestDz)) {
              best = k;
              bestDz = dz;
            }
          }
        }
      }

      if (best !== -1) {
        mapZ[i] = graph!.nodePos[best * 3 + 2]; // best is set only with a graph
        mapState[i] = MAP_NODE;
        const f = graph!.nodeFlags[best];
        if ((f & NAV_NODE_SLIME) !== 0) mapGlyph[i] = G_SLIME;
        else if ((f & NAV_NODE_WATER) !== 0) mapGlyph[i] = G_WATER;
        else if (bestDz > MAP_STEP) mapGlyph[i] = G_HIGH;
        else if (bestDz < -MAP_STEP) mapGlyph[i] = G_LOW;
        else mapGlyph[i] = G_FLOOR;
        continue;
      }

      mapPoint[0] = x;
      mapPoint[1] = y;
      mapPoint[2] = mapMe[2];
      const contents = svHullPointContents(
        hull0,
        hull0.firstclipnode,
        mapPoint,
      );
      if (contents === CONTENTS_SOLID || contents === CONTENTS_SKY) {
        mapState[i] = MAP_SOLID;
        mapGlyph[i] = G_WALL;
      } else if (contents === CONTENTS_WATER) {
        mapGlyph[i] = G_WATER;
      } else if (contents === CONTENTS_SLIME || contents === CONTENTS_LAVA) {
        mapGlyph[i] = G_SLIME;
      } else if (graph === null) {
        mapGlyph[i] = G_FLOOR; // no graph: open space, floor unknown
      }
    }
  }

  // Brush entities: closed doors, lifts and func_walls fill cells. Their
  // client boxes work without a local server; truth names their kind
  for (let e = 1; e < cl.numEntities; e++) {
    const ent = clEntities[e];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue;
    if (ent.model.name.charCodeAt(0) !== 42) continue; // '*'
    let glyph = G_WALL;
    if (useTruth) {
      const ed = agentEdict(e);
      if (ed === null) continue;
      const kind = agentBrushKind(ed);
      if (kind === undefined && ed.v.solid !== SOLID_BSP) continue;
      if (kind !== undefined) glyph = agentMapGlyph(kind);
    }
    mapA[0] = ent.origin[0] + ent.model.mins[0];
    mapA[1] = ent.origin[1] + ent.model.mins[1];
    mapA[2] = ent.origin[2] + ent.model.mins[2];
    mapB[0] = ent.origin[0] + ent.model.maxs[0];
    mapB[1] = ent.origin[1] + ent.model.maxs[1];
    mapB[2] = ent.origin[2] + ent.model.maxs[2];
    if (agentMapBox(n, mapA, mapB, glyph, true) > 0 || glyph === G_WALL) {
      continue;
    }
    // A box no sample point falls in (a button on a wall): its centre cell
    const i = agentMapCell(
      n,
      (mapA[0] + mapB[0]) / 2,
      (mapA[1] + mapB[1]) / 2,
      cos,
      sin,
    );
    const z = (mapA[2] + mapB[2]) / 2;
    if (i !== -1 && z > mapZ[i] - 24 && z < mapZ[i] + 32) {
      mapGlyph[i] = glyph;
    }
  }

  // Flood from your cell through open cells
  const centre = R * n + R;
  mapState[centre] &= ~(MAP_SOLID | MAP_BRUSH);
  mapState[centre] |= MAP_REACHED;
  mapQueue[0] = centre;
  let head = 0, tail = 1;
  while (head < tail) {
    const a = mapQueue[head++];
    const r = (a / n) | 0, c = a - r * n;
    for (let d = 0; d < 4; d++) {
      const rr = d === 0 ? r - 1 : d === 1 ? r + 1 : r;
      const cc = d === 2 ? c - 1 : d === 3 ? c + 1 : c;
      if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
      const b = rr * n + cc;
      if ((mapState[b] & MAP_REACHED) !== 0) continue;
      // walls are drawn where the flood touches them, but stop it
      if ((mapState[b] & (MAP_SOLID | MAP_BRUSH)) !== 0) {
        mapState[b] |= MAP_REACHED;
        continue;
      }
      if (agentMapOpen(a, b) === false) continue;
      mapState[b] |= MAP_REACHED;
      mapQueue[tail++] = b;
    }
  }

  // Exits and teleporters (server truth): their whole box
  if (useTruth) {
    for (let e = 1; e < sv.numEdicts; e++) {
      const ed = agentEdict(e);
      if (ed === null) continue;
      const kind = TRIGGER_KINDS[prGetString(ed.v.classname)];
      if (kind === undefined) continue;
      agentMapBox(n, ed.v.absmin, ed.v.absmax, agentMapGlyph(kind), false);
    }
  }

  // Point entities in view, on cells the flood reached
  for (let e = 1; e < cl.numEntities; e++) {
    if (e === cl.playerentity) continue;
    const ent = clEntities[e];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue;
    const kind = agentModelKind(ent);
    if (kind === null || kind === "") continue;
    if (Math.abs(ent.origin[2] - mapMe[2]) > MAP_ENT_DZ) continue;
    if (useTruth) {
      const ed = agentEdict(e);
      if (ed !== null && (ed.v.flags & FL_MONSTER) !== 0 && ed.v.health <= 0) {
        continue; // corpse
      }
    }
    const i = agentMapCell(n, ent.origin[0], ent.origin[1], cos, sin);
    if (i === -1 || (mapState[i] & MAP_REACHED) === 0) continue;
    const glyph = agentMapGlyph(kind);
    // monsters and players win a shared cell
    if (mapGlyph[i] === 77 || mapGlyph[i] === 80) continue;
    mapGlyph[i] = glyph;
  }
  return n;
}

// The map as text: a header, then the rows with the blank rows above and
// below and the blank columns on the left cut ('^' still marks you)
export function agentMapText(m: AgentMapView): string {
  let top = 0, bottom = m.rows.length;
  while (top < bottom && m.rows[top] === "") top++;
  while (bottom > top && m.rows[bottom - 1] === "") bottom--;
  let indent = m.size;
  for (let r = top; r < bottom; r++) {
    const row = m.rows[r];
    if (row === "") continue;
    indent = Math.min(indent, row.length - row.trimStart().length);
  }
  let s = "map " + m.size + "x" + m.size + " " + m.cell +
    "u, ^ you facing up (yaw " + m.yaw + ") at " + m.x + " " + m.y + " " +
    m.z;
  for (let r = top; r < bottom; r++) s += "\n" + m.rows[r].slice(indent);
  return s;
}
