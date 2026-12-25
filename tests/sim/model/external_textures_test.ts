// External textures (QuakeSpasm gl_model.c Mod_LoadTextures; QSS external
// alias skins): the search order, the _glow and _luma fullbright layers, the
// in-place install, and no request for a texture without a replacement.
// Every map, model and image here is synthetic: commercial data must never
// be committed.

import * as THREE from "three/webgpu";
import { assertEqual, assertExists, assertJson } from "../../support/assert.ts";
import { handPack, type HandPackEntry } from "../../support/hand_pack.ts";
import { aliasOf, type Pixels, pixelsOf } from "../../support/model_parts.ts";
import type { ImageDecoderFn } from "../../../src/fs/image.ts";
import type { WorldNodeMaterial } from "../../../src/render/materials/surfaces.ts";
import type { QuakeTexture } from "../../../src/render/definitions.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import type { Texture } from "../../../src/sim/model/types_brush.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const types_mod = await import("../../../src/sim/model/types_alias.ts");

const model_mod = await import("../../../src/sim/model/load.ts");
const upload = await import("../../../src/render/model_upload.ts");
const { glModelUploader } = await import(
  "../../../src/render/frontend/model_upload.ts"
);
const {
  imageFindExternal,
  imageHeaderSize,
  imageLoadExternal,
  imageLoadPCX,
  imageLoadTGA,
  QSS_IMAGE_EXTENSIONS,
  texmgrAlphaEdgeFix,
} = await import("../../../src/fs/image.ts");
const { comAddPack, comEnsureFile, comFindFile, comReleaseFile } = await import(
  "../../../src/fs/game_files.ts"
);
const { vid } = await import("../../../src/platform/vid_state.ts");
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.js"
);
const { TR_BindClient, TR_BuildLightmaps } = await import(
  "../../support/render_bind.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const world_meshes = await import("../../../src/render/world_meshes.ts");
const gl_materials = await import("../../../src/render/materials/surfaces.ts");
const { worldBatchedMeshes } = await import(
  "../../../src/render/surface_state.ts"
);
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const { _allGameTextures, gl_picmip } = await import(
  "../../../src/render/definitions.ts"
);
const { gl_max_size } = await import("../../../src/render/shared/cvars.ts");
const { rTexture } = await import(
  "../../../src/render/texture_handles.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

// A top-down 32-bit targa of width x height, every texel rgba
function tga(width: number, height: number, rgba: number[]): Uint8Array {
  const bytes = new Uint8Array(18 + width * height * 4);
  bytes[2] = 2; // truecolor
  bytes[12] = width;
  bytes[14] = height;
  bytes[16] = 32;
  bytes[17] = 0x28; // top-left origin, 8 alpha bits
  for (let i = 0; i < width * height; i++) {
    bytes.set([rgba[2], rgba[1], rgba[0], rgba[3]], 18 + i * 4);
  }
  return bytes;
}

type FileEntry = [name: string, body: Uint8Array];

// Adds the entries as one pack read whole
function addFiles(entries: FileEntry[]): void {
  let size = 0;
  for (const [, body] of entries) size += body.length;
  const data = new Uint8Array(size);
  const files: HandPackEntry[] = [];
  let pos = 0;
  for (const [name, body] of entries) {
    data.set(body, pos);
    files.push({ name: name, filepos: pos, filelen: body.length });
    pos += body.length;
  }
  comAddPack(handPack({ files: files, data: data.buffer }));
}

interface LazyReads extends Array<string> {
  /** The first bytes of an image, which the arrays are sized from */
  heads: string[];
  /** Lets the stalled reads go on */
  release: (() => void)[];
}

// Adds a pack whose entries are read one at a time, as a lazily opened pak
// in the browser; returns the log of reads. A first-bytes read of a name in
// `hang` never answers, nor does a whole read of one in `hangBody`.
function addLazyFiles(
  entries: FileEntry[],
  hang: string[] = [],
  hangBody: string[] = [],
): LazyReads {
  const reads: LazyReads = Object.assign([], { heads: [], release: [] });
  const files: HandPackEntry[] = [];
  let pos = 0;
  for (const [name, body] of entries) {
    files.push({ name: name, filepos: pos, filelen: body.length, data: null });
    pos += body.length;
  }
  comAddPack(handPack({
    filename: "lazy.pak",
    files: files,
    data: null,
    reader: {
      read: (filepos, length) => {
        const i = files.findIndex((f) => f.filepos === filepos);
        const body = entries[i][1];
        (length < body.length ? reads.heads : reads).push(files[i].name);
        const stalled = length < body.length ? hang : hangBody;
        if (stalled.includes(files[i].name)) {
          return new Promise((resolve) =>
            reads.release.push(() => resolve(body.subarray(0, length)))
          );
        }
        return Promise.resolve(body.subarray(0, length));
      },
      readSync: null,
    },
  }));
  return reads;
}

let serial = 0;

interface MapFixture extends ReturnType<typeof smallMap> {
  textures: {
    name: string;
    flags: number;
    width?: number;
    height?: number;
    pixels?: Uint8Array;
  }[];
  lighting?: Uint8Array;
}

// smallMap with the given texture names, face 0 on the first. Returns the
// map's base name; the caller adds its images first, then loads it.
function mapWithTextures(names: string[]): { base: string; map: MapFixture } {
  const map: MapFixture = {
    ...smallMap(),
    texinfo: names.length,
    textures: names.map((name) => ({ name, flags: 0 })),
  };
  return { base: "__ext_" + (serial++), map: map };
}

function loadMap(base: string, map: MapFixture): Model {
  const name = "maps/" + base + ".bsp";
  const bytes = writeMap(false, map);
  addFiles([[name, bytes]]);
  const oldFullbright = vid.fullbright;
  try {
    vid.fullbright = 224; // vidSetPalette's value; tests never run it
    return model_mod.modForName(name, true);
  } finally {
    vid.fullbright = oldFullbright;
  }
}

function textureNamed(mod: Model, name: string): Texture {
  const texture = mod.textures?.find((t) => t !== null && t.name === name);
  assertExists(texture, name);
  return texture;
}

/** The texture of a handle that has not been freed */
function shown(handle: number): QuakeTexture {
  const texture = rTexture(handle);
  assertExists(texture);
  return texture;
}

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const GLOW = [200, 100, 50, 255];

Deno.test("imageHeaderSize reads a png's or a tga's size from its first bytes, and refuses what imageLoadTGA would", () => {
  const png = new Uint8Array(33);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  png.set([0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 128], 12);
  const size = (head: Uint8Array, name: string) =>
    JSON.stringify(imageHeaderSize(head, name));
  assertEqual(size(png, "a.png"), '{"width":256,"height":128}', "png");
  assertEqual(size(png.subarray(0, 20), "a.png"), "null", "a short one");
  assertEqual(size(png, "a.jpg"), "null", "a jpg is not read");
  png[1] = 0;
  assertEqual(size(png, "a.png"), "null", "not a png");

  assertEqual(
    size(tga(64, 32, RED), "a.tga"),
    '{"width":64,"height":32}',
    "tga",
  );
  const rle = tga(2, 2, RED);
  rle[2] = 10;
  assertEqual(size(rle, "a.tga"), '{"width":2,"height":2}', "type 10");
  rle[16] = 16;
  assertEqual(size(rle, "a.tga"), "null", "16 bits");
  const flat = tga(2, 2, RED);
  flat[12] = 0;
  assertEqual(size(flat, "a.tga"), "null", "zero width");
  flat[2] = 9;
  assertEqual(size(flat, "a.tga"), "null", "type 9");
});

Deno.test("Image_FindExternal takes png, tga, jpg, then pcx (Ironwail)", () => {
  addFiles([
    ["textures/__order_a.jpg", new Uint8Array(4)],
    ["textures/__order_a.tga", new Uint8Array(4)],
    ["textures/__order_a.png", new Uint8Array(4)],
    ["textures/__order_b.jpg", new Uint8Array(4)],
    ["textures/__order_b.tga", new Uint8Array(4)],
    ["textures/__order_c.jpg", new Uint8Array(4)],
  ]);
  assertEqual(
    imageFindExternal("textures/__order_a"),
    "textures/__order_a.png",
    "png",
  );
  assertEqual(
    imageFindExternal("textures/__order_b"),
    "textures/__order_b.tga",
    "tga",
  );
  assertEqual(
    imageFindExternal("TEXTURES/__Order_C"),
    "TEXTURES/__Order_C.jpg",
    "jpg, any case",
  );
  assertEqual(imageFindExternal("textures/__order_d"), null, "none");
});

Deno.test("a world texture is replaced from textures/<map>/ before textures/", async () => {
  const { base, map } = mapWithTextures(["__wall", "__floor", "__plain"]);
  addFiles([
    ["textures/" + base + "/__wall.tga", tga(4, 2, RED)],
    ["textures/__wall.tga", tga(2, 2, GREEN)],
    ["textures/__floor.tga", tga(2, 4, BLUE)],
  ]);
  const mod = loadMap(base, map);
  const wall = textureNamed(mod, "__wall");
  const floor = textureNamed(mod, "__floor");
  const plain = textureNamed(mod, "__plain");
  const wallTexture = shown(wall.glTexture);
  const plainImage = shown(plain.glTexture).image;
  const wallVersion = wallTexture.version;
  assertEqual(pixelsOf(wallTexture).width, 16, "8-bit until the image arrives");

  await upload.glWaitExternalTextures();
  assertEqual(shown(wall.glTexture), wallTexture, "the same texture object");
  assertEqual(pixelsOf(wallTexture).width, 4, "textures/<map>/ width");
  assertEqual(pixelsOf(wallTexture).height, 2, "textures/<map>/ height");
  assertEqual(pixelsOf(wallTexture).data[0], 255, "textures/<map>/ red");
  assertEqual(wallTexture.version > wallVersion, true, "uploaded again");
  assertEqual(pixelsOf(shown(floor.glTexture)).height, 4, "textures/ height");
  assertEqual(pixelsOf(shown(floor.glTexture)).data[2], 255, "textures/ blue");
  assertEqual(shown(plain.glTexture).image, plainImage, "no replacement");
  // texture coordinates are normalised by the miptex size
  assertEqual(wall.width, 16, "miptex width kept");
});

Deno.test("the found image's _glow, else _luma, is the fullbright layer", async () => {
  const { base, map } = mapWithTextures(["__glow", "__luma", "__noglow"]);
  addFiles([
    ["textures/__glow.tga", tga(2, 2, RED)],
    ["textures/__glow_glow.png", new Uint8Array(4)], // png before tga
    ["textures/__glow_glow.tga", tga(2, 2, BLUE)],
    ["textures/__glow_luma.tga", tga(2, 2, GREEN)],
    ["textures/" + base + "/__luma.tga", tga(2, 2, RED)],
    // beside the found image only: not the textures/ one
    ["textures/__luma_glow.tga", tga(2, 2, BLUE)],
    ["textures/" + base + "/__luma_luma.tga", tga(2, 2, GLOW)],
    ["textures/__noglow.tga", tga(2, 2, RED)],
  ]);
  const mod = loadMap(base, map);
  const glow = shown(textureNamed(mod, "__glow").glTexture);
  const luma = shown(textureNamed(mod, "__luma").glTexture);
  const noglow = shown(textureNamed(mod, "__noglow").glTexture);
  // the 8-bit pixels (all 0) have no fullbrights: a blank layer for the glow
  if (glow._fullbright === undefined) throw new Error("no fullbright layer");
  assertEqual(pixelsOf(glow._fullbright).data[3], 0, "blank layer");
  assertEqual(noglow._fullbright, undefined, "no glow, no layer");

  await upload.glWaitExternalTextures();
  // __glow_glow.png doesn't decode under Deno: the image stays, the layer
  // goes blank
  assertEqual(pixelsOf(glow).data[0], 255, "base loaded");
  assertEqual(pixelsOf(glow._fullbright).width, 1, "undecodable glow");
  assertEqual(pixelsOf(luma._fullbright).data[0], 200, "_luma red");
  assertEqual(pixelsOf(luma._fullbright).data[2], 50, "_luma blue");
  // alpha 0: gl_fullbrights 0 must not add a glow image into the base
  assertEqual(pixelsOf(luma._fullbright).data[3], 0, "_luma alpha");
  assertEqual(pixelsOf(luma._fullbright).width, 2, "_luma width");
});

Deno.test("an external image drops the 8-bit fullbrights", async () => {
  const { base, map } = mapWithTextures(["__bright"]);
  addFiles([["textures/__bright.tga", tga(2, 2, RED)]]);
  const oldFullbright = vid.fullbright;
  let mod;
  try {
    // every texel (index 0) counts as fullbright
    vid.fullbright = 0;
    const bytes = writeMap(false, map);
    addFiles([["maps/" + base + ".bsp", bytes]]);
    mod = model_mod.modForName("maps/" + base + ".bsp", true);
  } finally {
    vid.fullbright = oldFullbright;
  }
  const texture = shown(textureNamed(mod, "__bright").glTexture);
  const fullbright = texture._fullbright;
  if (fullbright === undefined) throw new Error("no 8-bit fullbrights");

  await upload.glWaitExternalTextures();
  assertEqual(texture._fullbright, fullbright, "the same layer object");
  assertEqual(pixelsOf(fullbright).width, 1, "blank");
  assertEqual(pixelsOf(fullbright).data[0], 0, "black");
});

Deno.test("a liquid is looked for as #name, with no fullbright layer", async () => {
  const { base, map } = mapWithTextures(["*__lava", "!__slime"]);
  addFiles([
    ["textures/#__lava.tga", tga(2, 2, RED)],
    ["textures/#__lava_glow.tga", tga(2, 2, BLUE)],
    ["textures/" + base + "/#__slime.tga", tga(2, 2, GREEN)],
  ]);
  const mod = loadMap(base, map);
  const lava = shown(textureNamed(mod, "*__lava").glTexture);
  const slime = shown(textureNamed(mod, "!__slime").glTexture);

  await upload.glWaitExternalTextures();
  assertEqual(pixelsOf(lava).data[0], 255, "*name as #name");
  assertEqual(lava._fullbright, undefined, "no glow for liquids");
  assertEqual(pixelsOf(slime).data[1], 255, "!name, map directory");
});

// Runs fn, logging every loose-file request: fetch in the browser,
// Deno.readFile under Deno (game_files.ts comPreloadLooseFile)
async function withRequestLog(fn: () => Promise<void>): Promise<string[]> {
  const realFetch = globalThis.fetch;
  const realReadFile = Deno.readFile;
  const requests: string[] = [];
  globalThis.fetch = (url) => {
    requests.push(String(url));
    return Promise.resolve(new Response("missing", { status: 404 }));
  };
  Deno.readFile = (path) => {
    requests.push(String(path));
    return Promise.reject(new Deno.errors.NotFound(String(path)));
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    Deno.readFile = realReadFile;
  }
  return requests;
}

Deno.test("a texture without a replacement costs no request", async () => {
  const requests = await withRequestLog(async () => {
    const { base, map } = mapWithTextures(["__none_a", "*__none_b"]);
    loadMap(base, map);
    await upload.glWaitExternalTextures();
  });
  assertEqual(requests.length, 0, "requests: " + requests.join(", "));
});

Deno.test("a replacement in a lazily opened pak is read from the pak", async () => {
  let texture: QuakeTexture | undefined;
  let reads: string[] = [];
  const requests = await withRequestLog(async () => {
    const { base, map } = mapWithTextures(["__lazy"]);
    reads = addLazyFiles([["textures/__lazy.tga", tga(2, 2, BLUE)]]);
    texture = shown(textureNamed(loadMap(base, map), "__lazy").glTexture);
    await upload.glWaitExternalTextures();
  });
  assertEqual(pixelsOf(texture).data[2], 255, "installed");
  assertEqual(reads.join(), "textures/__lazy.tga", "read from the pak");
  assertEqual(requests.length, 0, "no loose-file request");
});

// Runs fn under these gl_picmip and gl_max_size values
async function withSizes(
  picmip: number,
  maxSize: number,
  fn: () => Promise<void>,
): Promise<void> {
  const saved = [gl_picmip.value, gl_max_size.value];
  gl_picmip.value = picmip;
  gl_max_size.value = maxSize;
  try {
    await fn();
  } finally {
    [gl_picmip.value, gl_max_size.value] = saved;
  }
}

function sizeOf(texture: QuakeTexture | null | undefined): string {
  const { width, height } = pixelsOf(texture);
  return width + "x" + height;
}

Deno.test("gl_picmip and gl_max_size shrink a replacement image and its glow, each from its own size", async () => {
  for (
    const [picmip, maxSize, size, glowSize] of [
      [0, 0, "16x8", "4x4"],
      [1, 0, "8x4", "2x2"],
      [0, 4, "4x4", "4x4"],
      [1, 4, "4x4", "2x2"],
    ] as const
  ) {
    await withSizes(picmip, maxSize, async () => {
      const { base, map } = mapWithTextures(["__big"]);
      addFiles([
        ["textures/" + base + "/__big.tga", tga(16, 8, RED)],
        ["textures/" + base + "/__big_glow.tga", tga(4, 4, GLOW)],
      ]);
      const mod = loadMap(base, map);
      const texture = shown(textureNamed(mod, "__big").glTexture);
      await upload.glWaitExternalTextures();
      const label = "picmip " + picmip + ", max " + maxSize;
      assertEqual(sizeOf(texture), size, label);
      assertEqual(sizeOf(texture._fullbright), glowSize, label + ", glow");
      const { data, width, height } = pixelsOf(texture);
      assertEqual(data.buffer.byteLength, width * height * 4, "no more kept");
      assertEqual(data[0], 255, "its colour");
      assertEqual(pixelsOf(texture._fullbright).data[0], GLOW[0], "the glow's");
    });
  }
});

Deno.test("an image takes the sizes its model loaded with, as the 8-bit texture did", async () => {
  await withSizes(1, 0, async () => {
    const { base, map } = mapWithTextures(["__set"]);
    Object.assign(map.textures[0], {
      width: 16,
      height: 16,
      pixels: new Uint8Array(16 * 16).fill(15),
    });
    addFiles([["textures/" + base + "/__set.tga", tga(32, 32, RED)]]);
    const mod = loadMap(base, map);
    const texture = shown(textureNamed(mod, "__set").glTexture);
    assertEqual(sizeOf(texture), "8x8", "8-bit, under gl_picmip 1");
    gl_picmip.value = 0; // set during play, before the image arrives
    await upload.glWaitExternalTextures();
    assertEqual(sizeOf(texture), "16x16", "still gl_picmip 1");
  });
});

Deno.test("a shrunk image's file is not kept either", async () => {
  for (const picmip of [1, 0]) {
    await withSizes(picmip, 0, async () => {
      const name = "__let" + picmip;
      const file = "textures/" + name + ".tga";
      const reads = addLazyFiles([[file, tga(4, 4, BLUE)]]);
      const load = async () => {
        const { base, map } = mapWithTextures([name, name]);
        const mod = loadMap(base, map);
        await upload.glWaitExternalTextures();
        for (const t of mod.textures ?? []) {
          if (t?.name === name) {
            assertEqual(pixelsOf(shown(t.glTexture)).data[2], 255, "installed");
          }
        }
        return pixelsOf(shown(textureNamed(mod, name).glTexture)).data;
      };
      const pixels = await load();
      assertEqual(reads.length, 1, "one read for both textures");
      assertEqual(comFindFile(file) === null, picmip === 1, "let go");
      const again = await load();
      assertEqual(again === pixels, picmip === 1, "full-size pixels not kept");
      assertEqual(reads.length, 1, "either way, not read again");
      // a map change before the image arrives
      const { base, map } = mapWithTextures([name]);
      const mod = loadMap(base, map);
      glModelUploader.disposeTexture(textureNamed(mod, name).glTexture);
      await upload.glWaitExternalTextures();
      assertEqual(comFindFile(file) === null, picmip === 1, "dropped, let go");
    });
  }
});

// What each load asks the pak for, the world built before the images arrive as
// in a game. A restart is modClearAll, then the same map again.
Deno.test("a restart reads no shrunk image again, and another map or size lets them go", async () => {
  await withWorlds(async () => {
    const files = ["a", "a_glow", "b"].map((n) => `textures/__keep_${n}.tga`);
    const reads = addLazyFiles(files.map((f) => [f, tga(8, 8, GLOW)]));
    const maps = { a: wallMap(["__keep_a"]), b: wallMap(["__keep_b"]) };
    const play = async (name: keyof typeof maps) => {
      reads.length = 0;
      reads.heads.length = 0;
      model_mod.modClearAll();
      const mod = loadMap(maps[name].base, maps[name].map);
      buildWorld(mod);
      await upload.glWaitExternalTextures();
      for (const file of files) {
        assertEqual(comFindFile(file), null, file + " let go");
      }
      const texture = shown(textureNamed(mod, "__keep_" + name).glTexture);
      return {
        read: reads.length,
        heads: reads.heads.length,
        size: sizeOf(texture),
        pixels: pixelsOf(texture).data,
        glow: texture._fullbright !== undefined ?
          pixelsOf(texture._fullbright).data :
          undefined,
      };
    };

    await withSizes(1, 0, async () => {
      const first = await play("a");
      assertEqual(first.read, 2, "the first load, with the glow");
      for (let i = 0; i < 3; i++) {
        const again = await play("a");
        assertEqual(again.read, 0, "a restart");
        assertEqual(again.heads, 0, "not even their headers");
        assertEqual(again.size, "4x4", "the shrunk image");
        assertEqual(again.pixels, first.pixels, "shared, not a copy");
        assertEqual(again.glow, first.glow, "the glow's too");
      }
    });
    await withSizes(2, 0, async () => {
      const other = await play("a");
      assertEqual(other.read, 2, "another size");
      assertEqual(other.size, "2x2", "the new size");
      assertEqual((await play("a")).read, 0, "a restart at it");
    });
    await withSizes(1, 0, async () => {
      assertEqual((await play("a")).read, 2, "the first size wasn't kept");
      assertEqual((await play("b")).read, 1, "another map");
      assertEqual((await play("b")).read, 0, "its restart");
      assertEqual((await play("a")).read, 2, "nor was the first map's");
    });
  });
});

Deno.test("a restart that waits for the sizes, as the client does, builds no array over a kept image", async () => {
  await withWorlds(async () => {
    const file = "textures/__kept.tga";
    addLazyFiles([[file, tga(8, 8, BLUE)]]);
    const { base, map } = wallMap(["__kept"]);
    await withSizes(1, 0, async () => {
      const play = async () => {
        model_mod.modClearAll();
        const mod = loadMap(base, map);
        await upload.glExternalSizesReady();
        await upload.glWaitExternalTextures();
        buildWorld(mod);
        return shown(textureNamed(mod, "__kept").glTexture);
      };
      await play();
      const again = await play(); // the kept image is in place at the build
      const array = _allGameTextures.find((t) => t.name === "world_4x4");
      assertEqual(array instanceof THREE.DataArrayTexture, true, "in an array");
      assertEqual(pixelsOf(array).data[2], 255, "its blue in the layer");
      assertEqual(
        pixelsOf(again).data.buffer === pixelsOf(array).data.buffer,
        false,
        "the kept image's pixels are its own",
      );
    });
  });
});

Deno.test("a restart while an image's body downloads reads its header, not waits for the body", async () => {
  await withWorlds(async () => {
    const file = "textures/__slow.tga";
    const reads = addLazyFiles([[file, tga(8, 8, BLUE)]], [], [file]);
    const { base, map } = wallMap(["__slow"]);
    await withSizes(1, 0, async () => {
      const play = async () => {
        model_mod.modClearAll();
        reads.heads.length = 0;
        const mod = loadMap(base, map);
        const t0 = performance.now();
        await upload.glExternalSizesReady();
        return {
          ms: performance.now() - t0,
          size: shown(textureNamed(mod, "__slow").glTexture)._extSize,
        };
      };
      await play(); // the body never arrives
      const { ms, size } = await play();
      assertEqual(reads.heads.length, 1, "its header read");
      assertEqual(ms < 1000, true, "without waiting for the body: " + ms);
      assertEqual(size?.width, 4, "its size, shrunk");
      for (const release of reads.release) release();
      await upload.glWaitExternalTextures();
    });
  });
});

Deno.test("cancelling the size wait ends it, and the next map's textures start a round of their own", async () => {
  await withWorlds(async () => {
    const stalled = "textures/__cancel.tga";
    addLazyFiles([[stalled, tga(4, 2, RED)]], [stalled]);
    const first = wallMap(["__cancel"]);
    loadMap(first.base, first.map);
    // the file is looked up by name in textures/
    const sizes = upload.glExternalSizesReady();
    assertEqual(sizes !== null, true, "waiting");
    upload.glCancelExternalSizes();
    assertEqual(upload.glExternalSizesReady(), null, "ended");
    await sizes; // resolved

    const ok = "textures/__after.tga";
    addLazyFiles([[ok, tga(4, 2, BLUE)]]);
    const next = wallMap(["__after"]);
    const mod = loadMap(next.base, next.map);
    const t0 = performance.now();
    await upload.glExternalSizesReady();
    assertEqual(performance.now() - t0 < 1000, true, "a round of its own");
    assertEqual(
      shown(textureNamed(mod, "__after").glTexture)._extSize?.width,
      4,
      "its size read",
    );
    await upload.glWaitExternalTextures();
  });
});

Deno.test("a restart while the images are on their way doesn't ask for them twice", async () => {
  const reads = addLazyFiles([["textures/__twice.tga", tga(8, 8, BLUE)]]);
  const { base, map } = mapWithTextures(["__twice"]);
  await withSizes(1, 0, async () => {
    loadMap(base, map);
    model_mod.modClearAll();
    const mod = loadMap(base, map);
    await upload.glWaitExternalTextures();
    assertEqual(reads.length, 1, "one read");
    const texture = shown(textureNamed(mod, "__twice").glTexture);
    assertEqual(sizeOf(texture), "4x4", "installed on the second load");
  });
});

Deno.test("an image let go while another texture waits for it is fetched again", async () => {
  const name = "textures/__race.tga";
  const reads = addLazyFiles([[name, tga(2, 2, BLUE)]]);
  await comEnsureFile(name);
  const loading = imageLoadExternal(name); // its bytes are there already
  comReleaseFile(name);
  const image = await loading;
  assertEqual(image?.data[2], 255, "loaded");
  assertEqual(reads.length, 2, "fetched twice");
});

Deno.test("an image arriving after its model was freed is dropped", async () => {
  const { base, map } = mapWithTextures(["__freed"]);
  addFiles([["textures/__freed.tga", tga(2, 2, RED)]]);
  const mod = loadMap(base, map);
  const handle = textureNamed(mod, "__freed").glTexture;
  const texture = shown(handle);
  const image = texture.image;
  glModelUploader.disposeTexture(handle); // as modClearAll does
  await upload.glWaitExternalTextures();
  assertEqual(texture.image, image, "not installed");
  assertEqual(rTexture(handle), null, "the handle stays freed");
});

// A one-frame, one-triangle MDL with a single 8x8 skin (as in
// alias_skin_test.ts)
function buildMdl(skin: Uint8Array): Uint8Array {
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

function loadMdl(name: string, skin: Uint8Array): AliasHdr {
  addFiles([[name, buildMdl(skin)]]);
  const oldFullbright = vid.fullbright;
  try {
    vid.fullbright = 224;
    return aliasOf(model_mod.modExtradata(model_mod.modForName(name, true)));
  } finally {
    vid.fullbright = oldFullbright;
  }
}

// What the world's walls draw: the batches' materials, not the source textures.

// mapWithTextures, lit, its second face on the second texture if it has two
function wallMap(names: string[]): { base: string; map: MapFixture } {
  const m = mapWithTextures(names);
  m.map.lighting = new Uint8Array(256).fill(100);
  for (const face of m.map.faces) face.lightofs = 0;
  if (names.length > 1) m.map.faces[1].texinfo = 1;
  return m;
}

// Builds mod's world batches as a map load does
function buildWorld(mod: Model): void {
  cl.worldmodel = mod;
  cl.modelPrecache.fill(null);
  cl.modelPrecache[1] = mod;
  TR_BuildLightmaps();
}

async function withWorlds(fn: () => Promise<void>): Promise<void> {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  try {
    await fn();
  } finally {
    cl.worldmodel = oldWorldmodel;
    for (let i = 0; i < oldModels.length; i++) {
      cl.modelPrecache[i] = oldModels[i];
    }
    TR_BuildLightmaps();
  }
}

// The batch of texture name's own, and the merged ones (world_arrays.ts)
function wallBatch(name: string) {
  return worldBatchedMeshes.find((b) => b.name.startsWith(`world_${name}_lm`));
}

function wallMaterial(name: string): WorldNodeMaterial {
  const material = wallBatch(name)?.material;
  if (material === undefined || !isWorldMaterial(material)) {
    throw new Error(name + ": no batch of its own");
  }
  return material;
}

function isWorldMaterial(m: THREE.Material): m is WorldNodeMaterial {
  return m instanceof THREE.MeshBasicNodeMaterial &&
    m.userData.quakeKind === "world";
}

function mergedBatches() {
  return worldBatchedMeshes.filter((b) => /^world_\d+x\d+_c/.test(b.name));
}

Deno.test("a wall draws its replacement image, whether it arrives before or after the world is built", async () => {
  await withWorlds(async () => {
    for (const early of [true, false]) {
      const { base, map } = wallMap(["__brick", "__rest"]);
      addFiles([
        ["textures/" + base + "/__brick.tga", tga(4, 2, RED)],
        ["textures/" + base + "/__brick_glow.tga", tga(2, 2, GLOW)],
      ]);
      const mod = loadMap(base, map);
      if (early) await upload.glWaitExternalTextures();
      buildWorld(mod);
      const material = wallMaterial("__brick");
      const version = material.version;
      await upload.glWaitExternalTextures();

      const { diffuse, fullbright: glow } = gl_materials
        .glBindWorldMaterial(material);
      assertEqual(
        pixelsOf(diffuse).width,
        4,
        "the image's size, early " + early,
      );
      assertEqual(pixelsOf(diffuse).data[0], 255, "the image's red");
      assertEqual(pixelsOf(glow).width, 2, "its glow, in a size of its own");
      assertEqual(pixelsOf(glow).data[0], GLOW[0], "the glow's red");
      assertEqual(material.version, version, "no recompile");
      assertExists(glow);
      assertEqual(_allGameTextures.includes(diffuse), true, "gl_texturemode");
      assertEqual(_allGameTextures.includes(glow), true, "and its glow");

      assertEqual(mergedBatches().length > 0, true, "the rest stay merged");
      assertEqual(wallBatch("__rest"), undefined, "with no batch of its own");
    }
  });
});

Deno.test("a replacement whose size is read before the world is built shares an array, and its image arrives in it", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["__brick", "__rest"]);
    addFiles([
      ["textures/" + base + "/__brick.tga", tga(4, 2, RED)],
      ["textures/" + base + "/__brick_glow.tga", tga(4, 2, GLOW)],
    ]);
    const mod = loadMap(base, map);
    const brick = shown(textureNamed(mod, "__brick").glTexture);
    const sizes = upload.glExternalSizesReady();
    assertEqual(sizes !== null, true, "the client waits for the headers");
    await sizes;
    assertEqual(upload.glExternalSizesReady(), null, "and not twice");
    assertEqual(
      JSON.stringify(brick._extSize),
      '{"width":4,"height":2,"glow":true}',
      "the size, shrunk",
    );

    buildWorld(mod);
    assertEqual(wallBatch("__brick"), undefined, "no batch of its own");
    const array = _allGameTextures.find((t) => t.name === "world_4x2");
    assertEqual(
      array instanceof THREE.DataArrayTexture,
      true,
      "an array of its size",
    );

    await upload.glWaitExternalTextures();
    assertEqual(
      pixelsOf(brick).data.buffer,
      pixelsOf(array).data.buffer,
      "a layer",
    );
    assertEqual(
      Array.from(pixelsOf(brick).data.subarray(0, 4)).join(),
      "255,0,0,255",
    );
    const glow = _allGameTextures.find((t) =>
      t.name === "world_4x2_fullbright"
    );
    assertEqual(
      Array.from(pixelsOf(glow).data).includes(200),
      true,
      "glow arrived",
    );
  });
});

