// gl_draw.c Draw_TextureMode_f: the gl_texturemode console command.

import * as THREE from "three";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { fakeRenderer } from "../../support/render_fakes.ts";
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

// `needsUpdate = true` only counts a texture's `version` up, from 0
function makeTexture(mipmap: boolean): THREE.Texture {
  const texture = new THREE.Texture();
  texture.generateMipmaps = mipmap;
  return texture;
}

function run(text: string): void {
  cmd.cmdTokenizeString(text);
  drawTextureModeF();
}

function withRegistry(fn: () => void): void {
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
  ] as const;

  withRegistry(() => {
    for (const [name, min, mag] of table) {
      // three has no filter outside the six modes, so each texture starts with
      // ones that this mode sets nowhere
      const before = {
        minFilter: min === THREE.LinearMipmapLinearFilter ?
          THREE.NearestMipmapNearestFilter :
          THREE.LinearMipmapLinearFilter,
        magFilter: mag === THREE.LinearFilter ?
          THREE.NearestFilter :
          THREE.LinearFilter,
      };
      const mipmapped = Object.assign(makeTexture(true), before);
      const flat = Object.assign(makeTexture(false), before);
      glquake.glRegisterTexture(mipmapped);
      glquake.glRegisterTexture(flat);

      run(`gl_texturemode ${name.toLowerCase()}`); // Q_strcasecmp
      assertEqual(mipmapped.minFilter, min, `${name} min`);
      assertEqual(mipmapped.magFilter, mag, `${name} mag`);
      assertEqual(mipmapped.version, 1, `${name} re-upload`);
      // C only re-filters "existing mipmap texture objects"
      assertEqual(
        flat.version,
        0,
        `${name} leaves unmipmapped textures`,
      );
      assertEqual(
        flat.minFilter,
        before.minFilter,
        `${name} unmipmapped min untouched`,
      );

      // GL_Upload32: new textures take the mode; unmipmapped ones use
      // glFilterMax both ways
      const loaded = Object.assign(makeTexture(false), before);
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
      assertEqual(texture.version, 0, `${bad} re-filters nothing`);
    }

    // no argument only prints the current mode
    run("gl_texturemode");
    assertEqual(
      glTexFilter.glFilterMin,
      gl_texfilter_ns.GL_NEAREST,
      "query keeps the mode",
    );
    assertEqual(texture.version, 0, "query re-filters nothing");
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
  ] as const;
  try {
    for (const webgpu of [true, false]) {
      withRegistry(() => {
        const contextNode = context({});
        vidState.renderer = fakeRenderer({
          backend: { isWebGPUBackend: webgpu },
          contextNode,
        });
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
      t?.name === "progs/player.mdl_0"
    );
    assertExists(skin, "player.mdl skin 0 was not loaded");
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
