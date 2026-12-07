// Alias model skins: fullbright texels and holey (alpha-tested) skins.
import { assertEqual } from "./support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const THREE = await import("three");
const types_mod = await import("../src/core/model/mod_types.ts");
const shared_mod = await import("../src/core/model/mod_shared.ts");
const model_mod = await import("../src/core/model/model.ts");
const gl_mesh = await import("../src/render/gl_mesh.ts");
const { entity_t } = await import("../src/core/client/client.ts");
const { COM_AddPack } = await import("../src/core/pak/pak.ts");
const { d_8to24table, vid } = await import("../src/platform/browser/vid.ts");
const { TR_BindClient } = await import("./support/render_bind.js");
TR_BindClient();

// Alias model skins get a fullbright mask (QuakeSpasm gl_fullbrights 1):
// fullbright palette entries keep their colour in the skin and show unlit
// through AliasMaterial's TSL NodeMaterial graph.
// A one-frame, one-triangle MDL with a single 8x8 skin of the given pixels.
function buildMdl(skin, flags = 0) {
  const numverts = 3;
  const size = 84 + 4 + 64 + numverts * 12 + 16 + 4 + 24 + numverts * 4;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true); // scale
  view.setInt32(48, 1, true); // numskins
  view.setInt32(52, 8, true); // skinwidth
  view.setInt32(56, 8, true); // skinheight
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true); // numtris
  view.setInt32(68, 1, true); // numframes
  view.setInt32(76, flags, true);
  view.setFloat32(80, 1, true); // size

  let pos = 84 + 4; // ALIAS_SKIN_SINGLE
  bytes.set(skin, pos);
  pos += 64;
  for (let i = 0; i < numverts; i++, pos += 12) {
    view.setInt32(pos + 4, i * 2, true);
    view.setInt32(pos + 8, i, true);
  }

  view.setInt32(pos, 1, true); // facesfront
  for (let j = 0; j < 3; j++) view.setInt32(pos + 4 + j * 4, j, true);
  pos += 16;
  view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
  pos += 4 + 24;
  bytes[pos + 4] = 4;
  bytes[pos + 9] = 4;
  return bytes;
}

let serial = 0;

function loadMdl(bytes) {
  const name = "progs/__fullbright_" + (serial++) + ".mdl";
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  const oldFullbright = vid.fullbright;
  try {
    vid.fullbright = 224; // VID_SetPalette's value; tests never run it
    const mod = model_mod.Mod_ForName(name, true);
    const hdr = model_mod.Mod_Extradata(mod);
    return { mod, hdr };
  } finally {
    vid.fullbright = oldFullbright;
  }
}

// pixel 0 (the flood fill seed) is a dark colour; pixel 9 is fullbright
const NORMAL = 15;

const FULLBRIGHT = 250;

function skinWithFullbright() {
  const skin = new Uint8Array(64).fill(NORMAL);
  skin[9] = FULLBRIGHT;
  return skin;
}

Deno.test("alias skins keep fullbright pixels and get a fullbright mask", () => {
  const { hdr } = loadMdl(buildMdl(skinWithFullbright()));
  const texture = hdr.gl_texturenum[0][0];
  const fullbright = texture._fullbright;
  if (fullbright == null) throw new Error("no fullbright texture");

  const color = d_8to24table[FULLBRIGHT];
  assertEqual(
    texture.image.data[9 * 4],
    color & 0xff,
    "skin keeps the fullbright colour",
  );
  assertEqual(fullbright.image.data[9 * 4], color & 0xff, "mask colour");
  assertEqual(
    fullbright.image.data[9 * 4 + 3],
    255,
    "mask alpha on the fullbright pixel",
  );
  assertEqual(fullbright.image.data[8 * 4 + 3], 0, "mask alpha elsewhere");

  // without a palette (the server) no mask is made
  const name = "progs/__fullbright_nopalette.mdl";
  const bytes = buildMdl(skinWithFullbright());
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  const serverHdr = model_mod.Mod_Extradata(model_mod.Mod_ForName(name, true));
  assertEqual(
    serverHdr.gl_texturenum[0][0]._fullbright == null,
    true,
    "no mask without a palette",
  );

  // a skin with no fullbright pixels gets no mask
  const { hdr: plain } = loadMdl(buildMdl(new Uint8Array(64).fill(NORMAL)));
  assertEqual(
    plain.gl_texturenum[0][0]._fullbright == null,
    true,
    "no mask without fullbrights",
  );
});

