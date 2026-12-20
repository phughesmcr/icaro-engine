// The player and CSQC coloured skins the front-end makes by handle
// (src/render/frontend/player_skin.ts), through a SceneResources that records
// what it was asked for.

import { assert, assertEquals } from "@std/assert";
import type {
  PalettedDesc,
  SceneResources,
  TextureDesc,
} from "../../../src/platform/ports/scene_port.ts";
import {
  aliasSkinHandle,
  customSkinHandle,
  playerSkinHandle,
  playerSkinsBind,
  playerSkinsRefilter,
  playerSkinsTranslate,
  skinDesc,
} from "../../../src/render/frontend/player_skin.ts";
import {
  gl_nocolors,
  gl_playermip,
} from "../../../src/render/frontend/refdef.ts";
import { gl_max_size } from "../../../src/render/shared/cvars.ts";
import { d8to24table } from "../../../src/platform/vid_state.ts";
import { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import { mod_alias, mod_sprite } from "../../../src/sim/model/types.ts";
import type { Entity } from "../../../src/sim/entity_types.ts";
import type { CvarDesc } from "../../../src/platform/vid_state.ts";

interface Fake {
  resources: SceneResources;
  made: TextureDesc[];
  replaced: [number, TextureDesc | PalettedDesc][];
  disposed: number[];
}

let _nextHandle = 1000;

function fakeResources(): Fake {
  const made: TextureDesc[] = [];
  const replaced: [number, TextureDesc | PalettedDesc][] = [];
  const disposed: number[] = [];
  const resources: SceneResources = {
    createTexture: (desc) => (made.push(desc), _nextHandle++),
    createPalettedTexture: () => _nextHandle++,
    replaceTexture: (handle, desc) => replaced.push([handle, desc]),
    loadExternalTexture: () => {},
    loadExternalSkin: () => {},
    externalSizesReady: () => null,
    cancelExternalSizes: () => {},
    disposeTexture: (handle) => disposed.push(handle),
    createAliasMesh: () => -1,
    disposeMesh: () => {},
    loadWorld: () => {},
    loadBrushModel: () => {},
    createCubeTexture: () => -1,
    setSkyLayers: () => {},
    setSkyBox: () => {},
    textureModeChanged: () => {},
    clearWorld: () => {},
  };
  return { resources, made, replaced, disposed };
}

function withFake<T>(fn: (fake: Fake) => T): T {
  const fake = fakeResources();
  playerSkinsBind(fake.resources);
  try {
    return fn(fake);
  } finally {
    playerSkinsBind(null);
  }
}

function withCvars<T>(values: [CvarDesc, number][], fn: () => T): T {
  const old = values.map(([cvar]) => [cvar.value, cvar.string] as const);
  for (const [cvar, value] of values) {
    cvar.value = value;
    cvar.string = String(value);
  }
  try {
    return fn();
  } finally {
    values.forEach(([cvar], i) => {
      cvar.value = old[i][0];
      cvar.string = old[i][1];
    });
  }
}

/** A header of `numskins` skins of `width` x `height` palette indexes. */
function header(
  skins: Uint8Array[],
  width: number,
  height: number,
): AliasHdr {
  const hdr = new AliasHdr();
  hdr.numskins = skins.length;
  hdr.skinwidth = width;
  hdr.skinheight = height;
  hdr.texels = skins;
  return hdr;
}

/** A player entity on `hdr` (as the model's cache) with `colormap`. */
function entityOn(
  hdr: AliasHdr | null,
  colormap: number,
  type: number = mod_alias,
  // deno-lint-ignore no-explicit-any
): any {
  return {
    model: hdr === null ? null : { type, cache: { data: hdr } },
    skinnum: 0,
    colormap,
    customSkin: null,
  };
}

/** fn with a palette whose colour i is (i, i, i) */
function withGreyPalette<T>(fn: () => T): T {
  const old = d8to24table.slice();
  for (let i = 0; i < 256; i++) d8to24table[i] = i * 0x10101;
  try {
    return fn();
  } finally {
    d8to24table.set(old);
  }
}

// Players are kept by slot across tests: each test takes its own slot
let _slot = 0;
function slot(): number {
  return _slot++;
}

Deno.test("a skin is the model's pixels in the player's colours", () => {
  const oldPalette = [d8to24table[64], d8to24table[48]];
  try {
    d8to24table[64] = 0x00030201;
    d8to24table[48] = 0x00060504;
    // colours 0x43: the shirt range (16..31) to 64.., the pants (96..111) to 48..
    const desc = skinDesc(header([new Uint8Array([16, 96])], 2, 1), 0, 0x43)!;
    assertEquals(Array.from(desc.pixels).join(), "1,2,3,255,4,5,6,255");
    assertEquals([desc.width, desc.height, desc.mipmap], [2, 1, false]);
    assertEquals(
      skinDesc(header([new Uint8Array(2)], 2, 1), 1, 0x43),
      null,
      "no pixels for the skin",
    );
  } finally {
    d8to24table[64] = oldPalette[0];
    d8to24table[48] = oldPalette[1];
  }
});

Deno.test("colours 8 and up run their range backwards, as the artists drew them", () =>
  withGreyPalette(() => {
    // the first, second and last of the shirt (16..31) and pants (96..111)
    const skin = new Uint8Array([16, 17, 31, 96, 111]);
    const reds = (colors: number) => {
      const px = skinDesc(header([skin], 5, 1), 0, colors)!.pixels;
      return [0, 1, 2, 3, 4].map((k) => px[k * 4]);
    };
    // shirt 8 (128..143) and pants 12 (192..207), both backwards
    assertEquals(reds(0x8c), [143, 142, 128, 207, 192]);
    // shirt 7 forwards (112..127), pants 8 backwards: 8 is the first
    assertEquals(reds(0x78), [112, 113, 127, 143, 128]);
  }));

Deno.test("a skin honours gl_max_size and gl_playermip", () => {
  const hdr = header([new Uint8Array(296 * 194)], 296, 194);
  const sizeOf = () => {
    const desc = skinDesc(hdr, 0, 0)!;
    return [desc.width, desc.height];
  };
  assertEquals(sizeOf(), [296, 194], "the skin's size");
  withCvars([[gl_playermip, 1]], () => assertEquals(sizeOf(), [148, 97]));
  withCvars([[gl_max_size, 128]], () => assertEquals(sizeOf(), [128, 128]));
});

Deno.test("new colours rebuild a player's skin into its handle when next drawn", () =>
  withGreyPalette(() =>
    withFake((fake) => {
      const p = slot();
      const hdr = header([new Uint8Array([16, 96])], 2, 1);
      const entities: (Entity | null)[] = [];
      entities[1 + p] = entityOn(hdr, 1 + p);

      playerSkinsTranslate(p, 0x43, entities);
      assertEquals(fake.made.length, 1, "the player's own entity's, now");
      const handle = playerSkinHandle(p, hdr, 0);
      assertEquals(fake.made.length, 1, "made once");
      assertEquals(
        fake.replaced.length,
        0,
        "and not rebuilt for the same colours",
      );

      playerSkinsTranslate(p, 0x21, null);
      assertEquals(fake.replaced.length, 0, "not before it is drawn");
      assertEquals(playerSkinHandle(p, hdr, 0), handle, "the same handle");
      assertEquals(fake.replaced.length, 1, "rebuilt");
      assertEquals(fake.replaced[0][0], handle);
      const before = skinDesc(hdr, 0, 0x43)!.pixels.join();
      const after = (fake.replaced[0][1] as TextureDesc).pixels.join();
      assertEquals(after, skinDesc(hdr, 0, 0x21)!.pixels.join(), "new colours");
      assert(after !== before, "new pixels");
      playerSkinHandle(p, hdr, 0);
      assertEquals(fake.replaced.length, 1, "once");
      assertEquals(fake.disposed.length, 0, "nothing freed");
    })
  ));

Deno.test("gl_texturemode has each coloured skin rebuilt in its handle when next drawn", () =>
  withFake((fake) => {
    const p = slot();
    const hdr = header([new Uint8Array([16, 96])], 2, 1);
    const custom = { image: "", upper: 4, lower: -1 };
    const player = playerSkinHandle(p, hdr, 0);
    const csqc = customSkinHandle(custom, hdr, 0);
    const pixels = fake.made.map((desc) => desc.pixels.join());

    playerSkinsRefilter();
    assertEquals(fake.replaced.length, 0, "not before they are drawn");
    for (let i = 0; i < 2; i++) { // the second draw rebuilds neither again
      assertEquals(playerSkinHandle(p, hdr, 0), player, "the player's handle");
      assertEquals(customSkinHandle(custom, hdr, 0), csqc, "the program's");
    }
    assertEquals(fake.replaced.map(([handle]) => handle), [player, csqc]);
    assertEquals(
      fake.replaced.map(([, desc]) => desc.pixels.join()),
      pixels,
      "the same pixels",
    );
    assertEquals(fake.made.length, 2, "no new handle");
    assertEquals(fake.disposed, []);
  }));

Deno.test("a player keeps a skin per header and skin, and frees the oldest past eight", () =>
  withFake((fake) => {
    const p = slot();
    const hdrs = Array.from(
      { length: 9 },
      () => header([new Uint8Array(1), new Uint8Array(1)], 1, 1),
    );
    const first = playerSkinHandle(p, hdrs[0], 0);
    assert(playerSkinHandle(p, hdrs[0], 1) !== first, "a skin each");
    assertEquals(playerSkinHandle(p, hdrs[0], 9), first, "past numskins: 0");
    for (let i = 1; i < 7; i++) playerSkinHandle(p, hdrs[i], 0);
    assertEquals(fake.made.length, 8);
    assertEquals(fake.disposed, []);
    playerSkinHandle(p, hdrs[8], 0);
    assertEquals(fake.disposed, [first], "the oldest freed");
    assert(playerSkinHandle(p, hdrs[0], 0) !== first, "and made again");
  }));

Deno.test("a skin is -1 with no resources, no skin or a model that isn't alias", () => {
  const p = slot();
  const hdr = header([new Uint8Array(1)], 1, 1);
  assertEquals(playerSkinHandle(p, hdr, 0), -1, "unbound");
  withFake((fake) => {
    assertEquals(playerSkinHandle(p, header([], 1, 1), 0), -1, "no skin");
    const entities: (Entity | null)[] = [];
    entities[1 + p] = entityOn(hdr, 1 + p, mod_sprite);
    playerSkinsTranslate(p, 0x43, entities);
    entities[1 + p] = entityOn(null, 1 + p);
    playerSkinsTranslate(p, 0x43, entities);
    assertEquals(fake.made.length, 0, "a sprite and no model make nothing");
  });
});

Deno.test("an alias row wears its colormap's player, unless gl_nocolors or out of range", () =>
  withFake((fake) => {
    const p = slot();
    const hdr = header([new Uint8Array(1)], 1, 1);
    const own = playerSkinHandle(p, hdr, 0);
    const corpse = entityOn(hdr, 1 + p);
    assertEquals(
      aliasSkinHandle(corpse, hdr, p + 1),
      own,
      "a corpse shares it",
    );
    assertEquals(
      aliasSkinHandle(entityOn(hdr, 0), hdr, p + 1),
      -1,
      "no player",
    );
    assertEquals(
      aliasSkinHandle(corpse, hdr, p),
      -1,
      "past maxclients",
    );
    withCvars(
      [[gl_nocolors, 1]],
      () =>
        assertEquals(aliasSkinHandle(corpse, hdr, p + 1), -1, "gl_nocolors"),
    );
    assertEquals(fake.made.length, 1);
  }));

Deno.test("a CSQC program's colours come before the player's; its image leaves the player's", () =>
  withFake((fake) => {
    const p = slot();
    const hdr = header([new Uint8Array([16, 96])], 2, 1);
    const own = playerSkinHandle(p, hdr, 0);
    const e = entityOn(hdr, 1 + p);
    e.customSkin = { image: "", upper: 4, lower: -1 };
    const colored = aliasSkinHandle(e, hdr, p + 1);
    assert(colored !== own && colored >= 0, "the program's colours");
    assertEquals(
      fake.made.at(-1)!.pixels.join(),
      skinDesc(hdr, 0, 0x46)!.pixels.join(),
      "its upper, and the bottom range unchanged",
    );
    assertEquals(aliasSkinHandle(e, hdr, p + 1), colored, "made once");
    e.customSkin = { image: "skin.png", upper: 4, lower: -1 };
    assertEquals(aliasSkinHandle(e, hdr, p + 1), own, "an image: the player's");
    e.customSkin = { image: "", upper: -1, lower: -1 };
    assertEquals(
      aliasSkinHandle(e, hdr, p + 1),
      own,
      "no colours: the player's",
    );
    e.colormap = 0;
    assertEquals(
      aliasSkinHandle(e, hdr, p + 1),
      -1,
      "nor a player: the model's",
    );
  }));

Deno.test("a model keeps sixteen coloured skins and frees the oldest", () =>
  withFake((fake) => {
    const hdr = header([new Uint8Array(1)], 1, 1);
    const handles = [];
    for (let c = 0; c < 14; c++) {
      handles.push(customSkinHandle({ image: "", upper: c, lower: 0 }, hdr, 0));
    }
    handles.push(customSkinHandle({ image: "", upper: 0, lower: 1 }, hdr, 0));
    handles.push(customSkinHandle({ image: "", upper: 0, lower: 2 }, hdr, 0));
    assertEquals(fake.disposed, []);
    customSkinHandle({ image: "", upper: 0, lower: 3 }, hdr, 0);
    assertEquals(fake.disposed, [handles[0]], "the oldest freed");
  }));
