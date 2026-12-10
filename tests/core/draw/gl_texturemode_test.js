// gl_draw.c Draw_TextureMode_f: the gl_texturemode console command.

import { assertEqual, assertThrows } from "../../support/assert.js";
import { TD_MountBase } from "../../support/test_data.js";
import { gl_texfilter } from "../../../src/core/draw/gl_texfilter.ts";
import { comArgsState } from "../../../src/core/common/com_args_state.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../../src/render/gl_rsurf.ts");

const gl_draw = await import("../../../src/core/draw/gl_draw.ts");
const glquake = await import("../../../src/render/glquake.ts");
const gl_texfilter_ns = await import("../../../src/core/draw/gl_texfilter.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const THREE = await import("three");
const { TR_BindClient } = await import("../../support/render_bind.js");
TR_BindClient();
// clHostRegister hands gl_texturemode the renderer's textureModeChanged
gl_draw.Draw_SetExternals({
  textureModeChanged: glquake.GL_UpdateTextureFiltering,
});

function makeTexture(mipmap) {
  return {
    generateMipmaps: mipmap,
    needsUpdate: false,
    minFilter: null,
    magFilter: null,
  };
}

function run(text) {
  cmd.cmdTokenizeString(text);
  gl_draw.Draw_TextureMode_f();
}

function withRegistry(fn) {
  const oldRegistry = glquake._allGameTextures.slice();
  const oldMin = gl_texfilter.gl_filter_min;
  const oldMax = gl_texfilter.gl_filter_max;
  try {
    glquake._allGameTextures.length = 0;
    fn();
  } finally {
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldRegistry,
    );
    gl_texfilter.gl_filter_min = oldMin;
    gl_texfilter.gl_filter_max = oldMax;
  }
}

Deno.test("gl_texturemode defaults to GL_LINEAR_MIPMAP_NEAREST like gl_draw.c", () => {
  assertEqual(
    gl_texfilter.gl_filter_min,
    gl_texfilter_ns.GL_LINEAR_MIPMAP_NEAREST,
    "gl_filter_min",
  );
  assertEqual(
    gl_texfilter.gl_filter_max,
    gl_texfilter_ns.GL_LINEAR,
    "gl_filter_max",
  );
});

Deno.test("each gl_texturemode name maps to its Three.js filters", () => {
  const table = [
    ["GL_NEAREST", THREE.NearestFilter, THREE.NearestFilter],
    ["GL_LINEAR", THREE.LinearFilter, THREE.LinearFilter],
    [
      "GL_NEAREST_MIPMAP_NEAREST",
      THREE.NearestMipmapNearestFilter,
      THREE.NearestFilter,
    ],
    [
      "GL_LINEAR_MIPMAP_NEAREST",
      THREE.LinearMipmapNearestFilter,
      THREE.LinearFilter,
    ],
    [
      "GL_NEAREST_MIPMAP_LINEAR",
      THREE.NearestMipmapLinearFilter,
      THREE.NearestFilter,
    ],
    [
      "GL_LINEAR_MIPMAP_LINEAR",
      THREE.LinearMipmapLinearFilter,
      THREE.LinearFilter,
    ],
  ];

  withRegistry(() => {
    for (const [name, min, mag] of table) {
      const mipmapped = makeTexture(true);
      const flat = makeTexture(false);
      glquake.GL_RegisterTexture(mipmapped);
      glquake.GL_RegisterTexture(flat);

      run(`gl_texturemode ${name.toLowerCase()}`); // Q_strcasecmp
      assertEqual(mipmapped.minFilter, min, `${name} min`);
      assertEqual(mipmapped.magFilter, mag, `${name} mag`);
      assertEqual(mipmapped.needsUpdate, true, `${name} re-upload`);
      // C only re-filters "existing mipmap texture objects"
      assertEqual(
        flat.needsUpdate,
        false,
        `${name} leaves unmipmapped textures`,
      );
      assertEqual(flat.minFilter, null, `${name} unmipmapped min untouched`);

      // GL_Upload32: new textures take the mode; unmipmapped ones use
      // gl_filter_max both ways
      const loaded = makeTexture(false);
      glquake.GL_SetTextureFilter(loaded, false);
      assertEqual(loaded.minFilter, mag, `${name} unmipmapped load min`);
      assertEqual(loaded.magFilter, mag, `${name} unmipmapped load mag`);

      glquake._allGameTextures.length = 0;
    }
  });
});

Deno.test("gl_texturemode ignores a bad filter name and the old 0/1 values", () => {
  withRegistry(() => {
    run("gl_texturemode GL_NEAREST");
    const texture = makeTexture(true);
    glquake.GL_RegisterTexture(texture);

    for (const bad of ["GL_BOGUS", "0", "1"]) {
      run(`gl_texturemode ${bad}`);
      assertEqual(
        gl_texfilter.gl_filter_min,
        gl_texfilter_ns.GL_NEAREST,
        `${bad} keeps min`,
      );
      assertEqual(
        gl_texfilter.gl_filter_max,
        gl_texfilter_ns.GL_NEAREST,
        `${bad} keeps max`,
      );
      assertEqual(texture.needsUpdate, false, `${bad} re-filters nothing`);
    }

    // no argument only prints the current mode
    run("gl_texturemode");
    assertEqual(
      gl_texfilter.gl_filter_min,
      gl_texfilter_ns.GL_NEAREST,
      "query keeps the mode",
    );
    assertEqual(texture.needsUpdate, false, "query re-filters nothing");
  });
});

// gl_draw.c Draw_TextureMode_f walks every mipmapped texture, alias skins
// included (Mod_LoadAllSkins uploads them with mipmap true).
Deno.test("gl_texturemode re-filters a loaded alias model skin", async () => {
  await import("../../../src/core/pak/pak.ts");
  await import("../../../src/core/common/common.ts");
  const model_mod = await import("../../../src/core/model/model.ts");
  const oldRegistry = glquake._allGameTextures.slice();
  const oldMin = gl_texfilter.gl_filter_min;
  const oldMax = gl_texfilter.gl_filter_max;
  const wasModified = comArgsState.comModified;

  try {
    glquake._allGameTextures.length = 0;
    await TD_MountBase();
    const player = model_mod.Mod_ForName("progs/player.mdl", true);
    const skin = [...player._threeTextures].find((t) =>
      t.name === "progs/player.mdl_0"
    );
    if (skin === undefined) throw new Error("player.mdl skin 0 was not loaded");
    assertEqual(skin.generateMipmaps, true, "alias skin is mipmapped");
    assertEqual(
      skin.minFilter,
      THREE.LinearMipmapNearestFilter,
      "skin loads with the current mode",
    );
    assertEqual(
      glquake._allGameTextures.includes(skin),
      true,
      "skin registered for re-filtering",
    );

    const skinVersion = skin.version;
    run("gl_texturemode GL_NEAREST_MIPMAP_LINEAR");
    assertEqual(
      skin.minFilter,
      THREE.NearestMipmapLinearFilter,
      "skin min filter",
    );
    assertEqual(skin.magFilter, THREE.NearestFilter, "skin mag filter");
    assertEqual(skin.version > skinVersion, true, "skin re-uploaded");
  } finally {
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldRegistry,
    );
    gl_texfilter.gl_filter_min = oldMin;
    gl_texfilter.gl_filter_max = oldMax;
    comArgsState.comModified = wasModified;
  }
});

Deno.test("GL_ThreeFilter rejects a value outside gl_draw.c modes[]", () => {
  assertThrows(
    () => glquake.GL_ThreeFilter(0x1234),
    /0x1234/,
    "unknown GL filter throws",
  );
});
