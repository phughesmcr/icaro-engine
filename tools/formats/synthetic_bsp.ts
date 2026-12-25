// Synthetic BSP29, BSP2 and 2PSB maps for tests. Commercial map data must never be
// committed, so tests build what they need from a description.

import * as bspfile from "../../src/sim/model/bspfile.ts";
import { MIPTEX_BODY_BYTES, Miptex_Write } from "./wad.ts";

/** A lump of a BSPX table: its name and its bytes */
export type BspxLump = [name: string, data: Uint8Array];

/**
 * A BSP file of lumps, by their index (LUMP_*); one left out is empty. The BSPX
 * lumps, if any, go after the standard ones behind their table, as ericw-tools
 * writes them.
 */
export function buildBsp(
  version: bspfile.BspVersion,
  lumps: readonly (Uint8Array | undefined)[],
  bspx: readonly BspxLump[] = [],
): Uint8Array<ArrayBuffer> {
  const header = 4 + bspfile.HEADER_LUMPS * 8;
  let size = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    size += ((lumps[i]?.length ?? 0) + 3) & ~3;
  }
  const bspxofs = size;
  if (bspx.length > 0) {
    size += 8 + 32 * bspx.length;
    for (const [, data] of bspx) size += (data.length + 3) & ~3;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, version, true);

  let ofs = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    const lump = lumps[i];
    const len = lump?.length ?? 0;
    view.setInt32(4 + i * 8, len > 0 ? ofs : 0, true);
    view.setInt32(4 + i * 8 + 4, len, true);
    if (lump !== undefined && len > 0) {
      bytes.set(lump, ofs);
      ofs += (len + 3) & ~3;
    }
  }

  if (bspx.length > 0) {
    bytes.set(new TextEncoder().encode("BSPX"), bspxofs);
    view.setInt32(bspxofs + 4, bspx.length, true);
    ofs = bspxofs + 8 + 32 * bspx.length;
    bspx.forEach(([name, data], i) => {
      const e = bspxofs + 8 + i * 32;
      bytes.set(new TextEncoder().encode(name), e);
      view.setInt32(e + 24, ofs, true);
      view.setInt32(e + 28, data.length, true);
      bytes.set(data, ofs);
      ofs += (data.length + 3) & ~3;
    });
  }

  return bytes;
}

/** A lump of count structs of size bytes; fill writes struct index at offset */
export function lump(
  count: number,
  size: number,
  fill: (view: DataView, offset: number, index: number) => void,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(count * size);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    fill(view, i * size, i);
  }
  return out;
}

type Vec3 = [x: number, y: number, z: number];
type Vec4 = [number, number, number, number];

interface SyntheticPlane {
  normal: Vec3;
  dist: number;
  type: bspfile.PlaneType;
}

interface SyntheticTexinfo {
  /** The s and t axes, each with its offset last */
  vecs: [s: Vec4, t: Vec4];
  miptex: number;
  flags: number;
}

/** A miptex: a 16x16 header without pixels, or a whole one */
export type SyntheticTexture =
  & {
    name: string;
    /** The texinfo's flags and s, t offset, where the map only counts them */
    flags?: number;
    offset?: [s: number, t: number];
  }
  & (
    | { width?: undefined; height?: undefined; pixels?: undefined }
    | {
      width: number;
      height: number;
      /** Its four mip levels, one after the other (width * height * 85 / 64) */
      pixels: Uint8Array;
    }
  );

export interface SyntheticFace {
  planenum: number;
  side: number;
  firstedge: number;
  numedges: number;
  texinfo: number;
  styles: Vec4;
  lightofs: number;
}

interface SyntheticLeaf {
  /** CONTENTS_* */
  contents: number;
  mins: Vec3;
  maxs: Vec3;
  firstmark: number;
  nummark: number;
  /** The volume of each AMBIENT_* sound */
  ambient: Vec4;
}

export interface SyntheticNode {
  planenum: number;
  /** Signed: >= 0 is a node, -1 - n is leaf n */
  children: [front: number, back: number];
  mins: Vec3;
  maxs: Vec3;
  firstface: number;
  numfaces: number;
}

export interface SyntheticModel {
  mins: Vec3;
  maxs: Vec3;
  origin: Vec3;
  headnode: Vec4;
  visleafs: number;
  firstface: number;
  numfaces: number;
}