Deno.test("a size read that never answers holds the level for SIZE_WAIT_MS, then its texture keeps a batch of its own", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["__stall", "__ok"]);
    const reads = addLazyFiles([
      ["textures/" + base + "/__stall.tga", tga(4, 2, RED)],
      ["textures/" + base + "/__ok.tga", tga(4, 2, BLUE)],
    ], ["textures/" + base + "/__stall.tga"]);
    const mod = loadMap(base, map);
    const started = performance.now();
    const sizes = upload.glExternalSizesReady();
    assertEqual(sizes !== null, true, "the client waits");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assertEqual(reads.length, 0, "no image is fetched meanwhile");
    await sizes;
    const waited = performance.now() - started;
    assertEqual(
      waited >= upload.SIZE_WAIT_MS - 50 && waited < upload.SIZE_WAIT_MS + 1500,
      true,
      "the wait ends at its limit: " + waited,
    );
    assertEqual(upload.glExternalSizesReady(), null, "and not again");
    assertEqual(textureNamed(mod, "__stall") !== undefined, true);
    const stall = shown(textureNamed(mod, "__stall").glTexture);
    const ok = shown(textureNamed(mod, "__ok").glTexture);
    assertEqual(stall._extSize, null, "its size unknown");
    assertEqual(ok._extSize?.width, 4, "the other's known");

    buildWorld(mod);
    assertEqual(wallBatch("__stall") !== undefined, true, "a batch of its own");
    assertEqual(wallBatch("__ok"), undefined, "the other in an array");
    await upload.glWaitExternalTextures();
    assertEqual(reads.length, 2, "both images fetched after the wait");
    assertEqual(
      pixelsOf(stall).data[0],
      255,
      "the stalled one's image arrived",
    );

    // the next map doesn't wait on what stalled
    const next = wallMap(["__ok2"]);
    addLazyFiles([["textures/" + next.base + "/__ok2.tga", tga(4, 2, BLUE)]]);
    const mod2 = loadMap(next.base, next.map);
    const t0 = performance.now();
    await upload.glExternalSizesReady();
    assertEqual(performance.now() - t0 < 1000, true, "the next map's wait");
    assertEqual(
      shown(textureNamed(mod2, "__ok2").glTexture)._extSize?.width,
      4,
      "its size read",
    );
    await upload.glWaitExternalTextures();
  });
});

