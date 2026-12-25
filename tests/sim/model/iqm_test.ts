// The IQM loader: a well-formed file, what it refuses, and seeded fuzzing of
// truncated and corrupted files (nothing but an IQMError, never an
// out-of-range read).

import { assertEqual, assertExists, assertNear } from "../../support/assert.ts";
import { FZ_Rng } from "../../support/fuzz.ts";
import {
  iqmDefaultModel,
  type IqmModel,
  iqmThreeMeshModel,
  writeIqm,
} from "../../support/iqm_writer.ts";
import { aliasOf, skelOf } from "../../support/model_parts.ts";
import {
  IQMError,
  iqmParseModel,
  modIsIQMData,
  modLoadIQMModel,
} from "../../../src/sim/model/iqm.ts";
import type { SkelModel } from "../../../src/sim/model/skeleton.ts";
import {
  MD5_DONE,
  mod_alias,
  mod_ext_invalid,
  Model,
} from "../../../src/sim/model/types.ts";

const parse = (bytes: Uint8Array): SkelModel =>
  iqmParseModel("progs/test.iqm", bytes);

/**
 * What the parser threw, which has no cause: an IQMError with one is a bug in
 * the parser caught on the way out
 */
function refusal(e: unknown, label: string): IQMError {
  if (e instanceof IQMError && e.cause === undefined) return e;
  throw new Error(label + ": " + e, { cause: e });
}

function assertThrowsIQM(
  bytes: Uint8Array,
  pattern: RegExp | undefined,
  label: string,
): void {
  try {
    parse(bytes);
  } catch (e) {
    const { message } = refusal(e, label);
    if (pattern !== undefined && pattern.test(message) === false) {
      throw new Error(label + ": wrong message: " + message);
    }
    return;
  }
  throw new Error(label + ": parsed");
}

/** Every index of a parsed model is inside it, so skinning can't read wide */
function assertConsistent(skel: SkelModel, label: string): void {
  assertEqual(skel.idx.length, skel.numverts * 4, label + ": idx");
  assertEqual(skel.weight.length, skel.numverts * 4, label + ": weight");
  assertEqual(skel.xyz.length, skel.numverts * 3, label + ": xyz");
  assertEqual(skel.indexes.length, skel.numtris * 3, label + ": indexes");
  assertEqual(
    skel.posedata.length,
    skel.numposes * skel.numjoints * 12,
    label + ": posedata",
  );
  for (let v = 0; v < skel.numverts * 4; v++) {
    if (skel.idx[v] >= skel.numjoints) throw new Error(label + ": bone");
    if (skel.weight[v] > 0 === false && skel.weight[v] !== 0) {
      throw new Error(label + ": weight");
    }
  }
  for (const a of [skel.xyz, skel.posedata, skel.bindposes, skel.weight]) {
    for (const x of a) {
      if (Number.isFinite(x) === false) throw new Error(label + ": finite");
    }
  }
  for (const i of skel.indexes) {
    if (i >= skel.numverts) throw new Error(label + ": index");
  }
  for (let j = 0; j < skel.numjoints; j++) {
    if (skel.parents[j] >= j) throw new Error(label + ": parent");
  }
  for (const a of skel.anims ?? []) {
    if (a.firstFrame + a.numFrames > skel.numposes) {
      throw new Error(label + ": anim");
    }
  }
}

function parsesOrIQMError(bytes: Uint8Array, label: string): SkelModel | null {
  let skel: SkelModel;
  try {
    skel = parse(bytes);
  } catch (e) {
    refusal(e, label);
    return null;
  }
  assertConsistent(skel, label);
  return skel;
}

