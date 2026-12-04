// gl_mesh.ts: alias model colour, light, index and material helpers, and
// the gun's FOV scale.
import { assertEqual } from "./assert.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const gl_mesh = await import("../src/render/gl_mesh.ts");
const glquake = await import("../src/render/glquake.ts");
const { GL_AliasLight, cl_gun_fovscale, R_GunFovScale } = await import(
  "../src/render/gl_mesh.ts"
);
const { cl, entity_t } = await import("../src/core/client/client.ts");
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();
const { r_refdef } = await import("../src/core/render.ts");
const { SCR_Init } = await import("../src/core/client/gl_screen.ts");
const { r_waterwarp } = await import("../src/render/glquake.ts");
const { Cvar_FindVar } = await import("../src/core/cvar.ts");

// R_DrawAliasModel computes directional alias lighting on the GPU via TSL
// AliasMaterial uniforms (zero per-entity CPU vertex color buffer or
// DynamicDrawUsage uploads), binding pose1 and normal1 attributes directly
// from shared pose templates.
function assertClose(actual, expected, message, eps = 1e-6) {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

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
  return {
    commands,
    posedata: [pose],
    numframes: 1,
    numposes: 1,
    numskins: 0,
    scale: [1, 1, 1],
    scale_origin: [0, 0, 0],
  };
}

function buildEntity() {
  return {
    frame: 0,
    lerpflags: 0,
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
  const oldOverbright = glquake.gl_overbright_models.value;
  glquake.gl_overbright_models.value = 0;
  try {
    const paliashdr = buildHeader();
    const entity = buildEntity();
    const dots = new Float32Array([0.5, 1.0]);
    const shade = new Float64Array(3);

    shade.fill(0.5);
    const mesh = gl_mesh.R_DrawAliasModel(entity, paliashdr, dots, shade);
    const geo = entity._aliasGeo;
    const mat = mesh.material;

    // No per-entity CPU vertex color attribute is allocated or uploaded
    assertEqual(geo.attributes.color, undefined, "no CPU color attribute");
    assertEqual(entity._aliasColorArray, undefined, "no CPU color array");
    assertEqual(geo.attributes.pose1 !== undefined, true, "pose1 bound");
    assertEqual(geo.attributes.normal !== undefined, true, "normal bound");
    assertEqual(geo.attributes.normal1 !== undefined, true, "normal1 bound");

    assertEqual(
      mat instanceof gl_mesh.AliasMaterial,
      true,
      "TSL AliasMaterial",
    );
    assertEqual(mat.hasLighting, true, "lighting enabled");
    assertClose(mat.shadeColor.x, 0.5, "mono shade r");
    assertClose(mat.shadeColor.y, 0.5, "mono shade g");
    assertClose(mat.shadeColor.z, 0.5, "mono shade b");
    assertEqual(mat.overbrightModels, 1, "overbright off");

    // .lit tinted shade updates RGB uniforms in O(1)
    shade.set([0.8, 0.4, 0.2]);
    const sv = new Float32Array([0, 1, 0]);
    gl_mesh.R_DrawAliasModel(entity, paliashdr, dots, shade, sv);
    assertClose(mat.shadeColor.x, 0.8, "tint r");
    assertClose(mat.shadeColor.y, 0.4, "tint g");
    assertClose(mat.shadeColor.z, 0.2, "tint b");
    assertClose(mat.shadeVector.x, 0, "shadeVector x");
    assertClose(mat.shadeVector.y, 1, "shadeVector y");
    assertClose(mat.shadeVector.z, 0, "shadeVector z");

    // gl_overbright_models toggles uOverbrightModels between 1 and 2
    glquake.gl_overbright_models.value = 1;
    gl_mesh.R_DrawAliasModel(entity, paliashdr, dots, shade, sv);
    assertEqual(mat.overbrightModels, 2, "overbright on");

    // Unlit draw disables GPU lighting via uLitEnabled
    gl_mesh.R_DrawAliasModel(entity, paliashdr, null, undefined);
    assertEqual(mat.hasLighting, false, "unlit disables lighting");
  } finally {
    glquake.gl_overbright_models.value = oldOverbright;
  }
});

Deno.test("GL_AliasLight doubles the clamped level for gl_overbright_models", () => {
  // Ironwail's alias vertex shader: clamp to 1, then double (display space)
  assertEqual(gl_mesh.GL_AliasLight(0.2, true), 0.4, "doubles");
  assertEqual(gl_mesh.GL_AliasLight(1.8, true), 2, "clamp then double");
  assertEqual(gl_mesh.GL_AliasLight(-1, true), 0, "negative is dark");
  assertEqual(gl_mesh.GL_AliasLight(1.8), 1, "without overbright clamps");
});

// GL_DrawAliasFrame: every pose of an alias model shares one index attribute,
// so a pose change doesn't make a new attribute and GL buffer.
// Two poses of one 4-vertex strip (two triangles).
function buildHeaderGlAliasIndex() {
  const pose = () => Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i, i, i, 0]));
  const commands = [4];
  for (let i = 0; i < 4; i++) commands.push(floatBits(i / 4), floatBits(0));
  commands.push(0);
  return {
    commands,
    posedata: [pose(), pose()],
    scale: [1, 1, 1],
    scale_origin: [0, 0, 0],
  };
}

Deno.test("GL_DrawAliasFrame shares one index attribute across poses", () => {
  const paliashdr = buildHeaderGlAliasIndex();
  const t0 = gl_mesh.GL_DrawAliasFrame(paliashdr, 0);
  const t1 = gl_mesh.GL_DrawAliasFrame(paliashdr, 1);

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

  // Strip winding as built by GL_DrawAliasFrame
  const expected = [0, 2, 1, 2, 3, 1];
  assertEqual(t0.indexAttr.count, expected.length, "index count");
  for (let i = 0; i < expected.length; i++) {
    assertEqual(t0.indexAttr.array[i], expected[i], `index ${i}`);
  }
});