Deno.test("an image that can't be decoded leaves the 8-bit texture, fullbrights and all, in the array", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["__broken"]);
    // the header says 32x32, the pixels are missing
    addFiles([[
      "textures/" + base + "/__broken.tga",
      tga(32, 32, RED).subarray(0, 30),
    ]]);
    const oldFullbright = vid.fullbright;
    let mod;
    try {
      vid.fullbright = 0; // every texel counts as fullbright
      addFiles([["maps/" + base + ".bsp", writeMap(false, map)]]);
      mod = model_mod.modForName("maps/" + base + ".bsp", true);
    } finally {
      vid.fullbright = oldFullbright;
    }
    await upload.glExternalSizesReady();
    buildWorld(mod);
    const fullbright = _allGameTextures.find((t) =>
      t.name === "world_32x32_fullbright"
    );
    assertEqual(
      fullbright !== undefined,
      true,
      "in the 32x32 arrays: " +
        _allGameTextures.filter((t) => t.name.startsWith("world_")).map((t) =>
          t.name
        ).join(),
    );
    const lit = (data: Pixels["data"]) => Array.from(data).some((v) => v !== 0);
    assertEqual(lit(pixelsOf(fullbright).data), true, "with the fullbrights");
    await upload.glWaitExternalTextures();
    assertEqual(
      lit(pixelsOf(fullbright).data),
      true,
      "which a failed decode keeps",
    );
    assertEqual(wallBatch("__broken"), undefined, "no batch of its own");
  });
});