Deno.test("an IQM file loads its bones, mesh, poses and animations", () => {
  const skel = parse(writeIqm());
  assertEqual(skel.numjoints, 2, "bones");
  assertEqual(skel.names.join(), "root,head", "names");
  assertEqual(skel.parents.join(), "-1,0", "parents");
  assertEqual(skel.shader, "skin", "material");
  assertEqual(skel.numverts, 3, "vertices");
  assertEqual(skel.numtris, 1, "triangles");
  // the file is counter-clockwise (its normals face -y, as the triangle does);
  // a SkelModel winds as a .mdl, clockwise
  assertEqual(skel.indexes.join(), "0,2,1", "wound as a .mdl");
  assertEqual(skel.xyz[3], 10, "vertex 1 x");
  assertEqual(skel.st[5], 1, "vertex 2 t");
  assertEqual(skel.numposes, 2, "poses");
  // bind pose of the child: 10 up from the root
  assertNear(skel.bindposes[12 + 11], 10, 1e-5, "head bind z");
  // pose 0 is the bind pose, so every bone's skin matrix is the identity
  for (let j = 0; j < 2; j++) {
    assertNear(skel.posedata[j * 12 + 3], 0, 1e-5, "pose 0 tx");
    assertNear(skel.posedata[j * 12 + 11], 0, 1e-5, "pose 0 tz");
    assertNear(skel.posedata[j * 12], 1, 1e-6, "pose 0 xx");
  }
  // pose 1 moves the root, and with it the head, 5 along x
  assertNear(skel.posedata[24 + 3], 5, 1e-5, "pose 1 root tx");
  assertNear(skel.posedata[36 + 3], 5, 1e-5, "pose 1 head tx");
  assertNear(skel.posedata[36 + 11], 0, 1e-5, "pose 1 head tz");
  // weights: one bone each, whole
  assertEqual(skel.idx[8], 1, "vertex 2 bone");
  assertNear(skel.weight[8], 1, 1e-6, "vertex 2 weight");
  assertEqual(skel.maxinfluences, 1, "influences");
  assertEqual(skel.anims?.length, 1, "animations");
  assertEqual(skel.anims?.[0].name, "walk", "animation name");
  assertEqual(skel.anims?.[0].framerate, 5, "rate");
  assertEqual(skel.anims?.[0].loop, true, "loop");
  assertConsistent(skel, "default");
});

Deno.test("a version 1 file, which keeps the rotation's w negative, gives the same model", () => {
  const v2 = parse(writeIqm());
  const v1 = parse(writeIqm({ ...iqmDefaultModel(), version: 1 }));
  assertEqual(v1.numjoints, v2.numjoints, "bones");
  for (let i = 0; i < v2.posedata.length; i++) {
    assertNear(v1.posedata[i], v2.posedata[i], 1e-5, "pose " + i);
  }
});

Deno.test("bone weights are renormalised and a vertex keeps four of them", () => {
  const m = iqmDefaultModel();
  m.verts[0].b = [0, 1, 0, 1];
  m.verts[0].w = [100, 50, 0, 50];
  const skel = parse(writeIqm(m));
  assertEqual(skel.idx[0], 0, "first");
  assertEqual(skel.idx[1], 1, "second");
  assertEqual(skel.idx[3], 1, "fourth");
  assertNear(skel.weight[0], 0.5, 1e-6, "first weight");
  assertNear(skel.weight[1], 0.25, 1e-6, "second weight");
  assertEqual(skel.weight[2], 0, "dropped");
  assertEqual(skel.maxinfluences, 3, "influences");
});

Deno.test("a mesh with no bones gets one that moves nothing, and no normals are computed", () => {
  const m = iqmDefaultModel();
  m.joints = [];
  m.frames = [];
  m.anims = [];
  m.noNormals = true;
  const skel = parse(writeIqm(m));
  assertEqual(skel.numjoints, 1, "one bone");
  assertEqual(skel.numposes, 1, "one pose");
  assertNear(skel.posedata[0], 1, 1e-6, "identity");
  assertNear(skel.weight[0], 1, 1e-6, "stuck to it");
  // the triangle faces +y by its winding; normals come from the mesh
  let length = 0;
  for (let c = 0; c < 3; c++) length += skel.normals[c] * skel.normals[c];
  assertNear(length, 1, 1e-5, "unit normal");
  assertConsistent(skel, "static");
});

Deno.test("a file wound the other way, by its normals, gives the same triangles", () => {
  const m = iqmDefaultModel();
  m.tris = [[0, 2, 1]];
  const clockwise = parse(writeIqm(m));
  assertEqual(clockwise.indexes.join(), "0,2,1", "normals decide");
  // the same winding with every normal turned round is the other way
  const flipped = iqmDefaultModel();
  for (const v of flipped.verts) v.n = [0, 1, 0];
  assertEqual(parse(writeIqm(flipped)).indexes.join(), "0,1,2", "turned");
  // no normals: counter-clockwise is assumed, and normals face the front
  const bare = iqmDefaultModel();
  bare.noNormals = true;
  const skel = parse(writeIqm(bare));
  assertEqual(skel.indexes.join(), "0,2,1", "assumed counter-clockwise");
  assertNear(skel.normals[1], -1, 1e-5, "computed normal faces -y");
});