// R_DrawAliasModel lights vertices with glColor3f, which GL clamps to [0, 1]
// and multiplies into the skin on the gamma-encoded values (GL_MODULATE).
// GL_AliasLight gives that display-space level; AliasMaterial's shader does
// the multiply on encoded values.
function assertCloseGlAliasLight(actual, expected, message, epsilon = 1e-9) {
  if (Math.abs(actual - expected) > epsilon) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("GL_AliasLight clamps like glColor3f and stays in display space", () => {
  assertCloseGlAliasLight(GL_AliasLight(0), 0, "black");
  assertCloseGlAliasLight(GL_AliasLight(-0.5), 0, "negative clamps");
  assertCloseGlAliasLight(GL_AliasLight(NaN), 0, "NaN clamps");
  assertCloseGlAliasLight(GL_AliasLight(1), 1, "full");
  assertCloseGlAliasLight(GL_AliasLight(1.8), 1, "overbright clamps");
  // no sRGB decode: the level is what glColor3f was given
  assertCloseGlAliasLight(GL_AliasLight(128 / 255), 128 / 255, "mid");
  assertCloseGlAliasLight(GL_AliasLight(5 / 255), 5 / 255, "dim");
});

// R_GetAliasMaterial caches by skin texture: a single-frame skin, whose four
// gl_texturenum slots hold one texture (Mod_LoadAllSkins), keeps one material
// as cl.time advances; an animated skin still cycles.
function materialsOverTime(skinGroup, hasLighting) {
  const paliashdr = { gl_texturenum: [skinGroup] };
  const entity = new entity_t();
  entity.model = { flags: 0 };
  const result = [];
  for (let i = 0; i < 4; i++) {
    cl.time = 1 + i * 0.1 + 0.01;
    result.push(
      gl_mesh.R_GetAliasMaterial(paliashdr, entity, hasLighting, null),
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
    const paliashdr = { gl_texturenum: [texs] };
    const entity = new entity_t();
    entity.model = { flags: 0 };

    const seen = new Set();
    for (let i = 0; i < 4; i++) {
      cl.time = 1 + i * 0.1 + 0.01;
      const m = gl_mesh.R_GetAliasMaterial(paliashdr, entity, true, null);
      assertEqual(m.map, texs[Math.floor(cl.time * 10) & 3], `frame ${i} skin`);
      seen.add(m);
    }

    assertEqual(seen.size, 4, "one material per skin frame");

    const unlit = gl_mesh.R_GetAliasMaterial(paliashdr, entity, false, null);
    assertEqual(seen.has(unlit), false, "unlit material is separate");
  } finally {
    cl.time = oldTime;
  }
});

// cl_gun_fovscale (Ironwail r_alias.c R_DrawAliasModel_Real): above a 90
// degree fov the view model's y and z are scaled by
// 1 + ( tan( fov / 2 ) - 1 ) * cl_gun_fovscale.
function assertCloseGunFovscale(actual, expected, message, epsilon = 1e-6) {
  if (Math.abs(actual - expected) > epsilon) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

// gl_screen.ts SCR_CalcRefdef: fov_y = CalcFov( fov, 4, 3 ).
function fovYFor(fov) {
  return Math.atan(3 / (4 / Math.tan(fov / 360 * Math.PI))) * 360 / Math.PI;
}

Deno.test("R_GunFovScale follows Ironwail for fov above 90 only", () => {
  const oldString = cl_gun_fovscale.string;
  const oldValue = cl_gun_fovscale.value;
  const oldFovY = r_refdef.fov_y;

  try {
    if (cl_gun_fovscale.string !== "0") {
      throw new Error(
        `default: expected '0' (GLQuake), got '${cl_gun_fovscale.string}'`,
      );
    }

    r_refdef.fov_y = fovYFor(120);
    cl_gun_fovscale.value = 0;
    assertCloseGunFovscale(
      R_GunFovScale(),
      1,
      "cvar 0 leaves the gun unscaled",
    );

    cl_gun_fovscale.value = 1;
    assertCloseGunFovscale(
      R_GunFovScale(),
      Math.tan(Math.PI / 3),
      "fov 120, full correction",
    );

    cl_gun_fovscale.value = 0.5;
    assertCloseGunFovscale(
      R_GunFovScale(),
      1 + (Math.tan(Math.PI / 3) - 1) * 0.5,
      "fov 120, half correction",
    );

    cl_gun_fovscale.value = 1;
    r_refdef.fov_y = fovYFor(90);
    assertCloseGunFovscale(R_GunFovScale(), 1, "fov 90");

    r_refdef.fov_y = fovYFor(75);
    assertCloseGunFovscale(R_GunFovScale(), 1, "fov below 90");
  } finally {
    cl_gun_fovscale.string = oldString;
    cl_gun_fovscale.value = oldValue;
    r_refdef.fov_y = oldFovY;
  }
});

// Ironwail registers cl_gun_fovscale in SCR_Init. r_waterwarp is there too,
// not in the renderer, so a host with no renderer accepts cfgs that set it.
Deno.test("SCR_Init registers cl_gun_fovscale and r_waterwarp", () => {
  SCR_Init();
  if (Cvar_FindVar("cl_gun_fovscale") !== cl_gun_fovscale) {
    throw new Error("cl_gun_fovscale is not registered");
  }
  if (Cvar_FindVar("r_waterwarp") !== r_waterwarp) {
    throw new Error("r_waterwarp is not registered");
  }
});
