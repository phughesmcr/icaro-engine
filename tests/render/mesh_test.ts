// mesh.ts: alias model colour, light, index and material helpers, and
// the gun's FOV scale.
// @ts-nocheck: converted from JavaScript, not typed yet

import * as THREE from "three";
import { assertEqual, assertNear, assertThrows } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_mesh = await import("../../src/render/mesh.ts");
const { DrawCache, drawCaches } = await import(
  "../../src/render/draw_cache.ts"
);
// no player skin: the record isn't read
const _noCache = new DrawCache();
const {
  aliasMaterial,
  aliasRow,
  aliasTable,
  cacheOf,
  drawAlias,
  drawShadow,
} = await import("../support/alias_row.ts");
const { INSTANCE_DOUBLESIZE, INSTANCE_GUN, INSTANCE_VIEWMODEL } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const gl_materials = await import("../../src/render/materials.ts");
const glquake = await import("../../src/render/definitions.ts");
const { gl_overbright_models } = await import(
  "../../src/render/shared/cvars.ts"
);
const { glAliasLight, rGunFovScale } = await import(
  "../../src/render/mesh.ts"
);
const { cl_gun_fovscale, cl_gun_x, cl_gun_y, cl_gun_z, r_waterwarp } =
  await import("../../src/render/shared/cvars.ts");
const { cl } = await import("../../src/client/session.ts");
const { Entity } = await import("../../src/sim/entity_types.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
TR_BindClient();
const { scrInit } = await import("../../src/ui/screen/screen.ts");
const { cvarFindVar } = await import("../../src/console/cvar.ts");
const types_mod = await import("../../src/sim/model/types.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { rTextureAdd } = await import(
  "../../src/render/texture_handles.ts"
);
const { rMesh } = await import("../../src/render/mesh_handles.ts");
const { withMdlMesh } = await import("../support/alias_mesh.ts");
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

function floatBits(f) {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f, true);
  return v.getInt32(0, true);
}

// One frame, one pose of a 4-vertex strip, lit through normals 0 and 1.
function buildHeader() {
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

function buildEntity() {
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

Deno.test("R_DrawAliasModel drives GPU alias lighting uniforms with zero CPU color VBO", () => {
  const oldOverbright = gl_overbright_models.value;
  gl_overbright_models.value = 0;
  try {
    const paliashdr = buildHeader();
    const entity = buildEntity();
    const dots = new Float32Array([0.5, 1.0]);
    const shade = new Float64Array(3);

    shade.fill(0.5);
    const mesh = drawAlias(entity, paliashdr, dots, shade);
    const geo = cacheOf(entity).aliasGeo!;
    const mat = mesh.material;

    // No per-entity CPU vertex color attribute is allocated or uploaded
    assertEqual(geo.attributes.color, undefined, "no CPU color attribute");
    assertEqual(
      "aliasColorArray" in cacheOf(entity),
      false,
      "no CPU color array",
    );
    assertEqual(geo.attributes.pose1 !== undefined, true, "pose1 bound");
    assertEqual(geo.attributes.normal !== undefined, true, "normal bound");
    assertEqual(geo.attributes.normal1 !== undefined, true, "normal1 bound");

    assertEqual(
      mat instanceof gl_materials.AliasMaterial,
      true,
      "TSL AliasMaterial",
    );
    assertEqual(mat.hasLighting, true, "lighting enabled");
    assertNear(mat.shadeColor.x, 0.5, 1e-6, "mono shade r");
    assertNear(mat.shadeColor.y, 0.5, 1e-6, "mono shade g");
    assertNear(mat.shadeColor.z, 0.5, 1e-6, "mono shade b");
    assertEqual(mat.overbrightModels, 1, "overbright off");

    // .lit tinted shade updates RGB uniforms in O(1)
    shade.set([0.8, 0.4, 0.2]);
    const sv = new Float32Array([0, 1, 0]);
    drawAlias(entity, paliashdr, dots, shade, sv);
    assertNear(mat.shadeColor.x, 0.8, 1e-6, "tint r");
    assertNear(mat.shadeColor.y, 0.4, 1e-6, "tint g");
    assertNear(mat.shadeColor.z, 0.2, 1e-6, "tint b");
    assertNear(mat.shadeVector.x, 0, 1e-6, "shadeVector x");
    assertNear(mat.shadeVector.y, 1, 1e-6, "shadeVector y");
    assertNear(mat.shadeVector.z, 0, 1e-6, "shadeVector z");

    // gl_overbright_models toggles uOverbrightModels between 1 and 2
    gl_overbright_models.value = 1;
    drawAlias(entity, paliashdr, dots, shade, sv);
    assertEqual(mat.overbrightModels, 2, "overbright on");

    // Unlit draw disables GPU lighting via uLitEnabled
    drawAlias(entity, paliashdr, null, undefined);
    assertEqual(mat.hasLighting, false, "unlit disables lighting");
  } finally {
    gl_overbright_models.value = oldOverbright;
  }
});

// glDrawAliasFrame: every pose of an alias model shares one index attribute,
// so a pose change doesn't make a new attribute and GL buffer.
// Two poses of one 4-vertex strip (two triangles).
function buildHeaderGlAliasIndex() {
  const pose = () => Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i, i, i, 0]));
  const commands = [4];
  for (let i = 0; i < 4; i++) commands.push(floatBits(i / 4), floatBits(0));
  commands.push(0);
  const hdr = {
    commands,
    posedata: [pose(), pose()],
    scale: [1, 1, 1],
    scaleOrigin: [0, 0, 0],
    glTextureNum: [],
    mesh: -1,
  };
  withMdlMesh(hdr);
  return hdr;
}