Deno.test("an IQM is recognised by its magic", () => {
  assertEqual(modIsIQMData(writeIqm()), true, "iqm");
  assertEqual(modIsIQMData(new Uint8Array(40)), false, "zeros");
  assertEqual(modIsIQMData(new Uint8Array(4)), false, "short");
});

Deno.test("a file that is no IQM, or lies about itself, is refused", () => {
  const good = writeIqm();
  assertThrowsIQM(new Uint8Array(10), /truncated/, "empty");
  assertThrowsIQM(good.subarray(0, 123), /truncated/, "header");
  const bad = good.slice();
  bad[0] = 0x58;
  assertThrowsIQM(bad, /not an IQM/, "magic");
  const version = good.slice();
  new DataView(version.buffer).setUint32(16, 3, true);
  assertThrowsIQM(version, /version 3/, "version");
  assertThrowsIQM(good.subarray(0, good.length - 1), /bytes/, "short file");
  assertThrowsIQM(writeIqm(undefined, { filesize: 100 }), /bytes/, "size");

  const refuse = (
    what: string,
    change: (m: IqmModel) => void,
    pattern: RegExp,
  ) => {
    const m = iqmDefaultModel();
    change(m);
    assertThrowsIQM(writeIqm(m), pattern, what);
  };
  refuse("triangle vertex", (m) => m.tris[0][2] = 3, /vertex 3/);
  refuse("parent after the bone", (m) => m.joints[0].parent = 1, /parent 1/);
  refuse("parent below -1", (m) => m.joints[1].parent = -2, /parent -2/);
  refuse("blend bone", (m) => m.verts[1].b[0] = 2, /bone 2 of 2/);
  refuse("animation range", (m) => m.anims[0].count = 3, /outside/);
  refuse("no triangles", (m) => m.tris = [], /no mesh/);
});

Deno.test("counts and offsets outside the file are refused, not read", () => {
  const good = writeIqm();
  const set = (o: number, v: number) => {
    const b = good.slice();
    new DataView(b.buffer).setUint32(o, v, true);
    return b;
  };
  assertThrowsIQM(set(48, 0x7fffffff), /too many/, "vertices");
  assertThrowsIQM(set(56, 0xffffffff), /too many/, "triangles");
  assertThrowsIQM(set(68, 100000), /bones/, "bones");
  assertThrowsIQM(set(92, 0xffffffff), /too many/, "frames");
  assertThrowsIQM(set(84, 0xffffffff), /too many/, "animations");
  assertThrowsIQM(set(40, 0xfffffff0), /meshes/, "mesh offset");
  assertThrowsIQM(set(60, good.length - 4), /triangles/, "triangle offset");
  assertThrowsIQM(set(72, good.length), /bones/, "bone offset");
  assertThrowsIQM(set(96, 7), /frame channels/, "channel count");
  // a string offset outside the text
  const text = good.slice();
  const ofsMeshes = new DataView(text.buffer).getUint32(40, true);
  new DataView(text.buffer).setUint32(ofsMeshes + 4, 9999, true);
  assertThrowsIQM(text, undefined, "text offset");
});

Deno.test("an IQM cut short at any length is refused", () => {
  const good = writeIqm();
  for (let n = 0; n < good.length; n++) {
    assertThrowsIQM(good.subarray(0, n), undefined, "length " + n);
  }
});

Deno.test("each header field set to an edge value gives a refusal or a sound model", () => {
  for (const version of [1, 2]) {
    const good = writeIqm({ ...iqmDefaultModel(), version });
    const edges = [
      0,
      1,
      2,
      3,
      good.length - 1,
      good.length,
      good.length + 1,
      0x7fffffff,
      0x80000000,
      0xfffffffe,
      0xffffffff,
    ];
    for (let o = 16; o < 124; o += 4) {
      for (const v of edges) {
        const b = good.slice();
        new DataView(b.buffer).setUint32(o, v, true);
        parsesOrIQMError(b, `v${version} field ${o} = ${v}`);
      }
    }
  }
});

