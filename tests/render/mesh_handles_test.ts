// The backend's mesh handles (src/render/mesh_handles.ts) and the alias
// readers that look them up. Each test file runs in its own isolate, so the
// first handle minted here is 0: the readers must take it as a mesh.

import { assertEquals, assertNotEquals } from "@std/assert";
import * as THREE from "three";
import type { QuakeTexture } from "../../src/render/definitions.ts";
import type { AliasMaterial } from "../../src/render/materials/alias.ts";

const {
  rAliasMeshAdd,
  rCreateAliasMesh,
  rMesh,
  rMeshCount,
  rMeshDispose,
} = await import(
  "../../src/render/mesh_handles.ts"
);
const { withMdlMesh } = await import("../support/alias_mesh.ts");

function floatBits(f: number): number {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f, true);
  return v.getInt32(0, true);
}

/** One pose of a 4-vertex strip (mesh_test.ts buildHeader), with its mesh. */
// deno-lint-ignore no-explicit-any
function header(): any {
  const pose = Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i, i, i, i & 1]));
  const commands = [4];
  for (let i = 0; i < 4; i++) commands.push(floatBits(i / 4), floatBits(0));
  commands.push(0);
  const hdr = {
    commands,
    posedata: [pose],
    numframes: 1,
    numposes: 1,
    numskins: 0,
    scale: [1, 1, 1],
    scaleOrigin: [0, 0, 0],
    glTextureNum: [],
    mesh: -1,
  };
  withMdlMesh(hdr); // as the front-end's aliasMakeDisplayLists does
  return hdr;
}

// Minted before anything else can mint one
const hdr0 = header();

// The renderer's module cycle, in its safe order (mesh_test.ts)
await import("../../src/render/world_surfaces.ts");
const gl_mesh = await import("../../src/render/mesh.ts");
const { cacheOf, drawAlias } = await import("../support/alias_row.ts");
const { threeResources } = await import("../../src/render/model_upload.ts");
await import("../support/model_bind.ts");

function entity() {
  return {
    frame: 0,
    lerpflags: 0,
    customSkin: null,
    skelBones: null,
    colormap: null,
    model: { name: "progs/test.mdl", type: 2, flags: 0 },
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    currentorigin: new Float32Array(3),
    currentangles: new Float32Array(3),
    previousorigin: new Float32Array(3),
    previousangles: new Float32Array(3),
  };
}

Deno.test("mesh handle 0 is drawn, with its pose templates and cull sphere", () => {
  assertEquals(hdr0.mesh, 0, "the first handle");
  const mesh = rMesh(0)!;
  mesh.cullCenter.set([1, 2, 3]);
  mesh.cullRadius = 50;

  const template = gl_mesh.glDrawAliasFrame(hdr0.mesh, 0);
  assertNotEquals(template, null, "pose 0 built");
  assertEquals(mesh.poses.get(0), template, "cached on handle 0's mesh");
  assertEquals(mesh.indexAttr, template!.indexAttr, "the shared index");

  const e = entity();
  // deno-lint-ignore no-explicit-any
  const drawn: any = drawAlias(
    // deno-lint-ignore no-explicit-any
    e as any,
    hdr0,
    [0.5, 1],
    new Float64Array([0.5, 0.5, 0.5]),
  );
  assertNotEquals(drawn, null, "drawn");
  // deno-lint-ignore no-explicit-any
  const sphere = cacheOf(e as any).aliasGeo!.boundingSphere!;
  assertEquals(sphere.radius, 50, "handle 0's cull radius");
  assertEquals(sphere.center.toArray(), [1, 2, 3], "handle 0's cull center");
});

Deno.test("rMesh is null for -1, past the end and freed handles, which aren't reused", () => {
  assertEquals(rMesh(-1), null, "none");
  assertEquals(rMesh(rMeshCount()), null, "past the end");

  const hdr = header();
  const handle = hdr.mesh;
  assertNotEquals(
    gl_mesh.glDrawAliasFrame(hdr.mesh, 0),
    null,
    "drawn while live",
  );

  threeResources.disposeMesh(handle);
  assertEquals(rMesh(handle), null, "freed");
  assertEquals(
    gl_mesh.glDrawAliasFrame(hdr.mesh, 0),
    null,
    "not drawn once freed",
  );
  rMeshDispose(handle); // a second call does nothing
  rMeshDispose(-1);

  const next = header();
  assertNotEquals(next.mesh, handle, "a new handle");
  assertEquals(rMesh(handle), null, "the freed one stays freed");
});

Deno.test("disposeMesh frees a skeletal model's bone texture with its mesh", () => {
  const handle = threeResources.createAliasMesh({
    kind: "skeletal",
    numVerts: 3,
    numPoses: 1,
    numJoints: 1,
    indices: Uint32Array.from([0, 1, 2]),
    uv: new Float32Array(6),
    position: new Float32Array(9),
    normal: new Float32Array(9),
    joints: new Uint16Array(12),
    weights: new Float32Array(12),
    poses: new Float32Array(12),
    cullCenter: new Float64Array(3),
    cullRadius: 1,
  });
  let freed = 0;
  rMesh(handle)!.skel!.boneTexture.addEventListener("dispose", () => freed++);
  threeResources.disposeMesh(handle);
  assertEquals(freed, 1, "freed");
  assertEquals(rMesh(handle), null, "no mesh");
});