Deno.test("GL_DrawAliasFrame shares one index attribute across poses", () => {
  const paliashdr = buildHeaderGlAliasIndex();
  const t0 = gl_mesh.glDrawAliasFrame(paliashdr.mesh, 0);
  const t1 = gl_mesh.glDrawAliasFrame(paliashdr.mesh, 1);

  assertEqual(
    t0.indexAttr !== undefined && t0.indexAttr !== null,
    true,
    "index attribute built",
  );
  assertEqual(t1.indexAttr, t0.indexAttr, "same attribute for both poses");
  assertEqual(
    t0.indexAttr.array instanceof Uint16Array,
    true,
    "Uint16 for a small model",
  );

  // Strip winding as built by glDrawAliasFrame
  const expected = [0, 2, 1, 2, 3, 1];
  assertEqual(t0.indexAttr.count, expected.length, "index count");
  for (let i = 0; i < expected.length; i++) {
    assertEqual(t0.indexAttr.array[i], expected[i], `index ${i}`);
  }
});

Deno.test("GL_AliasLight clamps like glColor3f and stays in display space", () => {
  assertNear(glAliasLight(0), 0, 1e-9, "black");
  assertNear(glAliasLight(-0.5), 0, 1e-9, "negative clamps");
  assertNear(glAliasLight(NaN), 0, 1e-9, "NaN clamps");
  assertNear(glAliasLight(1), 1, 1e-9, "full");
  assertNear(glAliasLight(1.8), 1, 1e-9, "overbright clamps");
  // no sRGB decode: the level is what glColor3f was given
  assertNear(glAliasLight(128 / 255), 128 / 255, 1e-9, "mid");
  assertNear(glAliasLight(5 / 255), 5 / 255, 1e-9, "dim");
  // gl_overbright_models doubles the clamped level
  assertNear(glAliasLight(0.2, true), 0.4, 1e-9, "overbright doubles");
  assertNear(glAliasLight(1.8, true), 2, 1e-9, "clamp then double");
  assertNear(glAliasLight(-1, true), 0, 1e-9, "overbright negative is dark");
});

// rGetAliasMaterial caches by skin texture: a single-frame skin, whose four
// glTextureNum slots hold one texture (modLoadAllSkins), keeps one material
// as cl.time advances; an animated skin still cycles.
function materialsOverTime(skinGroup, hasLighting) {
  const paliashdr = { glTextureNum: [skinGroup.map((t) => rTextureAdd(t))] };
  const entity = new Entity();
  entity.model = { flags: 0 };
  const result = [];
  for (let i = 0; i < 4; i++) {
    cl.time = 1 + i * 0.1 + 0.01;
    result.push(
      aliasMaterial(paliashdr, 0, hasLighting, null, _noCache),
    );
  }

  return result;
}

Deno.test("a single-frame alias skin keeps one material across skin frames", () => {
  const oldTime = cl.time;
  try {
    const tex = { id: 1 };
    const lit = materialsOverTime([tex, tex, tex, tex], true);
    for (let i = 1; i < 4; i++) {
      assertEqual(lit[i], lit[0], `lit material at frame ${i}`);
    }
    assertEqual(lit[0].map, tex, "material uses the skin");
  } finally {
    cl.time = oldTime;
  }
});