Deno.test("every byte of the file set to an edge value gives a refusal or a sound model", () => {
  const good = writeIqm();
  for (let o = 0; o < good.length; o++) {
    for (const v of [0, 1, 0x7f, 0x80, 0xff]) {
      const b = good.slice();
      b[o] = v;
      parsesOrIQMError(b, `byte ${o} = ${v}`);
    }
  }
});

Deno.test("seeded corruption of IQM files gives a refusal or a sound model", () => {
  const rng = FZ_Rng(0x1c0de);
  const sources = [
    writeIqm(),
    writeIqm({ ...iqmDefaultModel(), version: 1 }),
  ];
  let sound = 0;
  for (let i = 0; i < 3000; i++) {
    const b = rng.pick(sources).slice();
    const flips = 1 + rng.int(6);
    for (let f = 0; f < flips; f++) {
      const o = rng.int(b.length);
      switch (rng.int(3)) {
        case 0:
          b[o] = rng.byte();
          break;
        case 1:
          b[o] ^= 1 << rng.int(8);
          break;
        default:
          // a whole word, to reach counts and offsets
          new DataView(b.buffer).setUint32(
            o & ~3,
            rng.pick([0, 1, 0xffffffff, 0x7fffffff, rng.int(1 << 20)]),
            true,
          );
      }
    }
    if (parsesOrIQMError(b, "case " + i) !== null) sound++;
  }
  // the file is mostly floats, so most flips still parse; the rest is checked
  if (sound === 0) throw new Error("no corrupted file parsed");
});

Deno.test("modLoadIQMModel makes an alias model of the frames, or marks the file invalid", () => {
  const mod = new Model();
  mod.name = "progs/test.iqm";
  mod.needload = true;
  const bytes = writeIqm();
  modLoadIQMModel(
    mod,
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  );
  assertEqual(mod.type, mod_alias, "type");
  assertEqual(mod.numframes, 1, "a frame an animation");
  assertEqual(mod.md5state, MD5_DONE, "nothing to replace it with");
  const hdr = aliasOf(mod.cache.data);
  assertEqual(skelOf(hdr).numjoints, 2, "skeleton");
  assertEqual(hdr.frames[0].name, "walk", "the animation's name");
  assertEqual(hdr.frames[0].numposes, 2, "its poses");
  assertEqual(hdr.frames[0].loop, true, "it loops");
  assertNear(hdr.frames[0].interval, 0.2, 1e-6, "interval from the rate");
  // the box holds every pose: the root is moved 5 along x in pose 1
  if (mod.maxs[0] < 10 + 5 - 1e-3) throw new Error("box misses pose 1");

  const broken = new Model();
  broken.name = "progs/broken.iqm";
  broken.needload = true;
  const cut = writeIqm().slice(0, 200);
  modLoadIQMModel(broken, cut.buffer);
  assertEqual(broken.type, mod_ext_invalid, "invalid");
  assertEqual(broken.needload, false, "not read again");
});

Deno.test("a vertex or pose that is not a number is refused", () => {
  const m = iqmDefaultModel();
  m.verts[0].p = [NaN, 0, 0];
  assertThrowsIQM(writeIqm(m), /not a number/, "NaN vertex");
  const b = iqmDefaultModel();
  b.joints[1].t = [Infinity, 0, 0];
  assertThrowsIQM(writeIqm(b), /not a number/, "infinite bone");
});

Deno.test("a file with no animations has a frame a pose, and a non-looping animation holds", () => {
  const load = (m: IqmModel) => {
    const mod = new Model();
    mod.name = "progs/frames.iqm";
    mod.needload = true;
    const bytes = writeIqm(m);
    modLoadIQMModel(
      mod,
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    );
    return aliasOf(mod.cache.data);
  };
  const bare = iqmDefaultModel();
  bare.anims = [];
  const hdr = load(bare);
  assertEqual(hdr.numframes, 2, "a frame a pose");
  assertEqual(hdr.frames[1].firstpose, 1, "frame 1 is pose 1");
  assertEqual(hdr.frames[1].numposes, 1, "a single pose");

  const once = iqmDefaultModel();
  once.anims[0].flags = 0;
  const held = load(once);
  assertEqual(held.frames[0].loop, false, "not looping");
});

