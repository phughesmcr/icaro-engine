// Brush models for tests, written as objects that name each other like the
// C's structs, and made into the tables the loader builds.
// Origin: Icaro

import { CONTENTS_SOLID } from "../../src/sim/model/bspfile.ts";
import {
  DLIGHT_WORDS,
  LeafTable,
  NodeTable,
  SURF_DRAWTURB,
  SurfaceTable,
  TexinfoTable,
  type Texture,
} from "../../src/sim/model/types_brush.ts";
import { Model } from "../../src/sim/model/types.ts";
import { makePlanes, type PlaneFixture } from "./hull.ts";

type Numbers = ArrayLike<number>;

export interface TexinfoFixture {
  texture?: Partial<Texture> | null;
  /** The S and T vectors, four numbers each */
  vecs?: Numbers[];
  flags?: number;
}

/** A field that is absent is 0, as in a new table, or as its comment says. */
export interface SurfaceFixture {
  plane?: PlaneFixture;
  texinfo?: TexinfoFixture;
  flags?: number;
  /** The corners, which get vertexes and edges of their own */
  verts?: Numbers[];
  /** Without `verts`, into the model's own `surfedges` */
  firstedge?: number;
  numedges?: number;
  texturemins?: Numbers;
  extents?: Numbers;
  styles?: Numbers;
  /** 4 when absent */
  lmshift?: number;
  /** The face's own S and T vectors; given to every surface or none */
  lmvecs?: Numbers[];
  /** The light samples, which go into `lightdata`; none when absent or null */
  samples?: Numbers | null;
  lightmaptexturenum?: number;
  lightS?: number;
  lightT?: number;
  visframe?: number;
  dlightpvs?: number;
  dlightframe?: number;
  dlightbits?: Numbers;
  cachedDlight?: boolean;
  stained?: boolean;
}

export interface LeafFixture {
  /** CONTENTS_*, which tells a leaf from a node */
  contents: number;
  /** The surfaces the leaf lists */
  surfaces?: SurfaceFixture[];
  /** The compressed row's place in the model's `visdata`; none when absent */
  visofs?: number;
  ambientSoundLevel?: Numbers;
  minmaxs?: Numbers;
  visframe?: number;
}

export interface NodeFixture {
  plane: PlaneFixture;
  children: [ChildFixture, ChildFixture];
  firstsurface?: number;
  numsurfaces?: number;
  minmaxs?: Numbers;
  visframe?: number;
}

type ChildFixture = NodeFixture | LeafFixture;

/** The tables' part of a model; the other fields are the model's own. */
interface Geometry {
  /** The root: a node, or a leaf that fills the world */
  root?: ChildFixture;
  /** In table order, from the solid leaf 0 (null: a plain one); the root's
   * other leafs follow */
  leafs?: (LeafFixture | null)[];
  /** In table order; the surfaces' and nodes' others follow */
  planes?: PlaneFixture[];
  texinfo?: TexinfoFixture[];
  surfaces?: SurfaceFixture[];
}

export type ModelFixture = Geometry & Partial<Omit<Model, keyof Geometry>>;

const isLeaf = (child: ChildFixture): child is LeafFixture =>
  "contents" in child;

/** The number of `item` in `list`, which it is added to. */
function numberOf<T>(list: T[], item: T): number {
  const i = list.indexOf(item);
  return i >= 0 ? i : list.push(item) - 1;
}

/**
 * The model a fixture describes, with the renderer's fields in its tables.
 * Surface, node and leaf numbers follow the fixture's lists; nodes are numbered
 * from the root (0), front child first.
 */
export function makeBrushModel(fixture: ModelFixture): Model {
  const { root, leafs, planes, texinfo, surfaces, ...fields } = fixture;
  const model = new Model();
  const planeList = [...planes ?? []];
  const texinfoList = [...texinfo ?? []];
  const surfaceList = surfaces ?? [];

  if (surfaces !== undefined) {
    for (const s of surfaces) {
      numberOf(planeList, s.plane ?? NO_PLANE);
      numberOf(texinfoList, s.texinfo ?? NO_TEXINFO);
    }
    addSurfaces(model, surfaceList, planeList, texinfoList);
  }

  let nodePlanes: number[] = [];
  if (root !== undefined || leafs !== undefined) {
    const leafList = (leafs ?? [null]).map((l) => l ?? newSolidLeaf());
    const top = root ?? leafList[0];
    nodePlanes = addTree(
      model,
      // a leaf alone gets the node a tree starts with, in front of it all
      isLeaf(top) ? { plane: BELOW_ALL, children: [top, top] } : top,
      leafList,
      surfaceList,
      planeList,
    );
  }

  const planeTable = makePlanes(planeList);
  nodePlanes.forEach((p, i) => model.nodes!.setPlane(i, planeTable, p));
  const texinfoTable = new TexinfoTable(texinfoList.length);
  texinfoList.forEach((t, i) => {
    t.vecs?.forEach((v, j) => texinfoTable.vecs.set(v, i * 8 + j * 4));
    texinfoTable.flags[i] = t.flags ?? 0;
    texinfoTable.texture[i] = (t.texture ?? null) as Texture | null;
  });
  model.planes = planeTable;
  model.texinfo = texinfoTable;
  return Object.assign(model, fields);
}

const NO_PLANE: PlaneFixture = { normal: [0, 0, 1] };
const BELOW_ALL: PlaneFixture = { normal: [0, 0, 1], dist: -1e6 };
const NO_TEXINFO: TexinfoFixture = {};
const newSolidLeaf = (): LeafFixture => ({ contents: CONTENTS_SOLID });