Deno.test("a fence's replacement image keeps the alpha test", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["{__bars"]);
    const pixels = new Uint8Array(16 * 16).fill(15);
    pixels[0] = 255; // transparent
    Object.assign(map.textures[0], { width: 16, height: 16, pixels });
    addFiles([["textures/" + base + "/{__bars.tga", tga(4, 4, [9, 8, 7, 0])]]);
    buildWorld(loadMap(base, map));
    await upload.glWaitExternalTextures();
    const material = wallMaterial("{__bars");
    assertEqual(material.alphaTest, world_meshes.FENCE_ALPHATEST, "alphaTest");
    assertEqual(
      pixelsOf(gl_materials.glWorldMaterialDiffuse(material)).data[3],
      0,
      "the image's alpha",
    );
  });
});

Deno.test("gl_picmip keeps a fence image's see-through colour off its bars", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["{__rail"]);
    const pixels = new Uint8Array(16 * 16).fill(15);
    pixels[0] = 255; // transparent, and not a texel gl_picmip 1 keeps
    Object.assign(map.textures[0], { width: 16, height: 16, pixels });
    const image = tga(4, 4, GREEN);
    // every second column see-through pink
    for (let i = 0; i < 16; i += 2) image.set([255, 0, 255, 0], 18 + i * 4);
    addFiles([["textures/" + base + "/{__rail.tga", image]]);
    await withSizes(1, 0, async () => {
      const mod = loadMap(base, map);
      await upload.glWaitExternalTextures();
      const texture = shown(textureNamed(mod, "{__rail").glTexture);
      assertEqual(
        Array.from(pixelsOf(texture).data.subarray(0, 4)).join(),
        "0,255,0,127",
        "green only",
      );
      buildWorld(mod);
      // its size is known by now, so it is in an array
      assertEqual(wallBatch("{__rail"), undefined, "in an array");
      const fence = mergedBatches().find((b) => b.material.alphaTest > 0);
      assertEqual(
        fence?.material.alphaTest,
        world_meshes.FENCE_ALPHATEST,
        "still alpha-tested",
      );
    });
  });
});