Deno.test("an animated alias skin cycles its materials and keeps lit and unlit apart", () => {
  const oldTime = cl.time;
  try {
    const texs = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
    const paliashdr = { glTextureNum: [texs.map((t) => rTextureAdd(t))] };
    const entity = new Entity();
    entity.model = { flags: 0 };

    const seen = new Set();
    for (let i = 0; i < 4; i++) {
      cl.time = 1 + i * 0.1 + 0.01;
      const m = aliasMaterial(paliashdr, 0, true, null, _noCache);
      assertEqual(m.map, texs[Math.floor(cl.time * 10) & 3], `frame ${i} skin`);
      seen.add(m);
    }

    assertEqual(seen.size, 4, "one material per skin frame");

    const unlit = aliasMaterial(paliashdr, 0, false, null, _noCache);
    assertEqual(seen.has(unlit), false, "unlit material is separate");
  } finally {
    cl.time = oldTime;
  }
});

// screen/view_size.ts scrCalcRefdef: fovY = CalcFov( fov, 4, 3 ).
function fovYFor(fov) {
  return Math.atan(3 / (4 / Math.tan(fov / 360 * Math.PI))) * 360 / Math.PI;
}

Deno.test("R_GunFovScale follows Ironwail for fov above 90 only", () => {
  const oldString = cl_gun_fovscale.string;
  const oldValue = cl_gun_fovscale.value;
  const oldFovY = threeTables.view.fovY;

  try {
    if (cl_gun_fovscale.string !== "1") {
      throw new Error(
        `default: expected '1' (QuakeSpasm, Ironwail), got '${cl_gun_fovscale.string}'`,
      );
    }

    threeTables.view.fovY = fovYFor(120);
    cl_gun_fovscale.value = 0;
    assertNear(rGunFovScale(), 1, 1e-6, "cvar 0 leaves the gun unscaled");

    cl_gun_fovscale.value = 1;
    assertNear(
      rGunFovScale(),
      Math.tan(Math.PI / 3),
      1e-6,
      "fov 120, full correction",
    );

    cl_gun_fovscale.value = 0.5;
    assertNear(
      rGunFovScale(),
      1 + (Math.tan(Math.PI / 3) - 1) * 0.5,
      1e-6,
      "fov 120, half correction",
    );

    cl_gun_fovscale.value = 1;
    threeTables.view.fovY = fovYFor(90);
    assertNear(rGunFovScale(), 1, 1e-6, "fov 90");

    threeTables.view.fovY = fovYFor(75);
    assertNear(rGunFovScale(), 1, 1e-6, "fov below 90");
  } finally {
    cl_gun_fovscale.string = oldString;
    cl_gun_fovscale.value = oldValue;
    threeTables.view.fovY = oldFovY;
  }
});

// The draw takes scale, blend and the gun from the instance row, not the
// entity: the front-end has already applied r_lerpmodels and cl.viewent.
Deno.test("rDrawAliasModel draws the row's scale, blend and gun flag", () => {
  const oldFovY = threeTables.view.fovY;
  const oldValue = cl_gun_fovscale.value;
  try {
    const paliashdr = buildHeader();
    const entity = buildEntity();
    const row = aliasRow(entity, paliashdr, 0, false);
    assertEqual(row, 0, "row written");
    aliasTable.scale[row] = 2;
    aliasTable.blend[row] = 0.25;
    let mesh = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(mesh.scale.x, 2, 1e-6, "row scale x");
    assertNear(mesh.scale.z, 2, 1e-6, "row scale z");
    assertNear(mesh.material.lerpBlend, 0.25, 1e-6, "row blend");

    threeTables.view.fovY = fovYFor(120);
    cl_gun_fovscale.value = 1;
    aliasTable.flags[row] |= INSTANCE_GUN;
    aliasTable.scale[row] = 1;
    mesh = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(mesh.scale.x, 1, 1e-6, "gun x unscaled");
    assertNear(mesh.scale.z, rGunFovScale(), 1e-6, "gun z by fovscale");
  } finally {
    threeTables.view.fovY = oldFovY;
    cl_gun_fovscale.value = oldValue;
  }
});

