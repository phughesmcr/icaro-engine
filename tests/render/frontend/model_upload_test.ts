// The front-end half of the model uploader (src/render/frontend/model_upload.ts):
// what it asks SceneResources for, and which model owns the handle.

import { assertEquals } from "@std/assert";
import {
  uploadOwn,
  uploadSpriteRGBA,
  uploadTexture,
} from "../../../src/render/frontend/model_upload.ts";
import { Model } from "../../../src/sim/model/types.ts";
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
} {
  const rgba: TextureDesc[] = [];
  const paletted: PalettedDesc[] = [];
  const resources: SceneResources = {
    createTexture: (desc) => (rgba.push(desc), 100 + rgba.length),
    createPalettedTexture: (
      desc,
    ) => (paletted.push(desc), 200 + paletted.length),
    replaceTexture: () => {},
    loadExternalTexture: () => {},
    loadExternalSkin: () => {},
    disposeTexture: () => {},
    createAliasMesh: () => -1,
    disposeMesh: () => {},
    loadWorld: () => {},
    loadBrushModel: () => {},
    clearWorld: () => {},
  };
  return { resources, rgba, paletted };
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