Deno.test("an animated wall draws the frames that have an image and the ones that don't", async () => {
  await withWorlds(async () => {
    const { base, map } = wallMap(["+0__slip", "+1__slip"]);
    addFiles([
      ["textures/" + base + "/+1__slip.tga", tga(4, 4, GREEN)],
      ["textures/" + base + "/+1__slip_luma.tga", tga(2, 2, GLOW)],
    ]);
    const mod = loadMap(base, map);
    buildWorld(mod);
    await upload.glWaitExternalTextures();
    const material = wallMaterial("+0__slip");
    const frames = threeTables.materials.texture;
    const m = frames.indexOf(textureNamed(mod, "+0__slip").glTexture);
    frames[m] = textureNamed(mod, "+1__slip").glTexture;
    world_meshes.rUpdateWorldTextureAnimations();
    let bound = gl_materials.glBindWorldMaterial(material);
    assertEqual(pixelsOf(bound.diffuse).width, 4, "the image");
    assertEqual(pixelsOf(bound.fullbright).width, 2, "its _luma");
    assertEqual(bound.hasFullbright, 1, "lit by it");
    frames[m] = textureNamed(mod, "+0__slip").glTexture;
    world_meshes.rUpdateWorldTextureAnimations();
    bound = gl_materials.glBindWorldMaterial(material);
    assertEqual(pixelsOf(bound.diffuse).width, 16, "the 8-bit frame");
    assertEqual(bound.hasFullbright, 0, "with no glow");
  });
});

