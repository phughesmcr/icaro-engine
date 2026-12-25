// Writes IQM (Inter-Quake Model) files from invented values, for tests of the
// parser (src/sim/model/iqm.ts). No model data.

const HEADER = 124;

export interface IqmJoint {
  name: string;
  parent: number;
  /** Translation */
  t: number[];
  /** Rotation (x, y, z, w; a v1 file keeps x, y, z) */
  q: number[];
  /** Scale */
  s: number[];
}

export interface IqmVertex {
  p: number[];
  st: number[];
  n: number[];
  /** Four bones, and their weights as bytes */
  b: number[];
  w: number[];
}

export interface IqmMesh {
  name: string;
  material: string;
  firstVert: number;
  numVerts: number;
  firstTri: number;
  numTris: number;
}

/** An event of the `FTE_EVENT` extension */
export interface IqmEvent {
  anim: number;
  t: number;
  code: number;
  data: string;
}

export interface IqmModel {
  version: number;
  /** Of the one mesh, when there are no `meshes` */
  material: string;
  joints: IqmJoint[];
  verts: IqmVertex[];
  tris: number[][];
  /**
   * Per frame, per bone: the translation (whole numbers, as the file keeps
   * them in unsigned shorts with a scale of 1)
   */
  frames: number[][][];
  anims: {
    name: string;
    first: number;
    count: number;
    fps: number;
    flags: number;
  }[];
  bounds: boolean;
  /** By default one mesh of everything */
  meshes?: IqmMesh[];
  noNormals?: boolean;
  events?: IqmEvent[];
  /** The name the events' extension has, for `FTE_EVENT` */
  extensionName?: string;
  /** Puts another extension before the events' in the list */
  leadExtension?: boolean;
}

/**
 * The default model: a root bone at the origin and a child 10 units above it,
 * a triangle whose vertices 0 and 1 follow the root and 2 follows the child,
 * and two frames: the bind pose, then the root moved 5 units along x.
 */
export function iqmDefaultModel(): IqmModel {
  return {
    version: 2,
    material: "skin",
    joints: [
      { name: "root", parent: -1, t: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] },
      { name: "head", parent: 0, t: [0, 0, 10], q: [0, 0, 0, 1], s: [1, 1, 1] },
    ],
    verts: [
      {
        p: [0, 0, 0],
        st: [0, 0],
        n: [0, -1, 0],
        b: [0, 0, 0, 0],
        w: [255, 0, 0, 0],
      },
      {
        p: [10, 0, 0],
        st: [1, 0],
        n: [0, -1, 0],
        b: [0, 0, 0, 0],
        w: [255, 0, 0, 0],
      },
      {
        p: [0, 0, 10],
        st: [0, 1],
        n: [0, -1, 0],
        b: [1, 0, 0, 0],
        w: [255, 0, 0, 0],
      },
    ],
    tris: [[0, 1, 2]],
    frames: [
      [[0, 0, 0], [0, 0, 10]],
      [[5, 0, 0], [0, 0, 10]],
    ],
    anims: [{ name: "walk", first: 0, count: 2, fps: 5, flags: 1 }],
    bounds: true,
  };
}

/** Three meshes of two materials: "a" twice, "b" between them; vertices at x 0, 100 and 200 */
export function iqmThreeMeshModel(): IqmModel & { meshes: IqmMesh[] } {
  const m = iqmDefaultModel();
  const base = m.verts;
  m.verts = [];
  for (let k = 0; k < 3; k++) {
    for (const v of base) {
      m.verts.push({ ...v, p: [v.p[0] + k * 100, v.p[1], v.p[2]] });
    }
  }
  m.tris = [[0, 1, 2], [3, 4, 5], [6, 7, 8]];
  const meshes = [
    {
      name: "body",
      material: "a",
      firstVert: 0,
      numVerts: 3,
      firstTri: 0,
      numTris: 1,
    },
    {
      name: "head",
      material: "b",
      firstVert: 3,
      numVerts: 3,
      firstTri: 1,
      numTris: 1,
    },
    {
      name: "arm",
      material: "a",
      firstVert: 6,
      numVerts: 3,
      firstTri: 2,
      numTris: 1,
    },
  ];
  return { ...m, meshes };
}

