// The front-end half of the model uploader (src/render/frontend/model_upload.ts):
// what it asks SceneResources for, and which model owns the handle.

import { assertEquals, assertThrows } from "@std/assert";
import {
  glModelUploader,
  modelUploadBind,
  uploadOwn,
  uploadSpriteRGBA,
  uploadTexture,
} from "../../../src/render/frontend/model_upload.ts";
import { d8to24table } from "../../../src/platform/vid_state.ts";
import { BSPVERSION_QUAKE64 } from "../../../src/sim/model/bspfile.ts";
import { Model, Texture } from "../../../src/sim/model/types.ts";
import { modelState } from "../../../src/sim/model/model_state.ts";
import type {
  PalettedDesc,
  SceneResources,
  TextureDesc,
} from "../../../src/platform/ports/scene_port.ts";

function fakeResources(): {
  resources: SceneResources;
  rgba: TextureDesc[];
  paletted: PalettedDesc[];
  calls: unknown[][];
} {
  const rgba: TextureDesc[] = [];
  const paletted: PalettedDesc[] = [];
  const calls: unknown[][] = [];
  const resources: SceneResources = {
    createTexture: (desc) => (rgba.push(desc), 100 + rgba.length),
    createPalettedTexture: (
      desc,
    ) => (paletted.push(desc), 200 + paletted.length),
    replaceTexture: () => {},
    loadExternalTexture: (...args) =>
      void calls.push(["loadExternalTexture", ...args]),
    loadExternalSkin: (...args) =>
      void calls.push(["loadExternalSkin", ...args]),
    createCubeTexture: () => -1,
    disposeTexture: (...args) => void calls.push(["disposeTexture", ...args]),
    setSkyLayers: (...args) => void calls.push(["setSkyLayers", ...args]),
    setSkyBox: () => {},
    textureModeChanged: () => {},
    createAliasMesh: () => -1,
    disposeMesh: () => {},
    loadWorld: () => {},
    loadBrushModel: () => {},
    clearWorld: () => {},
  };
  return { resources, rgba, paletted, calls };
}

function withLoadmodel<T>(mod: Model | null, fn: () => T): T {
  const prev = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    return fn();
  } finally {
    modelState.loadmodel = prev;
  }
}

Deno.test("a paletted load passes its flags through and the loading model owns it", () => {
  const { resources, paletted } = fakeResources();
  const mod = new Model();
  const pixels = new Uint8Array(4 * 2);
  const handle = withLoadmodel(
    mod,
    () =>
      uploadTexture(
        resources,
        "t",
        4,
        2,
        pixels,
        true,
        false,
        true,
        false,
        true,
      ),
  );
  assertEquals(handle, 201);
  assertEquals(paletted, [{
    name: "t",
    width: 4,
    height: 2,
    pixels,
    mipmap: true,
    alpha: false,
    splitFullbright: true,
    keepBase: false,
    fence: true,
  }]);
  assertEquals([...mod._textures], [201]);
});

Deno.test("a sprite frame is copied to its size, edge-fixed and mipmapped", () => {
  const { resources, rgba } = fakeResources();
  const mod = new Model();
  // 2x1: an opaque red texel, a transparent black one, and 4 bytes past the frame
  const data = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0, 9, 9, 9, 9]);
  const before = data.slice();
  const handle = withLoadmodel(
    mod,
    () => uploadSpriteRGBA(resources, "s", 2, 1, data),
  );
  assertEquals(handle, 101);
  assertEquals(rgba.length, 1);
  const desc = rgba[0];
  assertEquals([desc.name, desc.width, desc.height, desc.mipmap], [
    "s",
    2,
    1,
    true,
  ]);
  assertEquals(desc.pixels.length, 8, "the frame's bytes only");
  // TexMgr_AlphaEdgeFix: the transparent texel takes its opaque neighbour's colour
  assertEquals([...desc.pixels.subarray(4)], [255, 0, 0, 0]);
  assertEquals(data, before, "the caller's pixels are not changed");
  assertEquals([...mod._textures], [101]);
});

Deno.test("outside a model load the handle is the caller's", () => {
  const { resources } = fakeResources();
  const handle = withLoadmodel(null, () => uploadOwn(7));
  assertEquals(handle, 7);
  const sprite = withLoadmodel(
    null,
    () => uploadSpriteRGBA(resources, "s", 1, 1, new Uint8Array(4)),
  );
  assertEquals(sprite, 101);
});

/** Runs fn with glModelUploader bound to `resources`, then puts `prev` back. */
async function withBound(
  resources: SceneResources | null,
  fn: () => void,
): Promise<void> {
  // the renderer's modules bind theirs when they load; load them first
  const { threeResources } = await import(
    "../../../src/render/model_upload.ts"
  );
  await import("../../../src/render/three_scene.ts");
  modelUploadBind(resources);
  try {
    fn();
  } finally {
    modelUploadBind(threeResources);
  }
}