// The row is all the draw sees of the entity (InstanceTable): it is called
// with no entity or header, and here the row says other things than they do.
Deno.test("rDrawAliasModel takes the model's skin from the row, or its first frame", () => {
  const hdr = buildHeader();
  hdr.glTextureNum = [[900, 900, 900, 900]];
  const entity = buildEntity();
  const row = aliasRow(entity, hdr, 0, false);
  const first = new THREE.Texture();
  const second = new THREE.Texture();
  second._fullbright = new THREE.Texture();
  aliasTable.modelSkinFirst[row] = rTextureAdd(first);
  aliasTable.modelSkin[row] = rTextureAdd(second);
  const draw = () => gl_mesh.rDrawAliasModel(aliasTable, row).material;
  assertEqual(draw().map, second, "the skin's frame");
  assertEqual(draw().fullbrightMap, second._fullbright, "with its mask");
  aliasTable.modelSkin[row] = -1;
  assertEqual(draw().map, first, "a frame with no texture");
  aliasTable.modelSkinFirst[row] = -1;
  assertEqual(draw().map, null, "neither");
  assertEqual(
    rMesh(hdr.mesh).materials.size,
    3,
    "materials kept with the mesh, by texture",
  );

  // a coloured skin with no mask of its own shows the model's
  const coloured = new THREE.Texture();
  first._fullbright = new THREE.Texture();
  aliasTable.modelSkinFirst[row] = rTextureAdd(first);
  aliasTable.skin[row] = rTextureAdd(coloured);
  assertEqual(draw().map, coloured, "the coloured skin");
  assertEqual(draw().fullbrightMap, first._fullbright, "the model's mask");
});