Deno.test("an image that arrives after a map change touches nothing on the new map", async () => {
  await withWorlds(async () => {
    const first = wallMap(["__late"]);
    addLazyFiles([
      ["textures/" + first.base + "/__late.tga", tga(4, 4, RED)],
    ]);
    const second = wallMap(["__late"]); // the same name, no image
    buildWorld(loadMap(first.base, first.map));
    const old = gl_materials.glWorldMaterialDiffuse(
      wallMaterial("__late"),
    );
    assertExists(old);
    model_mod.modClearAll();
    buildWorld(loadMap(second.base, second.map));
    const registered = _allGameTextures.length;
    assertEqual(wallBatch("__late"), undefined, "in the new map's array");
    const array = mergedBatches()[0].material;
    const version = array.version;
    const before = old.image;
    await upload.glWaitExternalTextures();
    assertEqual(old.image, before, "the freed texture is left alone");
    assertEqual(array.version, version, "the new map's material too");
    assertEqual(_allGameTextures.length, registered, "nothing registered");
    assertEqual(_allGameTextures.includes(old), false, "the old one let go");
  });
});

Deno.test("an alias skin is replaced by <model>_<skin> (QSS), its glow image's colour", async () => {
  const name = "progs/__ext_" + (serial++) + ".mdl";
  const skin = new Uint8Array(64).fill(15);
  skin[9] = 250; // a fullbright texel
  addFiles([
    [name + "_0.tga", tga(4, 4, RED)],
    [name + "_0_luma.tga", tga(4, 4, [100, 40, 200, 255])],
  ]);
  const hdr = loadMdl(name, skin);
  const texture = shown(hdr.glTextureNum[0][0]);
  const mask = texture._fullbright;
  if (mask === undefined) throw new Error("no fullbright mask");

  await upload.glWaitExternalTextures();
  assertEqual(pixelsOf(texture).width, 4, "skin replaced");
  assertEqual(shown(hdr.glTextureNum[0][3]), texture, "every frame slot");
  assertEqual(texture._fullbright, mask, "the same mask object");
  assertEqual(pixelsOf(mask).width, 4, "the _luma image");
  assertEqual(pixelsOf(mask).data[3], 0, "alpha 0: the shader adds the colour");
  assertEqual(
    Array.from(pixelsOf(mask).data.subarray(0, 3)).join(),
    "100,40,200",
    "the glow's own colour",
  );
});

