// R_DrawAliasModel computes directional alias lighting on the GPU via TSL
// AliasMaterial uniforms (zero per-entity CPU vertex color buffer or
// DynamicDrawUsage uploads), binding pose1 and normal1 attributes directly
// from shared pose templates.

await import("../src/render/gl_rsurf.js");

const gl_mesh = await import("../src/render/gl_mesh.js");
const glquake = await import("../src/render/glquake.js");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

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
  const pose = [0, 1, 2, 3].map((i) => ({
    v: [i, i, i],
    lightnormalindex: i & 1,
  }));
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