Deno.test("rDrawAliasModel draws the row's skin image over its skins once it has loaded", async () => {
  const targa = new Uint8Array(18 + 4); // one 32-bit pixel
  targa[2] = 2;
  targa[12] = targa[14] = 1;
  targa[16] = 32;
  targa.set([1, 2, 3, 255], 18);
  const file = { name: "skins/row.tga", filepos: 0, filelen: targa.length };
  comAddPack({ files: [file], data: targa.buffer });
  const row = aliasRow(buildEntity(), buildHeader(), 0, false);
  const coloured = new THREE.Texture();
  aliasTable.skin[row] = rTextureAdd(coloured);
  aliasTable.skinImage[row] = "skins/row.tga";
  const draw = () => gl_mesh.rDrawAliasModel(aliasTable, row).material;
  assertEqual(draw().map, coloured, "not loaded yet");
  for (let i = 0; i < 100 && draw().map === coloured; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assertEqual([...draw().map.image.data].join(), "3,2,1,255", "the image");
  aliasTable.skinImage[row] = "";
  assertEqual(draw().map, coloured, "a row without one");
});

Deno.test("rDrawAliasModel doubles a row with the double size flag, with gl_doubleeyes", () => {
  const hdr = { ...buildHeader(), scaleOrigin: [1, 2, 3], mesh: -1 };
  withMdlMesh(hdr);
  const row = aliasRow(buildEntity(), hdr, 0, false);
  const oldValue = glquake.gl_doubleeyes.value;
  try {
    glquake.gl_doubleeyes.value = 1;
    aliasTable.scale[row] = 0.5;
    const plain = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(plain.scale.x, 0.5, 1e-6, "no flag");
    aliasTable.flags[row] |= INSTANCE_DOUBLESIZE;
    const eyes = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(eyes.scale.x, 1, 1e-6, "twice the row's scale");
    assertEqual(
      eyes.position.toArray().join(),
      "-0.5,-1,-16.5",
      "moved by the row's scale of the mesh's origin and 30 down",
    );
    glquake.gl_doubleeyes.value = 0;
    const off = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(off.scale.x, 0.5, 1e-6, "gl_doubleeyes 0");
  } finally {
    glquake.gl_doubleeyes.value = oldValue;
  }
});

Deno.test("rDrawAliasModel moves the gun in units of its mesh's scale", () => {
  const hdr = withMdlMesh({ ...buildHeader(), scale: [1, 1, 4], mesh: -1 });
  const row = aliasRow(buildEntity(), hdr, 0, true);
  const { forward } = threeTables.view;
  const saved = Array.from(forward);
  try {
    forward.set([1, 0, 0]);
    cl_gun_z.value = 5;
    const mesh = gl_mesh.rDrawAliasModel(aliasTable, row);
    assertNear(mesh.position.x, 20, 1e-6, "5 units of 4");
  } finally {
    cl_gun_z.value = 0;
    forward.set(saved);
  }
});

Deno.test("rDrawAliasModel draws the row's new mesh at the same pose", () => {
  const entity = buildEntity();
  const a = buildHeader();
  const b = withMdlMesh({ ...buildHeader(), scale: [2, 2, 2], mesh: -1 });
  const draw = (hdr) =>
    gl_mesh.rDrawAliasModel(aliasTable, aliasRow(entity, hdr, 0, false))
      .geometry.attributes.position;
  assertEqual(draw(a), gl_mesh.glDrawAliasFrame(a.mesh, 0).posAttr, "a");
  assertEqual(draw(b), gl_mesh.glDrawAliasFrame(b.mesh, 0).posAttr, "b");
});

Deno.test("glDrawAliasShadow takes its height and scale from the row", () => {
  const hdr = buildHeaderGlAliasIndex();
  const t = aliasTable;
  aliasRow(buildEntity(), hdr, 0, false);
  t.origin[2] = 500; // a step's origin, which the height isn't taken from
  t.originZ[0] = 50;
  const at = (x, scale) => {
    t.scale[0] = scale;
    const shadow = drawShadow(t, [0, 0, 30], [x, 0, 0]);
    shadow.updateMatrix();
    return new THREE.Vector3().fromBufferAttribute(
      shadow.geometry.attributes.position,
      3,
    ).applyMatrix4(shadow.matrix);
  };
  const flat = at(0, 1);
  const slanted = at(1, 1);
  // the fourth vertex is 3 up, and the entity 20 above the floor
  assertNear(flat.x - slanted.x, 23, 1e-5, "slant");
  const big = at(0, 2);
  assertNear(big.x, flat.x * 2, 1e-5, "twice the size");
});

// The shadow blends the row's two poses by the row's blend, as the model does.
Deno.test("glDrawAliasShadow blends the row's poses by its blend", () => {
  const hdr = buildHeaderGlAliasIndex();
  hdr.posedata[1] = Uint8Array.from(
    [0, 1, 2, 3].flatMap((i) => [i + 8, i, i, 0]),
  ); // before the first draw builds the pose templates
  const t = aliasTable;
  t.mesh[0] = hdr.mesh;
  const shadowX = (pose1, pose2, blend) => {
    t.pose1[0] = pose1;
    t.pose2[0] = pose2;
    t.blend[0] = blend;
    const shadow = drawShadow(
      t,
      [0, 0, -24],
      [0, 0, 0],
    );
    return Array.from(shadow.geometry.attributes.position.array)
      .filter((_, i) => i % 3 === 0);
  };
  t.count = 1;
  t.origin.fill(0, 0, 3);
  t.angles.fill(0, 0, 3);
  const a = shadowX(0, 0, 1);
  const b = shadowX(1, 1, 1);
  assertEqual(a.some((x, i) => x !== b[i]), true, "the poses differ");
  const from = shadowX(0, 1, 0);
  const half = shadowX(0, 1, 0.5);
  for (let i = 0; i < a.length; i++) {
    assertNear(from[i], a[i], 1e-6, "blend 0 is pose1, vertex " + i);
    assertNear(half[i], (a[i] + b[i]) / 2, 1e-6, "blend 0.5, vertex " + i);
  }
});

// Each entity's meshes are in its render key's record (draw_cache.ts): the
// draw and the shadow find it by the row's key, and a new pose rebinds it.
Deno.test("the draw and its shadow keep each entity's meshes by its row's key", () => {
  const hdr = buildHeaderGlAliasIndex();
  hdr.posedata[1] = Uint8Array.from(
    [0, 1, 2, 3].flatMap((i) => [i + 8, i, i, 0]),
  );
  const t = aliasTable;
  const draw = (e, pose) => {
    aliasRow(e, hdr);
    t.pose1[0] = pose;
    t.pose2[0] = pose;
    t.blend[0] = 1;
    return {
      mesh: gl_mesh.rDrawAliasModel(t, 0),
      shadow: drawShadow(t, [0, 0, -24], [0, 0, 0]),
    };
  };
  const a = buildEntity();
  const b = buildEntity();
  const da = draw(a, 0);
  const db = draw(b, 0);
  assertEqual(da.mesh !== db.mesh, true, "a mesh each");
  assertEqual(da.shadow !== db.shadow, true, "a shadow each");
  assertEqual(cacheOf(b).aliasMesh, db.mesh, "b's mesh in b's record");
  assertEqual(cacheOf(b).aliasShadowMesh, db.shadow, "and its shadow");

  draw(a, 1);
  assertEqual(
    cacheOf(a).aliasGeo!.attributes.position,
    gl_mesh.glDrawAliasFrame(hdr.mesh, 1).posAttr,
    "pose 1's positions",
  );
  assertEqual(cacheOf(a).aliasPosenum, 1, "the record's pose");

  // a pooled temp entity is cleared field by field each time it's reused
  // (cl_tent.c CL_NewTempEntity): it keeps its key and its record
  const key = a.renderKey;
  const records = drawCaches().length;
  a.model = null;
  a.frame = 0;
  a.origin.fill(0);
  a.model = buildEntity().model;
  assertEqual(draw(a, 0).mesh, da.mesh, "the same mesh");
  assertEqual(a.renderKey, key, "the same key");
  assertEqual(drawCaches().length, records, "no new record");
});

// Ironwail registers cl_gun_fovscale in SCR_Init. r_waterwarp is there too,
// not in the renderer, so a host with no renderer accepts cfgs that set it.
Deno.test("SCR_Init registers cl_gun_fovscale and r_waterwarp", () => {
  scrInit();
  if (cvarFindVar("cl_gun_fovscale") !== cl_gun_fovscale) {
    throw new Error("cl_gun_fovscale is not registered");
  }
  if (cvarFindVar("r_waterwarp") !== r_waterwarp) {
    throw new Error("r_waterwarp is not registered");
  }
});

let pakSerial = 0;

// 5-6. Alias models

// A synthetic MDL with one 8x8 skin and three vertices. tris: array of
// [ facesfront, v0, v1, v2 ]. frames: array of either a pose (array of three
// [ x, y, z ] byte triples) for a single frame, or { group: [ pose, ... ] }.
function buildMdl(tris, frames, numtrisOverride, numverts = 3) {
  const poseSize = 24 + numverts * 4; // daliasframe_t + TriVertx[]
  let size = 84 + 4 + 64 + numverts * 12 + tris.length * 16;
  for (const f of frames) {
    size += f.group !== undefined ?
      4 + 12 + f.group.length * (4 + poseSize) :
      4 + poseSize;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true); // scale
  view.setInt32(48, 1, true); // numskins
  view.setInt32(52, 8, true); // skinwidth
  view.setInt32(56, 8, true); // skinheight
  view.setInt32(60, numverts, true);
  view.setInt32(
    64,
    numtrisOverride !== undefined ? numtrisOverride : tris.length,
    true,
  );
  view.setInt32(68, frames.length, true);
  view.setFloat32(80, 1, true); // size

  let pos = 84 + 4 + 64; // one ALIAS_SKIN_SINGLE skin, left 0
  for (let i = 0; i < numverts; i++, pos += 12) {
    view.setInt32(pos + 4, i * 2, true); // s
    view.setInt32(pos + 8, i, true); // t
  }

  for (const t of tris) {
    for (let j = 0; j < 4; j++) view.setInt32(pos + j * 4, t[j], true);
    pos += 16;
  }

  function writePose(pose) {
    pos += 24; // bboxmin, bboxmax, name
    for (const v of pose) {
      bytes[pos] = v[0];
      bytes[pos + 1] = v[1];
      bytes[pos + 2] = v[2];
      pos += 4;
    }
  }

  for (const f of frames) {
    if (f.group === undefined) {
      view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
      pos += 4;
      writePose(f);
      continue;
    }

    view.setInt32(pos, types_mod.ALIAS_GROUP, true);
    view.setInt32(pos + 4, f.group.length, true);
    pos += 4 + 12;
    for (let i = 0; i < f.group.length; i++, pos += 4) {
      view.setFloat32(pos, 0.1, true); // intervals
    }
    for (const pose of f.group) writePose(pose);
  }

  return bytes;
}

function loadMdl(bytes) {
  const name = "progs/__ironwail_fix_" + (pakSerial++) + ".mdl";
  comAddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  return model_mod.modExtradata(model_mod.modForName(name, true));
}

const TRI = [1, 0, 1, 2];

const POSE = [[0, 0, 0], [4, 0, 0], [0, 4, 0]];

Deno.test("alias models past GLQuake's triangle and command buffers mesh whole", () => {
  // Identical triangles never share a strip edge, so each is its own
  // fan: 7 commands and 3 vertexes each. 2800 overflows GLQuake's 8192
  // commands and vertexorder.
  const numtris = 2800;
  const hdr = loadMdl(buildMdl(new Array(numtris).fill(TRI), [POSE]));
  assertEqual(hdr.numtris, numtris, "numtris");
  assertEqual(hdr.commands.length, numtris * 7 + 1, "command list length");
  assertEqual(hdr.commands[numtris * 7], 0, "end of list marker");
  assertEqual(
    Math.abs(hdr.commands[(numtris - 1) * 7]),
    3,
    "last strip or fan length",
  );
  assertEqual(
    hdr.posedata[0].length,
    numtris * 3 * 4,
    "reordered vertexes (four bytes each)",
  );
});

Deno.test("alias models past QuakeSpasm's limits load, as in Ironwail", () => {
  const numtris = types_mod.MAXALIASTRIS_QS + 1;
  const numverts = 2401;
  const pose = Array.from({ length: numverts }, () => [1, 2, 3]);
  const tris = new Array(numtris).fill(TRI);
  const hdr = loadMdl(buildMdl(tris, [pose], undefined, numverts));
  assertEqual(hdr.numverts, numverts, "numverts");
  assertEqual(hdr.commands.length, numtris * 7 + 1, "command list length");
  assertEqual(hdr.posedata[0].length, numtris * 3 * 4, "reordered vertexes");

  // a smaller model after it still meshes with the grown buffers
  const small = loadMdl(buildMdl([TRI], [POSE]));
  assertEqual(small.commands.length, 8, "one fan");
});

Deno.test("alias model vertex, triangle and frame counts are bounds checked", () => {
  const verts = types_mod.MAXALIASVERTS + 1;
  assertThrows(
    () => loadMdl(buildMdl([TRI], [POSE], undefined, verts)),
    /too many vertices/,
    "numverts",
  );
  assertThrows(
    () => loadMdl(buildMdl([TRI], [POSE], 0x7fffffff)),
    /truncated in triangles/,
    "numtris past the file",
  );

  const poses = new Array(types_mod.MAXALIASFRAMES + 1).fill(POSE);
  assertThrows(
    () => loadMdl(buildMdl([TRI], [{ group: poses }])),
    /posenum >= MAXALIASFRAMES/,
    "group frames",
  );

  // every frame takes a pose, so more frames than MAXALIASFRAMES are
  // refused before they are allocated, not once QuakeSpasm's posenum check
  // is reached (a tiny file could claim 2^31 - 1)
  const singles = new Array(types_mod.MAXALIASFRAMES + 1).fill(POSE);
  assertThrows(
    () => loadMdl(buildMdl([TRI], singles)),
    /^Mod_LoadAliasModel: Invalid # of frames: 1025/,
    "single frames",
  );
  const huge = buildMdl([TRI], [POSE]);
  new DataView(huge.buffer, huge.byteOffset).setInt32(68, 0x7fffffff, true);
  assertThrows(
    () => loadMdl(huge),
    /^Mod_LoadAliasModel: Invalid # of frames: 2147483647/,
    "numframes 2^31 - 1",
  );

  // exactly MAXALIASFRAMES poses still load
  const hdr = loadMdl(buildMdl([TRI], [{ group: poses.slice(1) }]));
  assertEqual(hdr.numposes, types_mod.MAXALIASFRAMES, "numposes at the limit");
});

Deno.test("alias cull sphere holds every pose, not just the first", () => {
  const far = [[0, 0, 0], [200, 0, 0], [0, 4, 100]];
  const hdr = loadMdl(buildMdl([TRI], [POSE, { group: [POSE, far] }]));
  const c = rMesh(hdr.mesh).cullCenter;
  const r = rMesh(hdr.mesh).cullRadius;

  for (let p = 0; p < hdr.posedata.length; p++) {
    const verts = hdr.posedata[p];
    for (let j = 0; j < verts.length; j += 4) {
      const dx = verts[j] - c[0];
      const dy = verts[j + 1] - c[1];
      const dz = verts[j + 2] - c[2];
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) > r + 1e-6) {
        throw new Error(
          `pose ${p} vertex ${
            verts.subarray(j, j + 3)
          } outside the cull sphere`,
        );
      }
    }
  }

  // the first pose alone fits in a sphere of radius under 4
  if (r < 100) {
    throw new Error(`cull radius ${r} ignores the far pose`);
  }
});