Deno.test("gl_picmip shrinks an alias skin's image and its mask", async () => {
  const name = "progs/__ext_" + (serial++) + ".mdl";
  const skin = new Uint8Array(64).fill(15);
  skin[9] = 250;
  addFiles([
    [name + "_0.tga", tga(8, 8, RED)],
    [name + "_0_luma.tga", tga(4, 4, [100, 40, 200, 255])],
  ]);
  await withSizes(1, 0, async () => {
    const texture = shown(loadMdl(name, skin).glTextureNum[0][0]);
    await upload.glWaitExternalTextures();
    assertEqual(sizeOf(texture), "4x4", "skin");
    assertEqual(sizeOf(texture._fullbright), "2x2", "mask");
    assertEqual(
      pixelsOf(texture._fullbright).data[0],
      100,
      "the glow's colour",
    );
  });
});

Deno.test("gl_picmip keeps an alias skin's see-through colour off the rest", async () => {
  const image = tga(4, 4, GREEN);
  for (let i = 0; i < 16; i += 2) image.set([255, 0, 255, 0], 18 + i * 4);
  addFiles([["progs/__seethru.mdl_0.tga", image]]);
  await withSizes(1, 0, async () => {
    const skin = new Uint8Array(64).fill(15);
    const { glTextureNum } = loadMdl("progs/__seethru.mdl", skin);
    const texture = shown(glTextureNum[0][0]);
    await upload.glWaitExternalTextures();
    assertEqual(
      Array.from(pixelsOf(texture).data.subarray(0, 4)).join(),
      "0,255,0,127",
      "green only",
    );
  });
});

Deno.test("an alias skin without a glow image loses its 8-bit fullbrights", async () => {
  const name = "progs/__ext_" + (serial++) + ".mdl";
  const skin = new Uint8Array(64).fill(15);
  skin[9] = 250;
  addFiles([[name + "_0.tga", tga(4, 4, RED)]]);
  const texture = shown(loadMdl(name, skin).glTextureNum[0][0]);

  await upload.glWaitExternalTextures();
  assertEqual(pixelsOf(texture._fullbright).width, 1, "blank mask");
  assertEqual(pixelsOf(texture._fullbright).data[3], 0, "transparent");
});

Deno.test("Image_LoadTGA decodes types 1, 2, 3, and 10 and rejects zero dimensions", () => {
  // Zero-dimension guards
  const zeroW = new Uint8Array(18);
  zeroW[2] = 2;
  zeroW[14] = 2;
  zeroW[16] = 24;
  assertEqual(imageLoadTGA(zeroW, "zero_w.tga"), null, "width === 0 rejected");

  const zeroH = new Uint8Array(18);
  zeroH[2] = 2;
  zeroH[12] = 2;
  zeroH[16] = 24;
  assertEqual(
    imageLoadTGA(zeroH, "zero_h.tga"),
    null,
    "height === 0 rejected",
  );

  // Type 1: paletted (requires colormap_type === 1)
  const badPal = new Uint8Array(18 + 6 + 2);
  badPal[1] = 0; // wrong colormap_type
  badPal[2] = 1;
  badPal[5] = 2;
  badPal[7] = 24;
  badPal[12] = 2;
  badPal[14] = 1;
  badPal[16] = 8;
  assertEqual(
    imageLoadTGA(badPal, "bad_pal.tga"),
    null,
    "type 1 requires colormap_type === 1",
  );

  const pal = new Uint8Array(18 + 2 * 3 + 2);
  pal[1] = 1; // colormap_type
  pal[2] = 1; // paletted
  pal[5] = 2; // colormap_length = 2
  pal[7] = 24; // colormap_size = 24
  pal[12] = 2; // width
  pal[14] = 1; // height
  pal[16] = 8; // pixel_size
  pal[17] = 0x20; // top-down
  // Palette BGR entries: [0] = red (0, 0, 255), [1] = green (0, 255, 0)
  pal.set([0, 0, 255, 0, 255, 0], 18);
  // Pixel indices: 0, 1
  pal.set([0, 1], 18 + 6);
  const img1 = imageLoadTGA(pal, "pal.tga");
  assertEqual(img1 !== null, true, "type 1 decoded");
  assertEqual(img1?.width, 2, "type 1 width");
  assertEqual(img1?.height, 1, "type 1 height");
  assertJson(
    [...img1?.data ?? []],
    [255, 0, 0, 255, 0, 255, 0, 255],
    "type 1 RGBA",
  );

  // Type 2: uncompressed 24-bit bottom-up (2 rows x 1 col)
  const rgb24 = new Uint8Array(18 + 2 * 3);
  rgb24[2] = 2;
  rgb24[12] = 1;
  rgb24[14] = 2;
  rgb24[16] = 24;
  rgb24[17] = 0; // bottom-up
  // Bottom row: blue (255, 0, 0 BGR), Top row: red (0, 0, 255 BGR)
  rgb24.set([255, 0, 0, 0, 0, 255], 18);
  const img2 = imageLoadTGA(rgb24, "rgb24.tga");
  assertEqual(img2 !== null, true, "type 2 decoded");
  assertJson(
    [...img2?.data ?? []],
    [255, 0, 0, 255, 0, 0, 255, 255],
    "type 2 flipped to top-down RGBA",
  );

  // Type 3: uncompressed 8-bit grayscale
  const gray = new Uint8Array(18 + 2);
  gray[2] = 3;
  gray[12] = 2;
  gray[14] = 1;
  gray[16] = 8;
  gray[17] = 0x20;
  gray.set([42, 200], 18);
  const img3 = imageLoadTGA(gray, "gray.tga");
  assertEqual(img3 !== null, true, "type 3 decoded");
  assertJson(
    [...img3?.data ?? []],
    [42, 42, 42, 255, 200, 200, 200, 255],
    "type 3 grayscale RGBA",
  );

  // Type 10: RLE 32-bit top-down (2x2: run of 3 red pixels + 1 raw blue pixel)
  const rle = new Uint8Array(18 + (1 + 4) + (1 + 4));
  rle[2] = 10;
  rle[12] = 2;
  rle[14] = 2;
  rle[16] = 32;
  rle[17] = 0x28;
  // RLE packet: 0x80 | (3 - 1) = 0x82, BGRA = [10, 20, 30, 128]
  rle.set([0x82, 10, 20, 30, 128], 18);
  // Raw packet: 1 - 1 = 0x00, BGRA = [255, 0, 0, 255]
  rle.set([0x00, 255, 0, 0, 255], 18 + 5);
  const img10 = imageLoadTGA(rle, "rle.tga");
  assertEqual(img10 !== null, true, "type 10 decoded");
  assertJson(
    [...img10?.data ?? []],
    [
      30,
      20,
      10,
      128,
      30,
      20,
      10,
      128,
      30,
      20,
      10,
      128,
      0,
      0,
      255,
      255,
    ],
    "type 10 RLE spanning rows",
  );
});