Deno.test("a model's relative poses are each bone's matrix under its parent", () => {
  const skel = parse(writeIqm());
  // 2 poses of 2 bones: pose 0 is the bind pose, pose 1 moves the root 5 on x
  assertExists(skel.relposes);
  assertEqual(skel.relposes.length, 2 * 2 * 12, "length");
  assertNear(skel.relposes[(0 * 2 + 0) * 12 + 3], 0, 1e-6, "root x, pose 0");
  assertNear(skel.relposes[(1 * 2 + 0) * 12 + 3], 5, 1e-6, "root x, pose 1");
  // the child sits 10 above its parent in both, not 10 above the origin
  assertNear(skel.relposes[(1 * 2 + 1) * 12 + 11], 10, 1e-6, "child z");
  assertNear(skel.relposes[(1 * 2 + 1) * 12 + 3], 0, 1e-6, "child x");
  // a static mesh's one bone is the identity
  const bare = iqmDefaultModel();
  bare.joints = [];
  bare.frames = [];
  bare.anims = [];
  for (const v of bare.verts) v.b = [0, 0, 0, 0];
  const none = parse(writeIqm(bare));
  assertEqual(none.relposes?.length, 12, "one identity bone");
  assertEqual(none.relposes?.[0], 1, "identity");
});

Deno.test("an FTE_EVENT extension gives each animation its events by time", () => {
  const m = iqmDefaultModel();
  m.anims.push({ name: "idle", first: 0, count: 2, fps: 2, flags: 0 });
  m.events = [
    { anim: 0, t: 0.3, code: 7, data: "late" },
    { anim: 0, t: 0.1, code: 5, data: "first" },
    { anim: 0, t: 0.3, code: 8, data: "tie" },
    { anim: 1, t: 1, code: 9, data: "idle" },
    { anim: 9, t: 0, code: 1, data: "no such animation" },
    { anim: 0, t: NaN, code: 2, data: "not a time" },
  ];
  for (const lead of [false, true]) {
    m.leadExtension = lead;
    const anims = parse(writeIqm(m)).anims;
    assertEqual(
      anims?.[0].events?.map((e) => e.code).join(),
      "5,7,8",
      "by time, a tie after the one before it",
    );
    assertEqual(anims?.[0].events?.[0].data, "first", "its text");
    assertEqual(anims?.[1].events?.length, 1, "the other animation's");
    assertEqual(anims?.[1].events?.[0].code, 9, "its code");
  }
  assertEqual(parse(writeIqm()).anims?.[0].events, undefined, "none without");
});

Deno.test("an extension list that does not hold up leaves the events out, not the model", () => {
  const m = iqmDefaultModel();
  m.events = [{ anim: 0, t: 0.1, code: 5, data: "x" }];
  const good = writeIqm(m);
  assertEqual(parse(good).anims?.[0].events?.length, 1, "read");

  type Patch = (v: DataView, length: number) => void;
  const patched = (patch: Patch) => {
    const b = good.slice();
    patch(new DataView(b.buffer), b.length);
    return parse(b);
  };
  const ext = (b: Uint8Array<ArrayBuffer>) =>
    new DataView(b.buffer).getUint32(120, true);
  const at = ext(good);
  const cases: Record<string, Patch> = {
    "a count that is not whole events": (v) => v.setUint32(at + 4, 17, true),
    "data past the end": (v, len) => v.setUint32(at + 8, len - 8, true),
    "a name outside the text": (v) => v.setUint32(at, 0xffff, true),
    "the list past the end": (v, len) => v.setUint32(120, len - 4, true),
    "a count of a million": (v) => v.setUint32(116, 1e6, true),
    "a link to itself": (v) => v.setUint32(at + 12, at, true),
  };
  for (const [label, patch] of Object.entries(cases)) {
    const skel = patched(patch);
    assertEqual(skel.numjoints, 2, label + ": the model loads");
    // a count too big, or a list that loops back, still reaches the first
    const reached = label === "a count of a million" ||
      label === "a link to itself";
    if (skel.anims?.[0].events !== undefined && reached === false) {
      throw new Error(label + ": events were read");
    }
  }
});

