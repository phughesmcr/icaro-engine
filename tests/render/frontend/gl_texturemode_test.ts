// gl_draw.c Draw_TextureMode_f: the gl_texturemode console command.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertThrows } from "../../support/assert.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import { glTexFilter } from "../../../src/render/shared/texture_filter.ts";
import { comArgsState } from "../../../src/console/args_state.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const { drawSetExternals } = await import("../../../src/ui/canvas.ts");

const { drawTextureModeF } = await import("../../../src/ui/draw_init.ts");
const glquake = await import("../../../src/render/definitions.ts");
const gl_texfilter_ns = await import(
  "../../../src/render/shared/texture_filter.ts"
);
const cmd = await import("../../../src/console/cmd.ts");
const THREE = await import("three");
const { TR_BindClient } = await import("../../support/render_bind.ts");
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
await import("../../support/model_bind.ts");
const { threeResources } = await import(
  "../../../src/render/model_upload.ts"
);
TR_BindClient();
// clHostRegister hands gl_texturemode the renderer's textureModeChanged
drawSetExternals({
  textureModeChanged: threeResources.textureModeChanged,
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
  drawTextureModeF();
}

function withRegistry(fn) {
  const oldRegistry = glquake._allGameTextures.slice();
  const oldMin = glTexFilter.glFilterMin;
  const oldMax = glTexFilter.glFilterMax;
  try {
    glquake._allGameTextures.length = 0;
    fn();
  } finally {
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldRegistry,
    );
    glTexFilter.glFilterMin = oldMin;
    glTexFilter.glFilterMax = oldMax;
  }
}

Deno.test("gl_texturemode defaults to GL_LINEAR_MIPMAP_NEAREST like gl_draw.c", () => {
  assertEqual(
    glTexFilter.glFilterMin,
    gl_texfilter_ns.GL_LINEAR_MIPMAP_NEAREST,
    "gl_filter_min",
  );
  assertEqual(
    glTexFilter.glFilterMax,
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
      glquake.glRegisterTexture(mipmapped);
      glquake.glRegisterTexture(flat);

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
      // glFilterMax both ways
      const loaded = makeTexture(false);
      glquake.glSetTextureFilter(loaded, false);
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
    glquake.glRegisterTexture(texture);

    for (const bad of ["GL_BOGUS", "0", "1"]) {
      run(`gl_texturemode ${bad}`);
      assertEqual(
        glTexFilter.glFilterMin,
        gl_texfilter_ns.GL_NEAREST,
        `${bad} keeps min`,
      );
      assertEqual(
        glTexFilter.glFilterMax,
        gl_texfilter_ns.GL_NEAREST,
        `${bad} keeps max`,
      );
      assertEqual(texture.needsUpdate, false, `${bad} re-filters nothing`);
    }

    // no argument only prints the current mode
    run("gl_texturemode");
    assertEqual(
      glTexFilter.glFilterMin,
      gl_texfilter_ns.GL_NEAREST,
      "query keeps the mode",
    );
    assertEqual(texture.needsUpdate, false, "query re-filters nothing");
  });
});

// three's WebGPU shaders read a texture that is nearest both ways without a
// sampler, and are rebuilt when the renderer's context node changes version.
Deno.test("gl_texturemode rebuilds WebGPU's shaders into and out of GL_NEAREST only", async () => {
  const { context } = await import("three/tsl");
  const { vidState } = await import("../../../src/platform/vid_state.ts");
  const oldRenderer = vidState.renderer;
  const modes = [
    ["GL_LINEAR_MIPMAP_LINEAR", 0],
    ["GL_NEAREST_MIPMAP_LINEAR", 0],
    ["GL_NEAREST", 1],
    ["GL_NEAREST", 0],
    ["GL_NEAREST_MIPMAP_NEAREST", 1],
    ["GL_LINEAR", 0],
    ["GL_NEAREST", 1],
    ["GL_LINEAR_MIPMAP_LINEAR", 1],
  ];
  try {
    for (const webgpu of [true, false]) {
      withRegistry(() => {
        const contextNode = context({});
        vidState.renderer = {
          backend: { isWebGPUBackend: webgpu },
          contextNode,
        };
        run("gl_texturemode GL_LINEAR_MIPMAP_LINEAR");
        const skin = makeTexture(true);
        glquake.glSetTextureFilter(skin, true);
        glquake.glRegisterTexture(skin);
        glquake.glRegisterTexture(makeTexture(true)); // one rebuild for both
        glquake.glSetTextureFilter(glquake._allGameTextures[1], true);
        for (const [mode, rebuilds] of modes) {
          const before = contextNode.version;
          run(`gl_texturemode ${mode}`);
          assertEqual(
            contextNode.version - before,
            webgpu ? rebuilds : 0,
            `to ${mode}, WebGPU ${webgpu}`,
          );
        }
      });
    }

    // with no renderer yet (a config's gl_texturemode), it only re-filters
    vidState.renderer = null;
    withRegistry(() => {
      const texture = makeTexture(true);
      glquake.glRegisterTexture(texture);
      run("gl_texturemode GL_NEAREST");
      assertEqual(texture.minFilter, THREE.NearestFilter, "no renderer");
    });
  } finally {
    vidState.renderer = oldRenderer;
  }
});

// gl_draw.c Draw_TextureMode_f walks every mipmapped texture, alias skins
// included (modLoadAllSkins uploads them with mipmap true).
Deno.test("gl_texturemode re-filters a loaded alias model skin", async () => {
  await import("../../../src/fs/game_files.ts");
  await import("../../../src/host/content_check.ts");
  const model_mod = await import("../../../src/sim/model/load.ts");
  const oldRegistry = glquake._allGameTextures.slice();
  const oldMin = glTexFilter.glFilterMin;
  const oldMax = glTexFilter.glFilterMax;
  const wasModified = comArgsState.comModified;

  try {
    glquake._allGameTextures.length = 0;
    await TD_MountBase();
    const player = model_mod.modForName("progs/player.mdl", true);
    const skin = [...player._textures].map((h) => rTexture(h)).find((t) =>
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
    glTexFilter.glFilterMin = oldMin;
    glTexFilter.glFilterMax = oldMax;
    comArgsState.comModified = wasModified;
  }
});

Deno.test("GL_ThreeFilter rejects a value outside gl_draw.c modes[]", () => {
  assertThrows(
    () => glquake.glThreeFilter(0x1234),
    /0x1234/,
    "unknown GL filter throws",
  );
});