Deno.test("Image_LoadExternal supports an injectable ImageDecoderFn for png and jpg", async () => {
  const pngPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const jpgPayload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  addFiles([
    ["textures/__inj_a.png", pngPayload],
    ["textures/__inj_b.jpg", jpgPayload],
  ]);

  const calls: { len: number; mimeType: string; filename: string }[] = [];
  const fakeDecoder: ImageDecoderFn = (buf, mimeType, filename) => {
    calls.push({ len: buf.byteLength, mimeType, filename });
    return Promise.resolve({
      data: new Uint8Array([1, 2, 3, 255]),
      width: 1,
      height: 1,
    });
  };

  const png = await imageLoadExternal("textures/__inj_a.png", fakeDecoder);
  const jpg = await imageLoadExternal("textures/__inj_b.jpg", fakeDecoder);

  assertEqual(png !== null && png.data[0] === 1, true, "png decoded");
  assertEqual(jpg !== null && jpg.data[2] === 3, true, "jpg decoded");
  assertEqual(calls.length, 2, "decoder invoked twice");
  assertEqual(calls[0].mimeType, "image/png", "png mime");
  assertEqual(calls[0].len, 4, "png length");
  assertEqual(calls[1].mimeType, "image/jpeg", "jpg mime");
  assertEqual(calls[1].filename, "textures/__inj_b.jpg", "jpg filename");
});

Deno.test("TexMgr_AlphaEdgeFix replaces transparent fringe RGB with opaque neighbour", () => {
  // 2x1: left texel transparent with pink fringe, right texel opaque green
  const a = new Uint8Array([255, 0, 255, 0, 20, 200, 40, 255]);
  texmgrAlphaEdgeFix(a, 2, 1);

  assertJson(Array.from(a), [20, 200, 40, 0, 20, 200, 40, 255], "image.ts");
});

// A 3 x 2 PCX: an odd width, so each line ends in a padding byte
function pcx() {
  const lines = [
    // a run of two of colour 1, colour 2 (itself >= 0xc0 would need a run), pad
    0xc2,
    1,
    2,
    0,
    // colour 200 as a run of one, then a run of two, then pad
    0xc1,
    200,
    0xc2,
    2,
    0,
  ];
  const bytes = new Uint8Array(128 + lines.length + 768);
  bytes.set([0x0a, 5, 1, 8]);
  bytes[8] = 2; // xmax
  bytes[10] = 1; // ymax
  bytes[65] = 1; // planes
  bytes[66] = 4; // bytes per line
  bytes.set(lines, 128);
  const palette = 128 + lines.length;
  bytes.set(RED.slice(0, 3), palette + 1 * 3);
  bytes.set(GREEN.slice(0, 3), palette + 2 * 3);
  bytes.set(BLUE.slice(0, 3), palette + 200 * 3);
  return bytes;
}

Deno.test("Image_LoadPCX reads runs, padded lines and the end palette", () => {
  const image = imageLoadPCX(pcx(), "a.pcx");
  assertEqual(image?.width, 3, "width");
  assertEqual(image?.height, 2, "height");
  assertJson(
    [...image?.data ?? []],
    [RED, RED, GREEN, BLUE, GREEN, GREEN].flat(),
    "texels",
  );
});

Deno.test("Image_LoadPCX refuses a bad header or an impossible size", () => {
  const version = pcx();
  version[1] = 3;
  assertEqual(imageLoadPCX(version), null, "version");
  const huge = pcx();
  huge.set([0xff, 0xff, 0xff, 0xff], 8);
  assertEqual(imageLoadPCX(huge), null, "size");
  const lines = pcx();
  lines.set([0xff, 0xff], 66);
  lines.set([0xff, 0xff], 10);
  assertEqual(imageLoadPCX(lines), null, "line length");
  assertEqual(imageLoadPCX(new Uint8Array(100)), null, "short");
});

Deno.test("a .pcx and a .jpeg are found, in each caller's order", async () => {
  addFiles([
    ["textures/__more_a.pcx", pcx()],
    ["textures/__more_b.jpeg", new Uint8Array(4)],
    ["textures/__more_b.pcx", pcx()],
    ["textures/__more_c.png", new Uint8Array(4)],
    ["textures/__more_c.tga", new Uint8Array(4)],
  ]);
  const found = (name: string, order?: readonly string[]) =>
    imageFindExternal("textures/" + name, order);
  assertEqual(found("__more_a"), "textures/__more_a.pcx", "pcx");
  assertEqual(found("__more_b"), "textures/__more_b.jpeg", "jpeg before pcx");
  assertEqual(
    found("__more_c", QSS_IMAGE_EXTENSIONS),
    "textures/__more_c.tga",
    "Quakespasm-Spiked takes tga before png",
  );
  const image = await imageLoadExternal("textures/__more_a.pcx");
  assertEqual(image?.width, 3, "decoded without the browser");
});