Deno.test("alias TSL materials wire fullbright mask, GPU lighting, and preserve state on clone", () => {
  const { mod, hdr } = loadMdl(buildMdl(skinWithFullbright()));
  const e = new entity_t();
  e.model = mod;
  const material = gl_mesh.R_GetAliasMaterial(hdr, e, true, null);
  assertEqual(material instanceof gl_mesh.AliasMaterial, true, "AliasMaterial");
  assertEqual(material.isMeshBasicNodeMaterial, true, "MeshBasicNodeMaterial");
  assertEqual(material.colorNode !== null, true, "TSL colorNode");
  assertEqual(material.positionNode !== null, true, "TSL positionNode");
  assertEqual(
    material.fullbrightMap,
    hdr.gl_texturenum[0][0]._fullbright,
    "fullbright map",
  );
  assertEqual(
    material.userData.aliasUniforms.uHasFullbright.value,
    1,
    "uHasFullbright enabled",
  );

  // Clone preserves fullbright mask and shares TSL uniform nodes
  const cloned = material.clone();
  assertEqual(cloned instanceof gl_mesh.AliasMaterial, true, "cloned type");
  assertEqual(cloned.fullbrightMap, material.fullbrightMap, "cloned mask");
  assertEqual(
    cloned.userData.aliasUniforms,
    material.userData.aliasUniforms,
    "cloned shares uniform nodes",
  );

  // no mask: uHasFullbright is 0
  const { mod: plainMod, hdr: plainHdr } = loadMdl(
    buildMdl(new Uint8Array(64).fill(NORMAL)),
  );
  const p = new entity_t();
  p.model = plainMod;
  const plainMaterial = gl_mesh.R_GetAliasMaterial(plainHdr, p, true, null);
  assertEqual(plainMaterial.fullbrightMap, null, "no fullbright map");
  assertEqual(
    plainMaterial.userData.aliasUniforms.uHasFullbright.value,
    0,
    "uHasFullbright disabled",
  );
});

Deno.test("a new fullbright map updates the TSL uniform without recompile", () => {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const material = new gl_mesh.AliasMaterial({ map: tex });
  const a = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const b = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const v0 = material.version;
  material.fullbrightMap = a;
  assertEqual(
    material.userData.aliasUniforms.uHasFullbright.value,
    1,
    "enabled",
  );
  material.fullbrightMap = b;
  assertEqual(material.fullbrightMap, b, "updated to b");
  material.fullbrightMap = null;
  assertEqual(
    material.userData.aliasUniforms.uHasFullbright.value,
    0,
    "disabled",
  );
  assertEqual(material.version, v0, "no shader recompile needed");
});

Deno.test("world textures still black out their fullbright pixels by default", () => {
  const pixels = new Uint8Array(64).fill(NORMAL);
  pixels[9] = FULLBRIGHT;
  const oldFullbright = vid.fullbright;
  try {
    vid.fullbright = 224;
    const world = shared_mod.GL_LoadTexture(
      "__fb_world",
      8,
      8,
      pixels,
      false,
      false,
      true,
    );
    const skin = shared_mod.GL_LoadTexture(
      "__fb_skin",
      8,
      8,
      pixels,
      false,
      false,
      true,
      true,
    );
    assertEqual(
      world.image.data[9 * 4],
      0,
      "world base is black on the fullbright pixel",
    );
    assertEqual(world._fullbright.image.data[9 * 4 + 3], 255, "world mask");
    assertEqual(
      skin.image.data[9 * 4],
      d_8to24table[FULLBRIGHT] & 0xff,
      "keepBase keeps the colour",
    );
  } finally {
    vid.fullbright = oldFullbright;
  }
});

Deno.test("player skins and per-entity lerp materials carry the model skin mask", () => {
  const { mod, hdr } = loadMdl(buildMdl(skinWithFullbright()));
  const mask = hdr.gl_texturenum[0][0]._fullbright;

  // a translated player skin takes the model skin's mask
  const e = new entity_t();
  e.model = mod;
  const translated = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  const player = gl_mesh.R_GetAliasMaterial(hdr, e, true, translated);
  assertEqual(player.map, translated, "player map");
  assertEqual(player.fullbrightMap, mask, "player mask");

  const copied = player.clone();
  assertEqual(copied.fullbrightMap, mask, "copied mask");
  assertEqual(copied.lerpBlend, 1, "copied default blend");

  // r_lerpmodels: the per-entity material follows its base without recompiling
  const base = gl_mesh.R_GetAliasMaterial(hdr, e, true, null);
  const plainBase = new gl_mesh.AliasMaterial({
    map: translated,
    hasLighting: true,
  });
  const l = new entity_t();
  const lerp = gl_mesh.R_GetAliasLerpMaterial(l, base, 0.25);
  assertEqual(lerp.fullbrightMap, mask, "lerp mask");
  assertEqual(lerp.lerpBlend, 0.25, "lerp blend");
  assertEqual(lerp.clone().lerpBlend, 0.25, "cloned lerp blend");

  gl_mesh.R_GetAliasLerpMaterial(l, plainBase, 0.5);
  assertEqual(lerp.fullbrightMap, null, "mask dropped");
  assertEqual(
    lerp.userData.aliasUniforms.uHasFullbright.value,
    0,
    "plain lerp fullbright off",
  );
  assertEqual(lerp.lerpBlend, 0.5, "new blend");
});