/** The bytes of the IQM file `m` (see `iqmDefaultModel`) describes */
export function writeIqm(
  m = iqmDefaultModel(),
  opts: { filesize?: number } = {},
): Uint8Array<ArrayBuffer> {
  const version = m.version;
  const nchan = version === 1 ? 9 : 10;
  const jointSize = version === 1 ? 44 : 48;
  const poseSize = version === 1 ? 80 : 88;
  const joints = m.joints;
  const frames = m.frames;
  const anims = m.anims;

  // text: a leading NUL, so offset 0 is the empty string
  const strings = new Map<string, number>();
  const textBytes = [0];
  const text = (s: string): number => {
    if (s === "") return 0;
    const known = strings.get(s);
    if (known !== undefined) return known;
    const at = textBytes.length;
    strings.set(s, at);
    textBytes.push(...new TextEncoder().encode(s), 0);
    return at;
  };
  const meshes = m.meshes ?? [{
    name: "",
    material: m.material,
    firstVert: 0,
    numVerts: m.verts.length,
    firstTri: 0,
    numTris: m.tris.length,
  }];
  const meshText = meshes.map((x) => [text(x.name), text(x.material)]);
  const jointNames = joints.map((j) => text(j.name));
  const animNames = anims.map((a) => text(a.name));
  const events = m.events ?? [];
  const eventText = events.map((e) => text(e.data));
  // the layout below gives each extension and array its offset
  const exts: { name: number; count: number; offset: number }[] = [];
  if (m.leadExtension === true) {
    exts.push({ name: text("FTE_MESH"), count: 0, offset: 0 });
  }
  if (events.length > 0) {
    exts.push({
      name: text(m.extensionName ?? "FTE_EVENT"),
      count: events.length,
      offset: 0,
    });
  }
  while (textBytes.length % 4 !== 0) textBytes.push(0);

  const verts = m.verts;
  const numVerts = verts.length;
  const tris = m.tris;

  // The arrays: position, texcoord and normal as floats; blends only when
  // there are bones
  const arrays = [
    { type: 0, format: 7, size: 3, bytes: numVerts * 12, offset: 0 },
    { type: 1, format: 7, size: 2, bytes: numVerts * 8, offset: 0 },
    { type: 2, format: 7, size: 3, bytes: numVerts * 12, offset: 0 },
  ];
  if (joints.length > 0) {
    arrays.push({
      type: 4,
      format: 1,
      size: 4,
      bytes: numVerts * 4,
      offset: 0,
    });
    arrays.push({
      type: 5,
      format: 1,
      size: 4,
      bytes: numVerts * 4,
      offset: 0,
    });
  }
  if (m.noNormals === true) arrays.splice(2, 1);

  // layout
  let at = HEADER;
  const ofsText = at;
  at += textBytes.length;
  const ofsMeshes = at;
  at += 24 * meshes.length;
  const ofsArrays = at;
  at += arrays.length * 20;
  const ofsTris = at;
  at += tris.length * 12;
  const ofsJoints = at;
  at += joints.length * jointSize;
  const ofsPoses = at;
  at += joints.length * poseSize;
  const ofsAnims = at;
  at += anims.length * 20;
  const ofsFrames = at;
  const numChannels = frames.length > 0 ? joints.length * 3 : 0;
  at += frames.length * numChannels * 2;
  while (at % 4 !== 0) at++;
  const ofsBounds = m.bounds === true && frames.length > 0 ? at : 0;
  if (ofsBounds !== 0) at += frames.length * 32;
  for (const a of arrays) {
    a.offset = at;
    at += a.bytes;
  }
  const ofsExts = exts.length > 0 ? at : 0;
  at += exts.length * 16;
  for (const x of exts) {
    x.offset = at;
    at += x.count * 16;
  }
  const filesize = at;

  const out = new Uint8Array(filesize);
  const view = new DataView(out.buffer);
  const u32 = (o: number, v: number) => view.setUint32(o, v >>> 0, true);
  const i32 = (o: number, v: number) => view.setInt32(o, v, true);
  const f32 = (o: number, v: number) => view.setFloat32(o, v, true);

  for (let i = 0; i < 15; i++) out[i] = "INTERQUAKEMODEL".charCodeAt(i);
  u32(16, version);
  u32(20, opts.filesize ?? filesize);
  u32(28, textBytes.length);
  u32(32, ofsText);
  u32(36, meshes.length);
  u32(40, ofsMeshes);
  u32(44, arrays.length);
  u32(48, numVerts);
  u32(52, ofsArrays);
  u32(56, tris.length);
  u32(60, ofsTris);
  u32(68, joints.length);
  u32(72, ofsJoints);
  u32(76, joints.length);
  u32(80, ofsPoses);
  u32(84, anims.length);
  u32(88, ofsAnims);
  u32(92, frames.length);
  u32(96, numChannels);
  u32(100, ofsFrames);
  u32(104, ofsBounds);
  u32(116, exts.length);
  u32(120, ofsExts);

  out.set(textBytes, ofsText);
  meshes.forEach((x, i) => {
    const o = ofsMeshes + i * 24;
    u32(o, meshText[i][0]);
    u32(o + 4, meshText[i][1]);
    u32(o + 8, x.firstVert);
    u32(o + 12, x.numVerts);
    u32(o + 16, x.firstTri);
    u32(o + 20, x.numTris);
  });

  arrays.forEach((a, i) => {
    const o = ofsArrays + i * 20;
    u32(o, a.type);
    u32(o + 8, a.format);
    u32(o + 12, a.size);
    u32(o + 16, a.offset);
  });
  tris.forEach((t, i) => t.forEach((v, k) => u32(ofsTris + i * 12 + k * 4, v)));

  joints.forEach((j, i) => {
    const o = ofsJoints + i * jointSize;
    u32(o, jointNames[i]);
    i32(o + 4, j.parent);
    const ch = jointChannels(j, version);
    ch.forEach((v, k) => f32(o + 8 + k * 4, v));
  });

  // Each bone animates its three translation channels (bits 0 to 2) with a
  // scale of 1; the rotation and scale are the bone's own
  joints.forEach((j, i) => {
    const o = ofsPoses + i * poseSize;
    i32(o, j.parent);
    u32(o + 4, frames.length > 0 ? 7 : 0);
    const ch = jointChannels(j, version);
    for (let k = 0; k < nchan; k++) {
      f32(o + 8 + k * 4, frames.length > 0 && k < 3 ? 0 : ch[k]);
      f32(o + 8 + nchan * 4 + k * 4, frames.length > 0 && k < 3 ? 1 : 0);
    }
  });

  anims.forEach((a, i) => {
    const o = ofsAnims + i * 20;
    u32(o, animNames[i]);
    u32(o + 4, a.first);
    u32(o + 8, a.count);
    f32(o + 12, a.fps);
    u32(o + 16, a.flags);
  });

  let fo = ofsFrames;
  for (const frame of frames) {
    for (const t of frame) {
      for (let k = 0; k < 3; k++) {
        view.setUint16(fo, t[k], true);
        fo += 2;
      }
    }
  }

  exts.forEach((x, i) => {
    const o = ofsExts + i * 16;
    u32(o, x.name);
    u32(o + 4, x.count * 16);
    u32(o + 8, x.offset);
    u32(o + 12, ofsExts + (i + 1) * 16);
  });
  events.forEach((e, i) => {
    const x = exts[exts.length - 1];
    const o = x.offset + i * 16;
    u32(o, e.anim);
    f32(o + 4, e.t);
    u32(o + 8, e.code);
    u32(o + 12, eventText[i]);
  });

  if (ofsBounds !== 0) {
    frames.forEach((_, i) => {
      for (let k = 0; k < 6; k++) {
        f32(ofsBounds + i * 32 + k * 4, k < 3 ? -20 : 20);
      }
      f32(ofsBounds + i * 32 + 24, 20);
      f32(ofsBounds + i * 32 + 28, 20);
    });
  }

  for (const arr of arrays) {
    verts.forEach((v, i) => {
      if (arr.type === 0) {
        v.p.forEach((x, k) => f32(arr.offset + i * 12 + k * 4, x));
      }
      if (arr.type === 1) {
        v.st.forEach((x, k) => f32(arr.offset + i * 8 + k * 4, x));
      }
      if (arr.type === 2) {
        v.n.forEach((x, k) => f32(arr.offset + i * 12 + k * 4, x));
      }
      if (arr.type === 4) {
        v.b.forEach((x, k) => out[arr.offset + i * 4 + k] = x);
      }
      if (arr.type === 5) {
        v.w.forEach((x, k) => out[arr.offset + i * 4 + k] = x);
      }
    });
  }
  return out;
}

// The channels of a bone in file order: translate[3], rotate (3 in a v1 file,
// which keeps w negative implicitly, else 4), scale[3]
function jointChannels(j: IqmJoint, version: number): number[] {
  if (version === 1) {
    const [x, y, z, w] = j.q;
    const s = w > 0 ? -1 : 1;
    return [...j.t, x * s, y * s, z * s, ...j.s];
  }
  return [...j.t, ...j.q, ...j.s];
}