Deno.test("an IQM's meshes of one material are one surface; the others are extra", () => {
  const skel = parse(writeIqm(iqmThreeMeshModel()));
  assertEqual(skel.shader, "a", "the first material");
  assertEqual(skel.meshNames?.join(), "body,arm", "the meshes it draws");
  assertEqual(skel.numverts, 6, "body and arm's vertices");
  assertEqual(skel.numtris, 2, "body and arm's triangles");
  // vertices are numbered as the triangles reach them, wound as a .mdl:
  // the file's vertex 0, 2, 1
  assertEqual(skel.indexes.join(), "0,1,2,3,4,5", "renumbered");
  assertEqual(skel.xyz[skel.indexes[1] * 3 + 2], 10, "the second is the top");
  assertEqual(skel.xyz[3 * 3], 200, "arm's first vertex follows body's");
  assertConsistent(skel, "first surface");
  assertExists(skel.extra);
  assertEqual(skel.extra.length, 1, "one more surface");
  const b = skel.extra[0];
  assertEqual(b.shader, "b", "its material");
  assertEqual(b.meshNames?.join(), "head", "its mesh");
  assertEqual(b.numverts, 3, "its own vertices");
  assertEqual(b.xyz[0], 100, "head's vertex 0 is at x 100");
  assertEqual(b.indexes.join(), "0,1,2", "its triangle, numbered by use");
  assertConsistent(b, "extra surface");
  assertEqual(b.posedata, skel.posedata, "the poses are shared");
  assertEqual(b.numjoints, skel.numjoints, "and the bones");
});

Deno.test("an IQM of one material stays one surface, whatever its meshes", () => {
  const m = iqmThreeMeshModel();
  for (const x of m.meshes) x.material = "a";
  const skel = parse(writeIqm(m));
  assertEqual(skel.extra, undefined, "no extra");
  assertEqual(skel.numverts, 9, "every vertex");
  assertEqual(skel.numtris, 3, "every triangle");
  assertEqual(skel.meshNames?.join(), "body,head,arm", "every mesh");
});

Deno.test("a material whose meshes have no triangles is not a surface", () => {
  const m = iqmThreeMeshModel();
  m.meshes.push(
    {
      name: "none",
      material: "c",
      firstVert: 0,
      numVerts: 0,
      firstTri: 0,
      numTris: 0,
    },
    {
      name: "none2",
      material: "c",
      firstVert: 0,
      numVerts: 0,
      firstTri: 3,
      numTris: 0,
    },
  );
  const skel = parse(writeIqm(m));
  assertEqual(skel.extra?.length, 1, "a and b only");
  assertEqual(skel.extra?.[0].shader, "b", "the one extra is b");
  assertEqual(skel.meshNames?.join(), "body,arm", "the first surface");

  // when every mesh is empty, the model has no mesh
  for (const x of m.meshes) x.numTris = 0;
  assertThrowsIQM(writeIqm(m), /has no mesh/, "all empty");
});

Deno.test("an IQM's bounds hold the meshes of every surface", () => {
  const mod = new Model();
  mod.name = "progs/__iqm_bounds.iqm";
  modLoadIQMModel(mod, writeIqm(iqmThreeMeshModel()).buffer);
  assertEqual(mod.type, mod_alias, "loaded");
  // head, the second surface, is at x 100 to 110 and arm at 200 to 210
  assertEqual(mod.maxs[0] >= 210, true, "arm's end");
  const hdr = aliasOf(mod.cache.data);
  assertEqual(hdr.numverts, 9, "the header counts every surface");
  assertEqual(hdr.numtris, 3, "triangles too");
});

Deno.test("an IQM whose meshes overlap past its triangles is refused", () => {
  const m = iqmThreeMeshModel();
  for (const x of m.meshes) {
    x.firstTri = 0;
    x.numTris = 3;
  }
  assertThrowsIQM(writeIqm(m), /more triangles than the model/, "overlap");
});

Deno.test("an IQM mesh outside the file's triangles is refused", () => {
  const m = iqmThreeMeshModel();
  m.meshes[1].numTris = 5;
  assertThrowsIQM(writeIqm(m), /mesh 1 has triangles/, "mesh range");
});
