// GL cvars that GLQuake reads at texture upload and in R_SetupGL:
// gl_picmip, gl_max_size, gl_playermip (gl_draw.c GL_Upload32,
// gl_rmisc.c R_TranslatePlayerSkin) and gl_cull (gl_rmain.c R_SetupGL).

import { assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import type { DecodedImage } from "../../src/fs/image.ts";
import type { CvarDesc } from "../../src/platform/cvar_desc.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const {
  gl_picmip,
  gl_cull,
  glScaledTextureSize,
  glResampleTexture8,
  glShrinkImage,
  glRegisterCullMaterial,
  glUpdateCull,
} = await import("../../src/render/definitions.ts");
const { gl_max_size } = await import("../../src/render/shared/cvars.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
TR_BindClient();

function withCvars(
  values: [cvar: CvarDesc, value: number][],
  fn: () => void,
): void {
  const saved = values.map(([cvar]) =>
    [cvar, cvar.value, cvar.string] as const
  );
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

// A width x height image whose texel (x, y) is texel(x, y)
function image(
  width: number,
  height: number,
  texel: (x: number, y: number) => number[],
): DecodedImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(texel(x, y), (y * width + x) * 4);
  }
  return { data, width, height };
}

const reds = (img: DecodedImage) =>
  Array.from(img.data.filter((_, i) => i % 4 === 0));

Deno.test("glShrinkImage averages pairs down to gl_picmip and gl_max_size, in a buffer its own size", () => {
  const grid = () => image(4, 2, (x, y) => [x * 10 + y * 4, 0, 0, 255]);
  const whole = grid();
  assertEqual(glShrinkImage(whole, false, 0, 0), whole, "nothing asked for");
  assertEqual(glShrinkImage(whole, false, 0, 4), whole, "at the cap");

  const half = glShrinkImage(grid(), false, 1, 0);
  assertEqual([half.width, half.height].join(), "2,1", "picmip 1");
  assertEqual(reds(half).join(), "7,27", "each 2x2 block's average");
  assertEqual(half.data.buffer.byteLength, 8, "no full-size buffer behind it");

  const capped = glShrinkImage(grid(), false, 0, 2);
  assertEqual(
    [capped.width, capped.height].join(),
    "2,2",
    "only the long side",
  );
  assertEqual(reds(capped).join(), "5,25,9,29", "pairs across");
});

Deno.test("glShrinkImage keeps an odd-sized image in line, either way", () => {
  // C pairs the texels off (25 and 125, from 200): the image moves half a texel
  const wide = glShrinkImage(
    image(5, 2, (x) => [x * 50, 0, 0, 255]),
    false,
    0,
    2,
  );
  assertEqual(wide.width, 2, "width");
  assertEqual(reds(wide).join(), "40,160,40,160", "centred, and no slant");
  const tall = glShrinkImage(
    image(2, 5, (_, y) => [y * 50, 0, 0, 255]),
    false,
    0,
    2,
  );
  assertEqual(reds(tall).join(), "40,40,160,160", "the same down");
});

Deno.test("glShrinkImage keeps see-through texels' colour out of a cutout's edges", () => {
  // opaque green, then transparent pink from x = 1
  const bars = () =>
    image(8, 2, (x) => x < 1 ? [0, 200, 0, 255] : [255, 0, 255, 0]);
  const cutout = glShrinkImage(bars(), true, 1, 0);
  assertEqual(
    Array.from(cutout.data.subarray(0, 4)).join(),
    "0,200,0,127",
    "half covered, all green",
  );
  assertEqual(
    Array.from(cutout.data.subarray(4, 8)).join(),
    "0,200,0,0",
    "the texel beside it takes its colour",
  );
  const plain = glShrinkImage(bars(), false, 1, 0);
  assertEqual(
    Array.from(plain.data.subarray(0, 4)).join(),
    "127,100,127,127",
    "any other image: a plain average, as C",
  );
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