function addSurfaces(
  model: Model,
  list: SurfaceFixture[],
  planes: PlaneFixture[],
  texinfo: TexinfoFixture[],
): void {
  const table = new SurfaceTable(list.length, true);
  const vertexes: number[] = [], edges: number[] = [0, 0];
  const surfedges: number[] = [], lightdata: number[] = [];
  list.forEach((s, i) => {
    table.plane[i] = planes.indexOf(s.plane ?? NO_PLANE);
    table.texinfo[i] = texinfo.indexOf(s.texinfo ?? NO_TEXINFO);
    table.flags[i] = s.flags ?? 0;
    table.firstedge[i] = s.firstedge ?? 0;
    table.numedges[i] = s.numedges ?? 0;
    if (s.verts !== undefined) {
      const first = vertexes.length / 3, n = s.verts.length;
      table.firstedge[i] = surfedges.length;
      table.numedges[i] = n;
      s.verts.forEach((v, j) => {
        vertexes.push(v[0], v[1], v[2]);
        surfedges.push(edges.length / 2);
        edges.push(first + j, first + (j + 1) % n);
      });
    }
    table.texturemins.set(s.texturemins ?? [0, 0], i * 2);
    table.extents.set(s.extents ?? [0, 0], i * 2);
    table.styles.set(s.styles ?? [0, 0, 0, 0], i * 4);
    table.lmshift[i] = s.lmshift ?? 4;
    if (s.lmvecs !== undefined) {
      table.lmvecs ??= new Float32Array(list.length * 8);
      table.lmvecs.set(s.lmvecs[0], i * 8);
      table.lmvecs.set(s.lmvecs[1], i * 8 + 4);
    }
    table.sampleOffset[i] = -1;
    if (s.samples !== undefined && s.samples !== null) {
      table.sampleOffset[i] = lightdata.length;
      lightdata.push(...Array.from(s.samples));
    }
    table.lightmaptexturenum[i] = s.lightmaptexturenum ?? 0;
    table.lightS[i] = s.lightS ?? 0;
    table.lightT[i] = s.lightT ?? 0;
    table.visframe[i] = s.visframe ?? 0;
    table.dlightpvs[i] = s.dlightpvs ?? 0;
    table.dlightframe[i] = s.dlightframe ?? 0;
    table.dlightbits.set(s.dlightbits ?? [], i * DLIGHT_WORDS);
    table.cachedDlight[i] = s.cachedDlight === true ? 1 : 0;
    table.stained[i] = s.stained === true ? 1 : 0;
  });
  model.surfaces = table;
  model.numsurfaces = model.nummodelsurfaces = list.length;
  if (vertexes.length > 0) {
    model.vertexes = new Float32Array(vertexes);
    model.edges = new Uint32Array(edges);
    model.surfedges = new Int32Array(surfedges);
  }
  if (lightdata.length > 0) model.lightdata = new Uint8Array(lightdata);
}

/** Returns each node's plane number. */
function addTree(
  model: Model,
  root: NodeFixture,
  leafs: LeafFixture[],
  surfaces: SurfaceFixture[],
  planes: PlaneFixture[],
): number[] {
  const nodes: NodeFixture[] = [];
  const find = (child: ChildFixture): void => {
    if (isLeaf(child)) {
      numberOf(leafs, child);
      return;
    }
    numberOf(nodes, child);
    child.children.forEach(find);
  };
  find(root);

  const leafTable = new LeafTable(leafs.length, true);
  const marks: number[] = [];
  leafs.forEach((l, i) => {
    leafTable.contents[i] = l.contents;
    leafTable.visofs[i] = l.visofs ?? -1;
    leafTable.firstmarksurface[i] = marks.length;
    leafTable.nummarksurfaces[i] = l.surfaces?.length ?? 0;
    for (const s of l.surfaces ?? []) {
      const k = surfaces.indexOf(s);
      if (k < 0) throw new Error("makeBrushModel: a leaf's surface is unknown");
      marks.push(k);
      if (((s.flags ?? 0) & SURF_DRAWTURB) !== 0) leafTable.liquid[i] = 1;
    }
    leafTable.ambientSoundLevel.set(l.ambientSoundLevel ?? [], i * 4);
    leafTable.minmaxs.set(l.minmaxs ?? EVERYWHERE, i * 6);
    leafTable.visframe[i] = l.visframe ?? 0;
  });

  const nodeTable = new NodeTable(nodes.length, true);
  const nodePlanes = nodes.map((n) => numberOf(planes, n.plane));
  nodes.forEach((n, i) => {
    n.children.forEach((child, side) => {
      const leaf = isLeaf(child);
      const num = leaf ? leafs.indexOf(child) : nodes.indexOf(child);
      nodeTable.children[i * 2 + side] = leaf ? ~num : num;
      (leaf ? leafTable : nodeTable).parent[num] = i;
    });
    nodeTable.firstsurface[i] = n.firstsurface ?? 0;
    nodeTable.numsurfaces[i] = n.numsurfaces ?? 0;
    nodeTable.minmaxs.set(n.minmaxs ?? EVERYWHERE, i * 6);
    nodeTable.visframe[i] = n.visframe ?? 0;
  });

  model.nodes = nodeTable;
  model.numnodes = nodes.length;
  model.leafs = leafTable;
  model.numleafs = leafs.length - 1;
  model.marksurfaces = new Int32Array(marks);
  model.nummarksurfaces = marks.length;
  return nodePlanes;
}

const EVERYWHERE = [-8192, -8192, -8192, 8192, 8192, 8192];

/** The corners of a square facing up, its near left one at (x, 0, z). */
export const square = (size: number, x = 0, z = 0): number[][] => [
  [x, 0, z],
  [x, size, z],
  [x + size, size, z],
  [x + size, 0, z],
];