// Limits

Deno.test("alias model and surface limits match Ironwail", () => {
  assertEqual(types_mod.MAXALIASVERTS, 0x7fff, "MAXALIASVERTS");
  assertEqual(types_mod.MAXALIASFRAMES, 1024, "MAXALIASFRAMES");
  assertEqual(types_mod.MAX_SURFACE_EXTENTS, 2000, "surface extents");
});

Deno.test("cl_gun_x/y/z move the view model right, up and forward (Ironwail r_alias.c)", () => {
  const { forward: vpn, right: vright, up: vup } = threeTables.view;
  const saved = [vpn, vright, vup].map((v) => Array.from(v));
  try {
    vpn.set([1, 0, 0]);
    vright.set([0, -1, 0]);
    vup.set([0, 0, 1]);
    cl_gun_x.value = 2;
    cl_gun_y.value = 3;
    cl_gun_z.value = 5;

    const position = { x: 10, y: 20, z: 30 };
    // x and y take the fov scale, forward doesn't
    gl_mesh.rGunOffset(position, [0.5, 0.25, 2], 2);
    assertNear(position.x, 10 + 5 * 2, 1e-6, "forward");
    assertNear(position.y, 20 - 2 * 0.5 * 2, 1e-6, "right");
    assertNear(position.z, 30 + 3 * 0.25 * 2, 1e-6, "up");
  } finally {
    cl_gun_x.value = cl_gun_y.value = cl_gun_z.value = 0;
    vpn.set(saved[0]);
    vright.set(saved[1]);
    vup.set(saved[2]);
  }
});

