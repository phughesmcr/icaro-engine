// Alias model skins: fullbright texels and holey (alpha-tested) skins.

import {
  assertEqual,
  assertExists,
  assertThrows,
} from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import { aliasOf, texelsOf } from "../../support/model_parts.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import type { QuakeTexture } from "../../../src/render/definitions.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const THREE = await import("three");
const types_mod = {
  ...await import("../../../src/sim/model/types.ts"),
  ...await import("../../../src/sim/model/types_alias.ts"),
  ...await import("../../../src/sim/model/types_sprite.ts"),
};
const shared_mod = await import("../../../src/sim/model/known.ts");
const alias_mod = await import("../../../src/sim/model/alias.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const gl_mesh = await import("../../../src/render/mesh.ts");
const { DrawCache } = await import("../../../src/render/draw_cache.ts");
// no player skin: the record isn't read
const _noCache = new DrawCache();
const gl_materials = await import("../../../src/render/materials/alias.ts");
const { Entity } = await import("../../../src/sim/entity_types.ts");
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { d8to24table, vid } = await import(
  "../../../src/platform/vid_state.ts"
);
const { TR_BindClient } = await import("../../support/render_bind.ts");
const { aliasMaterial } = await import("../../support/alias_row.ts");
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

// Alias model skins get a fullbright mask (QuakeSpasm gl_fullbrights 1):
// fullbright palette entries keep their colour in the skin and show unlit
// through AliasMaterial's TSL NodeMaterial graph.
// A one-frame, one-triangle MDL with a single 8x8 skin of the given pixels.
function buildMdl(skin: Uint8Array, flags = 0): Uint8Array<ArrayBuffer> {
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

function loadMdl(
  bytes: Uint8Array<ArrayBuffer>,
): { mod: Model; hdr: AliasHdr } {
  const name = "progs/__fullbright_" + (serial++) + ".mdl";
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const oldFullbright = vid.fullbright;
  try {
    vid.fullbright = 224; // vidSetPalette's value; tests never run it
    const mod = model_mod.modForName(name, true);
    const hdr = aliasOf(model_mod.modExtradata(mod));
    return { mod, hdr };
  } finally {
    vid.fullbright = oldFullbright;
  }
}

/** The texture of a glLoadTexture handle, which is a real one */
function textureOf(handle: number): QuakeTexture {
  const texture = rTexture(handle);
  assertExists(texture);
  return texture;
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
  const texture = textureOf(hdr.glTextureNum[0][0]);
  const fullbright = texture._fullbright;
  if (fullbright == null) throw new Error("no fullbright texture");

  const color = d8to24table[FULLBRIGHT];
  assertEqual(
    texelsOf(texture)[9 * 4],
    color & 0xff,
    "skin keeps the fullbright colour",
  );
  assertEqual(texelsOf(fullbright)[9 * 4], color & 0xff, "mask colour");
  assertEqual(
    texelsOf(fullbright)[9 * 4 + 3],
    255,
    "mask alpha on the fullbright pixel",
  );
  assertEqual(texelsOf(fullbright)[8 * 4 + 3], 0, "mask alpha elsewhere");

  // without a palette (the server) no mask is made
  const name = "progs/__fullbright_nopalette.mdl";
  const bytes = buildMdl(skinWithFullbright());
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const serverHdr = aliasOf(
    model_mod.modExtradata(model_mod.modForName(name, true)),
  );
  assertEqual(
    textureOf(serverHdr.glTextureNum[0][0])._fullbright == null,
    true,
    "no mask without a palette",
  );

  // a skin with no fullbright pixels gets no mask
  const { hdr: plain } = loadMdl(buildMdl(new Uint8Array(64).fill(NORMAL)));
  assertEqual(
    textureOf(plain.glTextureNum[0][0])._fullbright == null,
    true,
    "no mask without fullbrights",
  );
});

Deno.test("alias TSL materials wire fullbright mask, GPU lighting, and preserve state on clone", () => {
  const { mod, hdr } = loadMdl(buildMdl(skinWithFullbright()));
  const e = new Entity();
  e.model = mod;
  const material = aliasMaterial(hdr, 0, true, null, _noCache);
  assertEqual(
    material instanceof gl_materials.AliasMaterial,
    true,
    "AliasMaterial",
  );
  assertEqual(material.isMeshBasicNodeMaterial, true, "MeshBasicNodeMaterial");
  assertEqual(material.colorNode !== null, true, "TSL colorNode");
  assertEqual(material.positionNode !== null, true, "TSL positionNode");
  assertEqual(
    material.fullbrightMap,
    textureOf(hdr.glTextureNum[0][0])._fullbright,
    "fullbright map",
  );
  assertEqual(
    gl_materials.glBindAliasMaterial(material).hasFullbright,
    1,
    "uHasFullbright enabled",
  );

  // Clone preserves fullbright mask and shares TSL uniform nodes
  const cloned = material.clone();
  assertEqual(
    cloned instanceof gl_materials.AliasMaterial,
    true,
    "cloned type",
  );
  assertEqual(cloned.fullbrightMap, material.fullbrightMap, "cloned mask");
  assertEqual(
    cloned.shadeColor,
    material.shadeColor,
    "cloned shares the material's lighting",
  );

  // no mask: uHasFullbright is 0
  const { mod: plainMod, hdr: plainHdr } = loadMdl(
    buildMdl(new Uint8Array(64).fill(NORMAL)),
  );
  const p = new Entity();
  p.model = plainMod;
  const plainMaterial = aliasMaterial(plainHdr, 0, true, null, _noCache);
  assertEqual(plainMaterial.fullbrightMap, null, "no fullbright map");
  assertEqual(
    gl_materials.glBindAliasMaterial(plainMaterial).hasFullbright,
    0,
    "uHasFullbright disabled",
  );
});

Deno.test("a new fullbright map updates the TSL uniform without recompile", () => {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const material = new gl_materials.AliasMaterial({ map: tex });
  const a = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const b = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  const v0 = material.version;
  material.fullbrightMap = a;
  assertEqual(
    gl_materials.glBindAliasMaterial(material).hasFullbright,
    1,
    "enabled",
  );
  material.fullbrightMap = b;
  assertEqual(material.fullbrightMap, b, "updated to b");
  material.fullbrightMap = null;
  assertEqual(
    gl_materials.glBindAliasMaterial(material).hasFullbright,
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
    const world = textureOf(shared_mod.glLoadTexture(
      "__fb_world",
      8,
      8,
      pixels,
      false,
      false,
      true,
    ));
    const skin = textureOf(shared_mod.glLoadTexture(
      "__fb_skin",
      8,
      8,
      pixels,
      false,
      false,
      true,
      true,
    ));
    assertEqual(
      texelsOf(world)[9 * 4],
      0,
      "world base is black on the fullbright pixel",
    );
    assertEqual(texelsOf(world._fullbright)[9 * 4 + 3], 255, "world mask");
    assertEqual(
      texelsOf(skin)[9 * 4],
      d8to24table[FULLBRIGHT] & 0xff,
      "keepBase keeps the colour",
    );
  } finally {
    vid.fullbright = oldFullbright;
  }
});

Deno.test("player skins and per-entity lerp materials carry the model skin mask", () => {
  const { mod, hdr } = loadMdl(buildMdl(skinWithFullbright()));
  const mask = textureOf(hdr.glTextureNum[0][0])._fullbright;

  // a translated player skin takes the model skin's mask
  const e = new Entity();
  e.model = mod;
  const translated = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  const record = new DrawCache();
  const player = aliasMaterial(hdr, 0, true, translated, record);
  assertEqual(player.map, translated, "player map");
  assertEqual(player.fullbrightMap, mask, "player mask");
  assertEqual(
    aliasMaterial(hdr, 0, true, translated, record),
    player,
    "kept in the entity's record",
  );
  // new colours: a new texture, so a new material
  const recoloured = translated.clone();
  const repainted = aliasMaterial(hdr, 0, true, recoloured, record);
  assertEqual(repainted.map, recoloured, "the new colours");
  assertEqual(record.playerMaterial, repainted, "in the record");

  const copied = player.clone();
  assertEqual(copied.fullbrightMap, mask, "copied mask");
  assertEqual(copied.lerpBlend, 1, "copied default blend");

  // r_lerpmodels: the per-entity material follows its base without recompiling
  const base = aliasMaterial(hdr, 0, true, null, _noCache);
  const plainBase = new gl_materials.AliasMaterial({
    map: translated,
    hasLighting: true,
  });
  const l = new DrawCache();
  const lerp = gl_mesh.rGetAliasLerpMaterial(l, base, 0.25);
  assertEqual(lerp.fullbrightMap, mask, "lerp mask");
  assertEqual(lerp.lerpBlend, 0.25, "lerp blend");
  assertEqual(lerp.clone().lerpBlend, 0.25, "cloned lerp blend");

  gl_mesh.rGetAliasLerpMaterial(l, plainBase, 0.5);
  assertEqual(lerp.fullbrightMap, null, "mask dropped");
  assertEqual(
    gl_materials.glBindAliasMaterial(lerp).hasFullbright,
    0,
    "plain lerp fullbright off",
  );
  assertEqual(lerp.lerpBlend, 0.5, "new blend");
});

// MF_HOLEY (MarkV/QSS, QuakeSpasm, Ironwail): a model flag that makes
// palette index 255 transparent in an mdl's skins, alpha-tested at 0.666.
// A one-frame, one-triangle MDL with a single 8x8 skin of the given pixels.
function buildMdlAliasHoley(
  skin: Uint8Array,
  flags: number,
): Uint8Array<ArrayBuffer> {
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

function load(flags: number) {
  const skin = new Uint8Array(64).fill(15);
  skin[9] = 255;
  const bytes = buildMdlAliasHoley(skin, flags);
  const name = "progs/__holey_" + (serial++) + ".mdl";
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(name, true);
  const hdr = aliasOf(model_mod.modExtradata(mod));
  const e = new Entity();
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
  const texture = textureOf(holey.hdr.glTextureNum[0][0]);
  assertEqual(texelsOf(texture)[9 * 4 + 3], 0, "index 255 is transparent");
  assertEqual(texelsOf(texture)[8 * 4 + 3], 255, "other pixels are opaque");
  assertEqual(
    aliasMaterial(holey.hdr, 0, true, null, _noCache, true)
      .alphaTest,
    0.666,
    "alpha test",
  );

  // id's models: index 255 stays opaque, no alpha test
  const plain = load(0);
  assertEqual(
    texelsOf(textureOf(plain.hdr.glTextureNum[0][0]))[9 * 4 + 3],
    255,
    "opaque without the flag",
  );
  assertEqual(
    aliasMaterial(plain.hdr, 0, true, null, _noCache)
      .alphaTest,
    0,
    "no alpha test",
  );
});

Deno.test("r_lerpmodels materials follow their base alpha test", () => {
  const holey = load(types_mod.MF_HOLEY);
  const plain = load(0);
  const holeyBase = aliasMaterial(holey.hdr, 0, true, null, _noCache, true);
  const plainBase = aliasMaterial(plain.hdr, 0, true, null, _noCache);

  // the Deno three shim has no Color.copy: stub it
  const colorProto = Object.getPrototypeOf(holeyBase.color);
  const hadCopy = Object.hasOwn(colorProto, "copy");
  const oldCopy = colorProto.copy;
  colorProto.copy = function () {
    return this;
  };
  try {
    const e = new DrawCache();
    assertEqual(
      gl_mesh.rGetAliasLerpMaterial(e, holeyBase, 0.5).alphaTest,
      0.666,
      "holey lerp",
    );
    assertEqual(
      gl_mesh.rGetAliasLerpMaterial(e, plainBase, 0.5).alphaTest,
      0,
      "plain lerp",
    );
  } finally {
    if (hadCopy) colorProto.copy = oldCopy;
    else delete colorProto.copy;
  }
});

Deno.test("Mod_FloodFillSkin reuses module scratch buffers safely across consecutive skins", () => {
  // First call: larger 16x16 skin with background 7 and an interior block of 42
  const large = new Uint8Array(16 * 16).fill(7);
  for (let y = 5; y <= 10; y++) {
    for (let x = 5; x <= 10; x++) {
      large[y * 16 + x] = 42;
    }
  }
  alias_mod.modFloodFillSkin(large, 16, 16);
  // Interior block untouched
  assertEqual(large[7 * 16 + 7], 42, "large interior preserved");
  // Background pixel above block checks y+1 last and adopts 42
  assertEqual(large[4 * 16 + 5], 42, "large top border pixel adopts neighbor");
  assertEqual(large[0], 0, "large corner becomes filledcolor 0");

  // Second call: smaller 4x4 skin with background 9 and interior pixel 77 at (2, 2).
  // Must match an identical run with no stale coordinates from the 16x16 call.
  const smallA = new Uint8Array(4 * 4).fill(9);
  smallA[2 * 4 + 2] = 77;
  alias_mod.modFloodFillSkin(smallA, 4, 4);

  const smallB = new Uint8Array(4 * 4).fill(9);
  smallB[2 * 4 + 2] = 77;
  alias_mod.modFloodFillSkin(smallB, 4, 4);

  assertEqual(smallA[2 * 4 + 2], 77, "small interior preserved");
  assertEqual(smallA[1 * 4 + 2], 77, "small top border adopts 77");
  assertEqual(smallA[3 * 4 + 2], 77, "small bottom border adopts 77");
  assertEqual(smallA[0], 0, "small corner becomes 0");
  for (let i = 0; i < smallA.length; i++) {
    assertEqual(
      smallA[i],
      smallB[i],
      "consecutive small floodfill matches byte " + i,
    );
  }

  // Early-return sentinels: background 0 or 255 leaves skin untouched
  const zeroSeed = new Uint8Array([0, 12, 0, 12]);
  alias_mod.modFloodFillSkin(zeroSeed, 2, 2);
  assertEqual(zeroSeed[0], 0, "seed 0 unchanged");
  assertEqual(zeroSeed[1], 12, "seed 0 neighbor unchanged");

  const transparentSeed = new Uint8Array([255, 12, 255, 12]);
  alias_mod.modFloodFillSkin(transparentSeed, 2, 2);
  assertEqual(transparentSeed[0], 255, "seed 255 unchanged");
});

Deno.test("Mod_LoadAliasModel clears temporary mesh refs to undefined and parses flags/synctype independently", () => {
  const bytes = buildMdl(new Uint8Array(64).fill(15), types_mod.EF_ROTATE);
  const view = new DataView(bytes.buffer);
  view.setFloat32(32, 42.5, true); // boundingradius
  view.setInt32(72, types_mod.ST_RAND, true); // synctype (offset 72)
  view.setInt32(76, types_mod.EF_ROTATE | types_mod.EF_ROCKET, true); // flags (offset 76)

  const { mod, hdr } = loadMdl(bytes);

  assertEqual(mod.synctype, types_mod.ST_RAND, "synctype from offset 72");
  assertEqual(
    mod.flags & (types_mod.EF_ROTATE | types_mod.EF_ROCKET),
    types_mod.EF_ROTATE | types_mod.EF_ROCKET,
    "flags from offset 76",
  );
  assertEqual(hdr.boundingradius, 42.5, "boundingradius parsed once");
  assertEqual(hdr.triangles, undefined, "triangles cleared to undefined");
  assertEqual(hdr.stverts, undefined, "stverts cleared to undefined");
  assertEqual(hdr.poseverts, 0, "poseverts reset to 0");
});

Deno.test("Mod_EnhancedAliasHeader returns aliashdr_t, md5hdr, or null without unsafe casts", () => {
  const { mod, hdr } = loadMdl(buildMdl(new Uint8Array(64).fill(15)));
  const savedEnhanced = alias_mod.r_enhancedmodels.value;
  try {
    alias_mod.r_enhancedmodels.value = 0;
    assertEqual(
      alias_mod.modEnhancedAliasHeader(mod),
      hdr,
      "returns .mdl header when r_enhancedmodels is 0",
    );

    const fakeMd5 = new types_mod.AliasHdr();
    mod.md5state = types_mod.MD5_DONE;
    mod.md5hdr = fakeMd5;
    alias_mod.r_enhancedmodels.value = 1;
    assertEqual(
      alias_mod.modEnhancedAliasHeader(mod),
      fakeMd5,
      "returns md5hdr when r_enhancedmodels is on",
    );

    const emptyMod = new types_mod.Model();
    emptyMod.type = types_mod.mod_alias;
    assertEqual(
      alias_mod.modEnhancedAliasHeader(emptyMod),
      null,
      "returns null when cache.data is null",
    );

    const spriteMod = new types_mod.Model();
    spriteMod.type = types_mod.mod_sprite;
    spriteMod.cache.data = new types_mod.MSprite();
    assertEqual(
      alias_mod.modEnhancedAliasHeader(spriteMod),
      null,
      "returns null for non-alias sprite cache data",
    );
  } finally {
    alias_mod.r_enhancedmodels.value = savedEnhanced;
    mod.md5hdr = null;
  }
});

Deno.test("Mod_LoadAliasModel rejects invalid skin dimensions, group counts, and truncated payloads", () => {
  const valid = buildMdl(new Uint8Array(64).fill(15));
  const origError = console.error;
  console.error = () => {};

  function loadRaw(bytes: Uint8Array<ArrayBuffer>): void {
    const mod = new types_mod.Model();
    mod.name = "progs/__bad_alias.mdl";
    alias_mod.modLoadAliasModel(mod, bytes.buffer);
  }

  try {
    // Zero and negative skinwidth / skinheight
    for (const [w, h] of [[0, 8], [8, 0], [-8, 8], [8, -8]]) {
      const bad = valid.slice();
      const v = new DataView(bad.buffer);
      v.setInt32(52, w, true);
      v.setInt32(56, h, true);
      assertThrows(
        () => loadRaw(bad),
        /^Host_Error: Mod_LoadAliasModel:.*invalid skin dimensions/,
        `rejects ${w}x${h} skin`,
      );
    }

    // Invalid skin group count (0 and -1)
    for (const groupskins of [0, -1]) {
      const bad = new Uint8Array(84 + 4 + 4);
      bad.set(valid.subarray(0, 84), 0);
      const v = new DataView(bad.buffer);
      v.setInt32(84, types_mod.ALIAS_SKIN_GROUP, true);
      v.setInt32(88, groupskins, true);
      assertThrows(
        () => loadRaw(bad),
        /^Host_Error: Mod_LoadAllSkins: Invalid # of group skins/,
        `rejects groupskins=${groupskins}`,
      );
    }

    // Truncated skin group payload (missing intervals or pixel bytes)
    {
      const bad = new Uint8Array(84 + 4 + 4 + 4); // room for 1 interval, no skin pixels
      bad.set(valid.subarray(0, 84), 0);
      const v = new DataView(bad.buffer);
      v.setInt32(84, types_mod.ALIAS_SKIN_GROUP, true);
      v.setInt32(88, 1, true);
      assertThrows(
        () => loadRaw(bad),
        /^Host_Error: Mod_LoadAllSkins:.*is truncated/,
        "rejects truncated skin group pixels",
      );
    }

    // Invalid frame group count (0 and -2)
    const frameStart = 84 + 4 + 64 + 3 * 12 + 16;
    for (const numframes of [0, -2]) {
      const bad = new Uint8Array(frameStart + 4 + 12);
      bad.set(valid.subarray(0, frameStart), 0);
      const v = new DataView(bad.buffer);
      v.setInt32(frameStart, types_mod.ALIAS_GROUP, true);
      v.setInt32(frameStart + 4, numframes, true);
      assertThrows(
        () => loadRaw(bad),
        /^Host_Error: Mod_LoadAliasGroup: Invalid # of frames/,
        `rejects group numframes=${numframes}`,
      );
    }

    // Truncated frame group payload (valid numframes=1, missing interval/pose bytes)
    {
      const bad = new Uint8Array(frameStart + 4 + 12 + 4); // missing frame header + verts
      bad.set(valid.subarray(0, frameStart), 0);
      const v = new DataView(bad.buffer);
      v.setInt32(frameStart, types_mod.ALIAS_GROUP, true);
      v.setInt32(frameStart + 4, 1, true);
      v.setFloat32(frameStart + 16, 0.1, true);
      assertThrows(
        () => loadRaw(bad),
        /^Host_Error: Mod_LoadAliasGroup:.*is truncated/,
        "rejects truncated frame group poses",
      );
    }

    // Truncated payloads at every section boundary:
    // header (80), skin type (86), skin pixels (120), stverts (160),
    // triangles (190), frame type (frameStart + 2), single frame header (frameStart + 10),
    // single frame pose verts (valid.length - 1).
    for (
      const cut of [
        80,
        86,
        120,
        160,
        190,
        frameStart + 2,
        frameStart + 10,
        valid.length - 1,
      ]
    ) {
      assertThrows(
        () => loadRaw(valid.slice(0, cut)),
        /^Host_Error: Mod_Load(AliasModel|AllSkins|AliasFrame):.*is truncated/,
        `rejects truncated payload at ${cut} bytes`,
      );
    }
  } finally {
    console.error = origError;
  }
});
