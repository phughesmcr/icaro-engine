// TEX-2: GL_Upload8 copies d_8to24table[ p ] for every texel, so an
// alpha texture's index 255 keeps the palette RGB and has alpha 0, while a
// solid texture keeps index 255 opaque.

await import("../src/render/gl_rsurf.js");

const { VID_SetPalette } = await import("../src/platform/browser/vid.js");
const { GL_LoadTexture } = await import("../src/render/gl_model_upload.js");
const { TR_BindClient } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("TEX-2: GL_LoadTexture keeps index 255 colour with alpha 0 for alpha textures only", () => {
  const palette = new Uint8Array(768);
  palette.fill(40);
  palette[765] = 159;
  palette[766] = 91;
  palette[767] = 83;
  VID_SetPalette(palette);

  const data = new Uint8Array([255, 3]);
  const alphaTex = GL_LoadTexture("tex2_alpha", 2, 1, data, false, true);
  const solidTex = GL_LoadTexture("tex2_solid", 2, 1, data, false, false);

  const alphaData = alphaTex.image.data;
  const solidData = solidTex.image.data;
  assertEqual(alphaData[0], 159, "alpha texture 255 red");
  assertEqual(alphaData[2], 83, "alpha texture 255 blue");
  assertEqual(alphaData[3], 0, "alpha texture 255 alpha");
  assertEqual(alphaData[7], 255, "alpha texture other texel alpha");
  assertEqual(solidData[0], 159, "solid texture 255 red");
  assertEqual(solidData[3], 255, "solid texture 255 is opaque");
});