Deno.test("surfaces of one model share a bone texture, freed with the last", () => {
  const poses = new Float32Array(12 * 64);
  const make = () =>
    threeResources.createAliasMesh({
      kind: "skeletal",
      numVerts: 3,
      numPoses: 64,
      numJoints: 1,
      indices: Uint32Array.from([0, 1, 2]),
      uv: new Float32Array(6),
      position: new Float32Array(9),
      normal: new Float32Array(9),
      joints: new Uint16Array(12),
      weights: new Float32Array(12),
      poses,
      cullCenter: new Float64Array(3),
      cullRadius: 1,
    });
  const a = make();
  const b = make();
  const tex = rMesh(a)!.skel!.boneTexture;
  assertEquals(rMesh(b)!.skel!.boneTexture === tex, true, "one texture");
  let freed = 0;
  tex.addEventListener("dispose", () => freed++);
  threeResources.disposeMesh(a);
  assertEquals(freed, 0, "still used");
  threeResources.disposeMesh(b);
  assertEquals(freed, 1, "freed once");
});

Deno.test("disposeMesh frees the materials the model has made", () => {
  const { mesh: handle } = header();
  const freed: string[] = [];
  const material = (name: string) => {
    const made = new THREE.Material();
    made.addEventListener("dispose", () => freed.push(name));
    return made as unknown as AliasMaterial;
  };
  const { materials } = rMesh(handle)!;
  materials.set(null, [material("unlit"), material("lit")]);
  materials.set({} as QuakeTexture, [material("skin"), null]);
  threeResources.disposeMesh(handle);
  assertEquals(freed, ["unlit", "lit", "skin"]);
});

Deno.test("a header without a mesh is not drawn", () => {
  const hdr = header();
  hdr.mesh = -1; // as with no renderer at load
  assertEquals(gl_mesh.glDrawAliasFrame(hdr.mesh, 0), null, "no pose template");
  // a skeletal model's mesh, with no .mdl streams
  hdr.mesh = rAliasMeshAdd({
    ...rMesh(withMdlMesh(header()).mesh)!,
    mdl: null,
  });
  assertEquals(gl_mesh.glDrawAliasFrame(hdr.mesh, 0), null, "no .mdl streams");
  hdr.mesh = -1;
  assertEquals(
    drawAlias(
      // deno-lint-ignore no-explicit-any
      entity() as any,
      hdr,
      [0.5, 1],
      new Float64Array([0.5, 0.5, 0.5]),
    ),
    null,
    "no mesh drawn",
  );
});

Deno.test("createAliasMesh shares one index and uv across poses and decodes each pose once", () => {
  const hdr = header();
  // a second pose: every vertex one unit up in x, normal index 2
  hdr.posedata.push(
    Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i + 1, i, i, 2])),
  );
  hdr.scale = [2, 2, 2];
  hdr.scaleOrigin = [10, 0, 0];
  withMdlMesh(hdr);
  const mesh = rMesh(hdr.mesh)!;
  assertEquals(mesh.mdl!.numPoses, 2);
  assertEquals(mesh.poses.size, 0, "no pose decoded before it is drawn");
  assertEquals(mesh.indexAttr!.array instanceof Uint16Array, true);
  assertEquals(Array.from(mesh.indexAttr!.array), [0, 2, 1, 2, 3, 1]);
  assertEquals(Array.from(mesh.uvAttr!.array), [
    0,
    0,
    0.25,
    0,
    0.5,
    0,
    0.75,
    0,
  ]);

  const t1 = gl_mesh.glDrawAliasFrame(hdr.mesh, 1)!;
  assertEquals(mesh.poses.size, 1, "only the pose drawn");
  assertEquals(Array.from(t1.posAttr.array.slice(0, 6)), [12, 0, 0, 14, 2, 2]);
  assertEquals(t1.lightnormalindices, [2, 2, 2, 2]);
  assertEquals(gl_mesh.glDrawAliasFrame(hdr.mesh, 1), t1, "decoded once");
  const t0 = gl_mesh.glDrawAliasFrame(hdr.mesh, 0)!;
  assertEquals(t0.indexAttr, t1.indexAttr, "one index");
  assertEquals(t0.uvAttr, t1.uvAttr, "one uv");
  assertEquals(gl_mesh.glDrawAliasFrame(hdr.mesh, 2), null, "no such pose");
});

Deno.test("createAliasMesh indexes past 65535 vertexes with 32 bits", () => {
  const numVerts = 65537;
  const handle = rCreateAliasMesh({
    kind: "mdl",
    numVerts,
    numPoses: 1,
    indices: Uint32Array.from([0, 65536, 1]),
    uv: new Float32Array(numVerts * 2),
    poses: [new Uint8Array(numVerts * 4)],
    scale: [1, 1, 1],
    scaleOrigin: [0, 0, 0],
    cullCenter: new Float64Array([1, 2, 3]),
    cullRadius: 4,
  });
  const mesh = rMesh(handle)!;
  assertEquals(mesh.indexAttr!.array instanceof Uint32Array, true);
  assertEquals(mesh.indexAttr!.array[1], 65536);
  assertEquals(Array.from(mesh.cullCenter), [1, 2, 3]);
  assertEquals(mesh.cullRadius, 4);
  rMeshDispose(handle);
});