Deno.test("the checkerboard is nearest, raw, and no model's", async () => {
  const { resources, rgba } = fakeResources();
  const mod = new Model();
  const fallback = new Texture();
  await withBound(resources, () => {
    withLoadmodel(mod, () => glModelUploader.createFallbackTexture(fallback));
  });
  assertEquals(fallback.glTexture, 101);
  assertEquals(mod._textures.size, 0, "modClearAll must not free it");
  const { pixels, ...desc } = rgba[0];
  assertEquals(desc, {
    name: "",
    width: 16,
    height: 16,
    mipmap: false,
    filter: "nearest",
    raw: true,
  });
  const texel = (x: number, y: number) => [
    ...pixels.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4),
  ];
  assertEquals(texel(0, 0), [0, 0, 0, 255]);
  assertEquals(texel(8, 0), [255, 0, 255, 255]);
  assertEquals(texel(0, 8), [255, 0, 255, 255]);
  assertEquals(texel(15, 15), [0, 0, 0, 255]);
});

/** A sky miptex, its left half index 1 and its right half index 2. */
function skyTexture(width: number, height: number): Texture {
  const tx = new Texture();
  tx.name = "sky1";
  tx.width = width;
  tx.height = height;
  tx.pixels = new Uint8Array(width * height);
  for (let i = 0; i < tx.pixels.length; i++) {
    tx.pixels[i] = i % width < width / 2 ? 1 : 2;
  }
  return tx;
}

Deno.test("a sky's two layers are linear, owned by the model, and given to the sky", async () => {
  const { resources, rgba, calls } = fakeResources();
  const mod = new Model();
  const [front, back] = [d8to24table[1], d8to24table[2]];
  d8to24table[1] = 0xff030201;
  d8to24table[2] = 0xff060504;
  try {
    await withBound(resources, () => {
      withLoadmodel(mod, () => glModelUploader.initSky(skyTexture(256, 128)));
    });
  } finally {
    d8to24table[1] = front;
    d8to24table[2] = back;
  }
  assertEquals(calls, [["setSkyLayers", 101, 102]], "solid, then alpha");
  assertEquals([...mod._textures], [101, 102]);
  for (const { pixels: _, ...desc } of rgba) {
    assertEquals(desc, {
      name: "",
      width: 128,
      height: 128,
      mipmap: false,
      filter: "linear",
    });
  }
  assertEquals([...rgba[0].pixels.subarray(0, 4)], [4, 5, 6, 255], "solid");
  assertEquals([...rgba[1].pixels.subarray(0, 4)], [1, 2, 3, 255], "alpha");
});

Deno.test("a sky too small to split, and a Quake 64 map's sky", async () => {
  const { resources, rgba, calls } = fakeResources();
  const mod = new Model();
  await withBound(resources, () => {
    withLoadmodel(mod, () => {
      glModelUploader.initSky(skyTexture(1, 1));
      assertEquals([rgba.length, calls.length], [0, 0], "no sky");
      mod.bspversion = BSPVERSION_QUAKE64;
      glModelUploader.initSky(skyTexture(32, 64));
    });
  });
  // top over bottom, so the layers are as wide as the texture
  assertEquals(rgba.map((d) => [d.width, d.height]), [[32, 32], [32, 32]]);
});

Deno.test("the uploader passes a load's flags and handles to the resources", async () => {
  const { resources, paletted, calls } = fakeResources();
  await withBound(resources, () => {
    withLoadmodel(null, () => {
      for (let flag = 0; flag < 5; flag++) {
        const on = (i: number) => i === flag;
        glModelUploader.loadTexture(
          "t",
          1,
          1,
          new Uint8Array(1),
          on(0),
          on(1),
          on(2),
          on(3),
          on(4),
        );
      }
      glModelUploader.loadExternalTexture(3, "base", "glow", true);
      glModelUploader.loadExternalSkin(4, "progs/player.mdl_0");
      glModelUploader.disposeTexture(5);
    });
  });
  assertEquals(
    paletted.map((
      d,
    ) => [d.mipmap, d.alpha, d.splitFullbright, d.keepBase, d.fence]),
    [0, 1, 2, 3, 4].map((flag) => [0, 1, 2, 3, 4].map((i) => i === flag)),
  );
  assertEquals(calls, [
    ["loadExternalTexture", 3, "base", "glow", true],
    ["loadExternalSkin", 4, "progs/player.mdl_0"],
    ["disposeTexture", 5],
  ]);
});

Deno.test("the uploader says so when nothing is bound", async () => {
  await withBound(null, () => {
    assertThrows(
      () => glModelUploader.createFallbackTexture(new Texture()),
      Error,
      "modelUploadBind",
    );
  });
});