// MF_HOLEY (MarkV/QSS, QuakeSpasm, Ironwail): a model flag that makes
// palette index 255 transparent in an mdl's skins, alpha-tested at 0.666.
// A one-frame, one-triangle MDL with a single 8x8 skin of the given pixels.
function buildMdlAliasHoley(skin, flags) {
  const numverts = 3;
  const size = 84 + 4 + 64 + numverts * 12 + 16 + 4 + 24 + numverts * 4;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, types_mod.IDPOLYHEADER, true);
  view.setInt32(4, types_mod.ALIAS_VERSION, true);
  for (let i = 0; i < 3; i++) view.setFloat32(8 + i * 4, 1, true); // scale
  view.setInt32(48, 1, true); // numskins
  view.setInt32(52, 8, true); // skinwidth
  view.setInt32(56, 8, true); // skinheight
  view.setInt32(60, numverts, true);
  view.setInt32(64, 1, true); // numtris
  view.setInt32(68, 1, true); // numframes
  view.setInt32(76, flags, true);
  view.setFloat32(80, 1, true); // size

  let pos = 84 + 4; // ALIAS_SKIN_SINGLE
  bytes.set(skin, pos);
  pos += 64;
  for (let i = 0; i < numverts; i++, pos += 12) {
    view.setInt32(pos + 4, i * 2, true);
    view.setInt32(pos + 8, i, true);
  }

  view.setInt32(pos, 1, true); // facesfront
  for (let j = 0; j < 3; j++) view.setInt32(pos + 4 + j * 4, j, true);
  pos += 16;
  view.setInt32(pos, types_mod.ALIAS_SINGLE, true);
  pos += 4 + 24;
  bytes[pos + 4] = 4;
  bytes[pos + 9] = 4;
  return bytes;
}

function load(flags) {
  const skin = new Uint8Array(64).fill(15);
  skin[9] = 255;
  const bytes = buildMdlAliasHoley(skin, flags);
  const name = "progs/__holey_" + (serial++) + ".mdl";
  COM_AddPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  });
  const mod = model_mod.Mod_ForName(name, true);
  const hdr = model_mod.Mod_Extradata(mod);
  const e = new entity_t();
  e.model = mod;
  return { mod, hdr, e };
}

Deno.test("MF_HOLEY skins make index 255 transparent and alpha-test it", () => {
  assertEqual(types_mod.MF_HOLEY, 1 << 14, "MF_HOLEY");

  const holey = load(types_mod.MF_HOLEY);
  assertEqual(
    (holey.mod.flags & types_mod.MF_HOLEY) !== 0,
    true,
    "flag kept after Mod_SetExtraFlags",
  );
  const texture = holey.hdr.gl_texturenum[0][0];
  assertEqual(texture.image.data[9 * 4 + 3], 0, "index 255 is transparent");
  assertEqual(texture.image.data[8 * 4 + 3], 255, "other pixels are opaque");
  assertEqual(
    gl_mesh.R_GetAliasMaterial(holey.hdr, holey.e, true, null).alphaTest,
    0.666,
    "alpha test",
  );

  // id's models: index 255 stays opaque, no alpha test
  const plain = load(0);
  assertEqual(
    plain.hdr.gl_texturenum[0][0].image.data[9 * 4 + 3],
    255,
    "opaque without the flag",
  );
  assertEqual(
    gl_mesh.R_GetAliasMaterial(plain.hdr, plain.e, true, null).alphaTest,
    0,
    "no alpha test",
  );
});

Deno.test("r_lerpmodels materials follow their base alpha test", () => {
  const holey = load(types_mod.MF_HOLEY);
  const plain = load(0);
  const holeyBase = gl_mesh.R_GetAliasMaterial(holey.hdr, holey.e, true, null);
  const plainBase = gl_mesh.R_GetAliasMaterial(plain.hdr, plain.e, true, null);

  // the Deno three shim has no Color.copy: stub it
  const colorProto = Object.getPrototypeOf(holeyBase.color);
  const hadCopy = Object.hasOwn(colorProto, "copy");
  const oldCopy = colorProto.copy;
  colorProto.copy = function () {
    return this;
  };
  try {
    const e = new entity_t();
    assertEqual(
      gl_mesh.R_GetAliasLerpMaterial(e, holeyBase, 0.5).alphaTest,
      0.666,
      "holey lerp",
    );
    assertEqual(
      gl_mesh.R_GetAliasLerpMaterial(e, plainBase, 0.5).alphaTest,
      0,
      "plain lerp",
    );
  } finally {
    if (hadCopy) colorProto.copy = oldCopy;
    else delete colorProto.copy;
  }
});
