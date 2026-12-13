// GL cvars that GLQuake reads at texture upload and in R_SetupGL:
// gl_picmip, gl_max_size, gl_playermip (gl_draw.c GL_Upload32,
// gl_rmisc.c R_TranslatePlayerSkin) and gl_cull (gl_rmain.c R_SetupGL).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import * as THREE from "three";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const {
  gl_picmip,
  gl_max_size,
  gl_playermip,
  gl_cull,
  glScaledTextureSize,
  glResampleTexture8,
  glRegisterCullMaterial,
  glUpdateCull,
} = await import("../../src/render/definitions.ts");
const gl_playerskin = await import("../../src/render/player_skin.ts");
const { mod_alias } = await import("../../src/sim/model/types.ts");
const { cl, clEntities } = await import("../../src/client/session.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
TR_BindClient();

function withCvars(values, fn) {
  const saved = values.map(([cvar]) => [cvar, cvar.value, cvar.string]);
  try {
    for (const [cvar, value] of values) {
      cvar.value = value;
      cvar.string = String(value);
    }

    fn();
  } finally {
    for (const [cvar, value, string] of saved) {
      cvar.value = value;
      cvar.string = string;
    }
  }
}

Deno.test("GL_ScaledTextureSize shifts by gl_picmip, clamps to gl_max_size, floors at 1", () => {
  withCvars([[gl_picmip, 1]], () => {
    const s = glScaledTextureSize(64, 32);
    assertEqual(s.width, 32, "picmip 1 width");
    assertEqual(s.height, 16, "picmip 1 height");
  });

  withCvars([[gl_picmip, 0], [gl_max_size, 16]], () => {
    const s = glScaledTextureSize(64, 8);
    assertEqual(s.width, 16, "max_size width");
    assertEqual(s.height, 8, "max_size leaves smaller side");
  });

  withCvars([[gl_picmip, 0], [gl_max_size, 0]], () => {
    const s = glScaledTextureSize(4096, 2048);
    assertEqual(s.width, 4096, "gl_max_size 0 sets no cap");
    assertEqual(s.height, 2048, "gl_max_size 0 sets no cap");
  });

  withCvars([[gl_picmip, 10]], () => {
    const s = glScaledTextureSize(64, 32);
    assertEqual(s.width, 1, "floored width");
    assertEqual(s.height, 1, "floored height");
  });

  withCvars([[gl_picmip, 32]], () => {
    const s = glScaledTextureSize(64, 32);
    assertEqual(s.width, 1, "picmip 32 does not wrap to 0");
  });
});

Deno.test("GL_ResampleTexture8 point-samples like GL_ResampleTexture", () => {
  // 4x2 source, halved to 2x1: C picks the second texel of each pair
  // (frac starts at fracstep / 2) from row 0.
  const src = new Uint8Array([10, 11, 12, 13, 20, 21, 22, 23]);
  const out = glResampleTexture8(src, 4, 2, 2, 1);
  assertEqual(out.length, 2, "length");
  assertEqual(out[0], 11, "texel 0");
  assertEqual(out[1], 13, "texel 1");
});

Deno.test("gl_cull switches registered materials between FrontSide and DoubleSide", () => {
  const material = glRegisterCullMaterial(new THREE.MeshBasicMaterial());
  assertEqual(material.side, THREE.FrontSide, "default side");

  withCvars([[gl_cull, 0]], () => {
    glUpdateCull();
    assertEqual(material.side, THREE.DoubleSide, "gl_cull 0");

    const late = glRegisterCullMaterial(new THREE.MeshBasicMaterial());
    assertEqual(late.side, THREE.DoubleSide, "registered while gl_cull 0");
    late.dispose();
  });

  glUpdateCull();
  assertEqual(material.side, THREE.FrontSide, "gl_cull restored");

  material.dispose();
  withCvars([[gl_cull, 0]], () => {
    glUpdateCull();
    assertEqual(material.side, THREE.FrontSide, "disposed material left alone");
  });
  glUpdateCull();
});

Deno.test("player skin translation honours gl_max_size and gl_playermip", () => {
  const oldScores = cl.scores;
  const oldModel = clEntities[1].model;
  const oldSkinNum = clEntities[1].skinnum;

  try {
    cl.scores = [{ colors: 0 }];
    clEntities[1].skinnum = 0;
    clEntities[1].model = {
      type: mod_alias,
      cache: {
        data: {
          numskins: 1,
          skinwidth: 296,
          skinheight: 194,
          texels: [new Uint8Array(296 * 194)],
        },
      },
    };

    const sizeOf = () => {
      gl_playerskin.rTranslatePlayerSkin(0);
      const tex = gl_playerskin.rGetPlayerSkin(
        0,
        clEntities[1].model.cache.data,
        0,
      );
      return [tex.image.width, tex.image.height];
    };

    let [w, h] = sizeOf();
    assertEqual(w, 296, "default width");
    assertEqual(h, 194, "default height");

    withCvars([[gl_playermip, 1]], () => {
      [w, h] = sizeOf();
      assertEqual(w, 148, "playermip width");
      assertEqual(h, 97, "playermip height");
    });

    withCvars([[gl_max_size, 128]], () => {
      [w, h] = sizeOf();
      assertEqual(w, 128, "max_size width");
      assertEqual(h, 128, "max_size height");
    });
  } finally {
    cl.scores = oldScores;
    clEntities[1].model = oldModel;
    clEntities[1].skinnum = oldSkinNum;
  }
});