Deno.test("each mesh of a row carries its label, a weapon's the weapon's", async () => {
  const { rDrawEntitiesOnList, rDrawViewModel } = await import(
    "../../src/render/scene_passes.ts"
  );
  const { instancesFillEntities } = await import(
    "../../src/render/frontend/instances.ts"
  );
  const { drawCache } = await import("../../src/render/draw_cache.ts");
  const { rState } = await import("../../src/render/render_state.ts");
  const { frontState } = await import("../../src/render/frontend/state.ts");
  const texture = rTextureAdd({ dispose() {} });
  const entity = (index, model) =>
    Object.assign(new Entity(), { _entityIndex: index, model });
  const model = (type, fields) => ({
    name: "test",
    type,
    flags: 0,
    mins: [-1, -1, -1],
    maxs: [1, 1, 1],
    ...fields,
  });
  const frameptr = {
    glTextureNum: texture,
    left: -1,
    right: 1,
    up: 1,
    down: -1,
  };
  const alias = model(types_mod.mod_alias, {
    cache: {
      data: Object.assign(new types_mod.AliasHdr(), buildHeader(), {
        frames: [{ firstpose: 0, numposes: 1 }],
      }),
    },
  });
  const monster = entity(5, alias);
  const gun = entity(0, alias);
  const door = entity(
    6,
    model(types_mod.mod_brush, {
      firstmodelsurface: 0,
      nummodelsurfaces: 0,
      surfaces: [],
      radius: 2,
    }),
  );
  const sprite = entity(
    7,
    model(types_mod.mod_sprite, {
      cache: {
        data: {
          type: 0,
          numframes: 1,
          frames: [{ type: types_mod.SPR_SINGLE, frameptr }],
        },
      },
    }),
  );
  const frame = {
    time: 1,
    maxclients: 1,
    dlights: [],
    visedicts: [monster, gun, door, sprite],
    numvisedicts: 4,
  };
  const t = threeTables.instances;
  const oldScene = rState.scene;
  const oldCount = t.count;
  rState.scene = new THREE.Scene();
  try {
    instancesFillEntities(t, frame, null, frontState);
    assertEqual(t.count, 4, "rows");
    t.flags[1] |= INSTANCE_VIEWMODEL;
    rDrawEntitiesOnList();
    rDrawViewModel();
    const label = (e, mesh) => drawCache(e.renderKey)[mesh]._quakeLabel;
    assertEqual(label(monster, "aliasMesh"), 5, "a monster");
    assertEqual(label(gun, "aliasMesh"), glquake.QUAKE_LABEL_GUN, "the weapon");
    assertEqual(label(door, "brushGroup"), 6, "a brush entity");
    assertEqual(label(sprite, "spriteMesh"), 7, "a sprite");
  } finally {
    t.flags.fill(0, 0, 4);
    t.count = oldCount;
    rState.scene = oldScene;
  }
});