/** What writeMap writes */
export interface SyntheticMap {
  /** The planes, or how many: those are axial, plane i at i * 8 */
  planes: number | SyntheticPlane[];
  vertexes: Vec3[];
  edges: [v0: number, v1: number][];
  surfedges: number[];
  /** The texinfos, or how many: s is x and t is y, and i's miptex is i */
  texinfo: number | SyntheticTexinfo[];
  textures?: SyntheticTexture[];
  faces: SyntheticFace[];
  marksurfaces: number[];
  leafs: SyntheticLeaf[];
  nodes: SyntheticNode[];
  /** A child >= 0 is a clipnode, < 0 contents */
  clipnodes: [planenum: number, front: number, back: number][];
  visleafs: number;
  lighting?: Uint8Array;
  /** The entities lump's text */
  entities?: string;
  /** Without them, one model of every face, 128 units a side */
  models?: SyntheticModel[];
  bspx?: BspxLump[];
}

/**
 * false for BSP29, true for BSP2, "2psb" for RMQ's 2PSB (BSP2 with short node
 * and leaf bounds)
 */
export type SyntheticFormat = boolean | "2psb";

/** A map as a BSP file of the given format */
export function writeMap(
  bsp2: SyntheticFormat,
  map: SyntheticMap,
): Uint8Array<ArrayBuffer> {
  const wide = bsp2 !== false; // BSP2 index widths
  const shortBounds = bsp2 === "2psb"; // 2PSB's node and leaf bounds
  const L: Uint8Array[] = [];
  const { planes, texinfo } = map;
  L[bspfile.LUMP_PLANES] = lump(
    typeof planes === "number" ? planes : planes.length,
    20,
    (v, o, i) => {
      if (typeof planes !== "number") {
        const p = planes[i];
        for (let j = 0; j < 3; j++) v.setFloat32(o + j * 4, p.normal[j], true);
        v.setFloat32(o + 12, p.dist, true);
        v.setInt32(o + 16, p.type, true);
        return;
      }
      v.setFloat32(o + (i % 3) * 4, 1, true); // axial normal
      v.setFloat32(o + 12, i * 8, true); // dist
      v.setInt32(o + 16, i % 3, true); // PLANE_X/Y/Z
    },
  );
  L[bspfile.LUMP_VERTEXES] = lump(map.vertexes.length, 12, (v, o, i) => {
    for (let j = 0; j < 3; j++) {
      v.setFloat32(o + j * 4, map.vertexes[i][j], true);
    }
  });
  L[bspfile.LUMP_EDGES] = lump(map.edges.length, wide ? 8 : 4, (v, o, i) => {
    if (wide) {
      v.setUint32(o, map.edges[i][0], true);
      v.setUint32(o + 4, map.edges[i][1], true);
    } else {
      v.setUint16(o, map.edges[i][0], true);
      v.setUint16(o + 2, map.edges[i][1], true);
    }
  });
  L[bspfile.LUMP_SURFEDGES] = lump(
    map.surfedges.length,
    4,
    (v, o, i) => v.setInt32(o, map.surfedges[i], true),
  );
  L[bspfile.LUMP_TEXINFO] = lump(
    typeof texinfo === "number" ? texinfo : texinfo.length,
    40,
    (v, o, i) => {
      if (typeof texinfo !== "number") {
        const t = texinfo[i];
        for (let j = 0; j < 4; j++) {
          v.setFloat32(o + j * 4, t.vecs[0][j], true);
          v.setFloat32(o + 16 + j * 4, t.vecs[1][j], true);
        }
        v.setInt32(o + 32, t.miptex, true);
        v.setInt32(o + 36, t.flags, true);
        return;
      }
      v.setFloat32(o, 1, true); // s = x
      v.setFloat32(o + 16 + 4, 1, true); // t = y
      if (map.textures !== undefined) {
        const t = map.textures[i];
        if (t.offset !== undefined) {
          v.setFloat32(o + 12, t.offset[0], true);
          v.setFloat32(o + 28, t.offset[1], true);
        }
        v.setInt32(o + 32, i, true); // miptex
        v.setInt32(o + 36, t.flags ?? 0, true);
      }
    },
  );
  if (map.textures !== undefined) {
    const n = map.textures.length;
    let size = 4 + n * 4;
    for (const t of map.textures) {
      size += 40 + (t.pixels !== undefined ? t.pixels.length : 0);
    }
    const textures = new Uint8Array(size);
    const v = new DataView(textures.buffer);
    v.setInt32(0, n, true);
    let o = 4 + n * 4;
    map.textures.forEach((t, i) => {
      v.setInt32(4 + i * 4, o, true);
      if (t.pixels === undefined) {
        textures.set(new TextEncoder().encode(t.name), o);
        v.setUint32(o + 16, 16, true);
        v.setUint32(o + 20, 16, true);
        o += MIPTEX_BODY_BYTES;
        return;
      }
      Miptex_Write(textures, o, t.name, t.width, t.height, t.pixels);
      o += MIPTEX_BODY_BYTES + t.pixels.length;
    });
    L[bspfile.LUMP_TEXTURES] = textures;
  }
  L[bspfile.LUMP_FACES] = lump(map.faces.length, wide ? 28 : 20, (v, o, i) => {
    const f = map.faces[i];
    if (wide) {
      v.setInt32(o, f.planenum, true);
      v.setInt32(o + 4, f.side, true);
      v.setInt32(o + 8, f.firstedge, true);
      v.setInt32(o + 12, f.numedges, true);
      v.setInt32(o + 16, f.texinfo, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 20 + j, f.styles[j]);
      v.setInt32(o + 24, f.lightofs, true);
    } else {
      v.setInt16(o, f.planenum, true);
      v.setInt16(o + 2, f.side, true);
      v.setInt32(o + 4, f.firstedge, true);
      v.setInt16(o + 8, f.numedges, true);
      v.setInt16(o + 10, f.texinfo, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 12 + j, f.styles[j]);
      v.setInt32(o + 16, f.lightofs, true);
    }
  });
  L[bspfile.LUMP_MARKSURFACES] = lump(
    map.marksurfaces.length,
    wide ? 4 : 2,
    (v, o, i) => {
      if (wide) v.setUint32(o, map.marksurfaces[i], true);
      else v.setUint16(o, map.marksurfaces[i], true);
    },
  );
  const leafsize = shortBounds ? 32 : (wide ? 44 : 28);
  L[bspfile.LUMP_LEAFS] = lump(map.leafs.length, leafsize, (v, o, i) => {
    const l = map.leafs[i];
    v.setInt32(o, l.contents, true);
    v.setInt32(o + 4, -1, true); // no vis
    if (shortBounds) {
      for (let j = 0; j < 3; j++) {
        v.setInt16(o + 8 + j * 2, l.mins[j], true);
        v.setInt16(o + 14 + j * 2, l.maxs[j], true);
      }
      v.setUint32(o + 20, l.firstmark, true);
      v.setUint32(o + 24, l.nummark, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 28 + j, l.ambient[j]);
      return;
    }
    for (let j = 0; j < 3; j++) {
      if (wide) {
        v.setFloat32(o + 8 + j * 4, l.mins[j], true);
        v.setFloat32(o + 20 + j * 4, l.maxs[j], true);
      } else {
        v.setInt16(o + 8 + j * 2, l.mins[j], true);
        v.setInt16(o + 14 + j * 2, l.maxs[j], true);
      }
    }

    if (wide) {
      v.setUint32(o + 32, l.firstmark, true);
      v.setUint32(o + 36, l.nummark, true);
    } else {
      v.setUint16(o + 20, l.firstmark, true);
      v.setUint16(o + 22, l.nummark, true);
    }

    for (let j = 0; j < 4; j++) {
      v.setUint8(o + (wide ? 40 : 24) + j, l.ambient[j]);
    }
  });
  const nodesize = shortBounds ? 32 : (wide ? 44 : 24);
  L[bspfile.LUMP_NODES] = lump(map.nodes.length, nodesize, (v, o, i) => {
    const n = map.nodes[i];
    v.setInt32(o, n.planenum, true);
    if (shortBounds) {
      for (let j = 0; j < 2; j++) {
        v.setInt32(o + 4 + j * 4, n.children[j], true);
      }
      for (let j = 0; j < 3; j++) {
        v.setInt16(o + 12 + j * 2, n.mins[j], true);
        v.setInt16(o + 18 + j * 2, n.maxs[j], true);
      }
      v.setUint32(o + 24, n.firstface, true);
      v.setUint32(o + 28, n.numfaces, true);
      return;
    }
    for (let j = 0; j < 2; j++) {
      if (wide) v.setInt32(o + 4 + j * 4, n.children[j], true);
      else v.setInt16(o + 4 + j * 2, n.children[j], true);
    }

    for (let j = 0; j < 3; j++) {
      if (wide) {
        v.setFloat32(o + 12 + j * 4, n.mins[j], true);
        v.setFloat32(o + 24 + j * 4, n.maxs[j], true);
      } else {
        v.setInt16(o + 8 + j * 2, n.mins[j], true);
        v.setInt16(o + 14 + j * 2, n.maxs[j], true);
      }
    }

    if (wide) {
      v.setUint32(o + 36, n.firstface, true);
      v.setUint32(o + 40, n.numfaces, true);
    } else {
      v.setUint16(o + 20, n.firstface, true);
      v.setUint16(o + 22, n.numfaces, true);
    }
  });
  L[bspfile.LUMP_CLIPNODES] = lump(
    map.clipnodes.length,
    wide ? 12 : 8,
    (v, o, i) => {
      const c = map.clipnodes[i];
      v.setInt32(o, c[0], true);
      for (let j = 0; j < 2; j++) {
        if (wide) v.setInt32(o + 4 + j * 4, c[1 + j], true);
        else v.setInt16(o + 4 + j * 2, c[1 + j], true);
      }
    },
  );
  if (map.lighting !== undefined) {
    L[bspfile.LUMP_LIGHTING] = map.lighting;
  }
  if (map.entities !== undefined) {
    const text = new TextEncoder().encode(map.entities);
    const entities = new Uint8Array(text.length + 1); // NUL ends it
    entities.set(text);
    L[bspfile.LUMP_ENTITIES] = entities;
  }
  L[bspfile.LUMP_MODELS] = lump(
    map.models !== undefined ? map.models.length : 1,
    64,
    (v, o, i) => {
      if (map.models !== undefined) {
        const m = map.models[i];
        for (let j = 0; j < 3; j++) {
          v.setFloat32(o + j * 4, m.mins[j], true);
          v.setFloat32(o + 12 + j * 4, m.maxs[j], true);
          v.setFloat32(o + 24 + j * 4, m.origin[j], true);
        }
        for (let j = 0; j < 4; j++) {
          v.setInt32(
            o + 36 + j * 4,
            m.headnode[j],
            true,
          );
        }
        v.setInt32(o + 52, m.visleafs, true);
        v.setInt32(o + 56, m.firstface, true);
        v.setInt32(o + 60, m.numfaces, true);
        return;
      }
      for (let j = 0; j < 3; j++) {
        v.setFloat32(o + j * 4, -64, true);
        v.setFloat32(o + 12 + j * 4, 64, true);
      }

      v.setInt32(o + 52, map.visleafs, true);
      v.setInt32(o + 60, map.faces.length, true);
    },
  );
  const version = shortBounds ?
    bspfile.BSP2VERSION_2PSB :
    (wide ? bspfile.BSP2VERSION_BSP2 : bspfile.BSPVERSION);
  return buildBsp(version, L, map.bspx);
}

/**
 * A small map that fits both formats: a square face and a triangle, two
 * nodes over three leafs (one of them water), and a two-node clip hull.
 */
export function smallMap(): SyntheticMap {
  return {
    planes: 3,
    vertexes: [[0, 0, 0], [64, 0, 0], [64, 64, 0], [0, 64, 0], [32, 96, 16]],
    edges: [[0, 0], [0, 1], [1, 2], [2, 3], [3, 0], [2, 4], [4, 3]],
    surfedges: [1, 2, 3, 4, -3, 5, 6],
    texinfo: 1,
    faces: [
      {
        planenum: 2,
        side: 0,
        firstedge: 0,
        numedges: 4,
        texinfo: 0,
        styles: [0, 1, 255, 255],
        lightofs: -1,
      },
      {
        planenum: 1,
        side: 1,
        firstedge: 4,
        numedges: 3,
        texinfo: 0,
        styles: [5, 255, 255, 255],
        lightofs: 64,
      },
    ],
    marksurfaces: [0, 1, 1],
    leafs: [
      {
        contents: bspfile.CONTENTS_SOLID,
        mins: [0, 0, 0],
        maxs: [0, 0, 0],
        firstmark: 0,
        nummark: 0,
        ambient: [0, 0, 0, 0],
      },
      {
        contents: bspfile.CONTENTS_EMPTY,
        mins: [-64, -64, -32],
        maxs: [0, 64, 32],
        firstmark: 0,
        nummark: 2,
        ambient: [1, 2, 3, 4],
      },
      {
        contents: bspfile.CONTENTS_WATER,
        mins: [0, -64, -32],
        maxs: [64, 64, 32],
        firstmark: 2,
        nummark: 1,
        ambient: [9, 0, 0, 7],
      },
    ],
    nodes: [
      {
        planenum: 0,
        children: [1, -1 - 1],
        mins: [-64, -64, -32],
        maxs: [64, 64, 32],
        firstface: 0,
        numfaces: 1,
      },
      {
        planenum: 1,
        children: [-1 - 2, -1 - 0],
        mins: [0, -64, -32],
        maxs: [64, 64, 32],
        firstface: 1,
        numfaces: 1,
      },
    ],
    clipnodes: [[0, 1, bspfile.CONTENTS_EMPTY], [
      1,
      bspfile.CONTENTS_WATER,
      bspfile.CONTENTS_SOLID,
    ]],
    visleafs: 2,
  };
}
