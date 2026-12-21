// The lightmap blocks' Quake side, without three.js: placing surfaces, the
// texels rFillLightmapPlanes, rUpdateSurfaceLightmap and rFillStains write,
// and the pages' changes they mark (Scene.tables.lightmaps).

import { assertEquals } from "@std/assert";
import * as lm from "../../../src/render/frontend/lightmap.ts";
import { r_dynamic } from "../../../src/render/frontend/refdef.ts";
import {
  gl_overbright,
  r_fullbright,
} from "../../../src/render/shared/cvars.ts";
import {
  lightmapChangeClear,
  lightmapChangesMarkAll,
  newViewRecord,
} from "../../../src/render/shared/tables.ts";
import { stainChangedSurfaces, stainMaps } from "../../../src/fx/stain.ts";
import {
  BLOCK_BYTES,
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  type LightmapChanges,
  LM_DLIGHT,
} from "../../../src/platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../../src/platform/ports/view_port.ts";
import { DLIGHT_WORDS } from "../../../src/sim/model/types_brush.ts";
import { type Model } from "../../../src/sim/model/types.ts";
import {
  makeBrushModel,
  type SurfaceFixture,
} from "../../support/brush_model.ts";

const W = BLOCK_WIDTH;
const DLIGHT = 1 << LM_DLIGHT;

/** A 2x2-luxel face on z = 0 with one style and the given mono samples. */
const face = (samples: number[]): SurfaceFixture => ({
  extents: [16, 16],
  styles: [0, 255, 255, 255],
  samples,
  texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
});

function changesFor(pages: number): LightmapChanges {
  return {
    rows: new Uint8Array(pages * BLOCK_HEIGHT),
    dirty: new Uint8Array(pages),
  };
}

/** A model of the faces, placed as buildLightmaps does, with filled planes. */
function build(faces: SurfaceFixture[], changes: LightmapChanges): Model {
  const model = makeBrushModel({
    name: "maps/__fe_lightmap.bsp",
    surfaces: faces,
  });
  lm.rResetLightmapBlocks();
  lm.rSetLightmapFormat(false);
  faces.forEach((_, i) => lm.glCreateSurfaceLightmap(model.surfaces!, i));
  const world = { modelPrecache: [null, model] } as unknown as RenderWorld;
  lm.rFillLightmapPlanes(world, false);
  lm.rLightmapChangesLoad(changes);
  return model;
}

/** Lights surface `i` by light 0 in frame `frame`. */
function light(m: Model, i: number, frame: number): void {
  m.surfaces!.dlightframe[i] = frame;
  m.surfaces!.dlightbits[i * DLIGHT_WORDS] = 1;
}

/** The byte of plane p at luxel (s, t) of the face, channel c. */
function texel(m: Model, f: number, s: number, t: number, p = 0, c = 0) {
  const data = lm.lightmapShared[p]!;
  const { lightmaptexturenum, lightS, lightT } = m.surfaces!;
  return data[
    lightmaptexturenum[f] * BLOCK_BYTES +
    ((lightT[f] + t) * W + lightS[f] + s) * 4 + c
  ];
}

/** The page's changed rows. */
function rows(changes: LightmapChanges, page: number): number[] {
  const out: number[] = [];
  for (let t = 0; t < BLOCK_HEIGHT; t++) {
    if (changes.rows[page * BLOCK_HEIGHT + t] !== 0) out.push(t);
  }
  return out;
}

/** A frame with one white dynamic light of the given radius at the origin. */
function lightAt(radius: number): RenderFrame {
  return {
    dlights: [{
      radius,
      minlight: 0,
      origin: new Float32Array([0, 0, 0]),
      color: new Float32Array([1, 1, 1]),
    }],
  } as unknown as RenderFrame;
}

function withCvars(fn: () => void): void {
  const dynamic = r_dynamic.value;
  const overbright = gl_overbright.value;
  try {
    r_dynamic.value = 1;
    gl_overbright.value = 0;
    fn();
  } finally {
    r_dynamic.value = dynamic;
    gl_overbright.value = overbright;
    lm.rResetLightmapBlocks();
  }
}

Deno.test("glCreateSurfaceLightmap packs faces, rFillLightmapPlanes writes their samples", () => {
  withCvars(() => {
    const changes = changesFor(1);
    changes.dirty[0] = 0xff; // a stale change from a last map
    const m = build([face([10, 20, 30, 40]), face([50, 60, 70, 80])], changes);
    const { lightS, lightT } = m.surfaces!;

    assertEquals(lm.lightmapState.count, 1, "one page");
    assertEquals([lightS[0], lightT[0], lightS[1], lightT[1]], [0, 0, 2, 0]);
    assertEquals(lm.lightmapPlanes, 1, "mono samples take one plane");
    assertEquals(
      [
        texel(m, 0, 0, 0),
        texel(m, 0, 1, 0),
        texel(m, 0, 0, 1),
        texel(m, 0, 1, 1),
      ],
      [10, 20, 30, 40],
      "a's samples, row by row",
    );
    assertEquals(texel(m, 1, 1, 1), 80, "b's last sample");
    assertEquals(changes.dirty[0], 0, "the build empties the pages' changes");
    assertEquals(rows(changes, 0), []);
  });
});

Deno.test("rStyleCount counts the styles up to the first 255", () => {
  const { surfaces } = makeBrushModel({
    surfaces: [[0, 255, 255, 255], [0, 3, 4, 255], [0, 3, 4, 5]]
      .map((styles) => ({ styles })),
  });
  assertEquals([0, 1, 2].map((i) => lm.rStyleCount(surfaces!, i)), [1, 3, 4]);
});

Deno.test("a dynamic light writes the dlight plane and marks the page's rectangle", () => {
  withCvars(() => {
    const changes = changesFor(1);
    const m = build([face([0, 0, 0, 0]), face([0, 0, 0, 0])], changes);
    const frame = lightAt(100);

    light(m, 0, 5);
    lm.rUpdateSurfaceLightmap(m, 0, frame, 5);
    assertEquals(changes.dirty[0], DLIGHT, "only the dlight plane");
    assertEquals(rows(changes, 0), [0, 1], "a's rows");
    assertEquals(lm.dlightWriteFrame, 5);
    assertEquals(m.surfaces!.cachedDlight[0], 1);
    // luxel (0, 0) is at the light: 100 units, 200 after >> 7
    assertEquals(texel(m, 0, 0, 0, LM_DLIGHT), 200, "full radius at the light");
    // luxel (1, 0) is 16 units away: (100 - 16) * 256 >> 7
    assertEquals(texel(m, 0, 1, 0, LM_DLIGHT), 168, "less a luxel away");

    light(m, 1, 5);
    lm.rUpdateSurfaceLightmap(m, 1, frame, 5);
    assertEquals(rows(changes, 0), [0, 1], "and b's, the same");

    // a face left of the rectangle grows it leftwards
    lightmapChangeClear(changes, 0);
    lm.rUpdateSurfaceLightmap(m, 1, frame, 5);
    lm.rUpdateSurfaceLightmap(m, 0, frame, 5);
    assertEquals(rows(changes, 0), [0, 1], "b then a");

    lightmapChangeClear(changes, 0);
    assertEquals(changes.dirty[0], 0);
    assertEquals(rows(changes, 0), []);

    // the next frame the light has gone: the surface is cleared once
    lm.rUpdateSurfaceLightmap(m, 0, frame, 6);
    assertEquals(changes.dirty[0], DLIGHT, "marked to clear");
    assertEquals(texel(m, 0, 0, 0, LM_DLIGHT), 0, "cleared");
    assertEquals(m.surfaces!.cachedDlight[0], 0);
    lightmapChangeClear(changes, 0);
    lm.rUpdateSurfaceLightmap(m, 0, frame, 7);
    assertEquals(changes.dirty[0], 0, "nothing more to clear");
  });
});

Deno.test("r_dlightpixel: a surface's plane holds a mask of the lights listed, by their places, 32 and up on bits 0 to 31", () => {
  withCvars(() => {
    const changes = changesFor(1);
    const m = build([face([0, 0, 0, 0]), face([0, 0, 0, 0])], changes);
    const bits = m.surfaces!.dlightbits;
    const was = lm.lightmapState.pixel;
    const wasIndex = lm.lightmapState.dlightIndex;
    try {
      lm.lightmapState.pixel = true;
      // slots 0, 31 and 33 are listed at 0, 5 and 33; slot 40 burnt out
      lm.lightmapState.dlightIndex = new Int8Array(64).fill(-1);
      lm.lightmapState.dlightIndex[0] = 0;
      lm.lightmapState.dlightIndex[31] = 5;
      lm.lightmapState.dlightIndex[33] = 33;
      m.surfaces!.dlightframe[0] = 2;
      bits[0] = 0x80000001; // lights 0 and 31
      bits[1] = 0x00000102; // lights 33 and 40
      lm.rUpdateSurfaceLightmap(m, 0, null, 2);
      const mask = [0, 1, 2, 3].map((c) => texel(m, 0, 1, 1, LM_DLIGHT, c));
      assertEquals(mask, [0x23, 0x00, 0x00, 0x00], "bits 0, 5 and 33 & 31");
      assertEquals(changes.dirty[0], DLIGHT, "only the dlight plane");
      lightmapChangeClear(changes, 0);
      lm.rUpdateSurfaceLightmap(m, 0, null, 2);
      assertEquals(changes.dirty[0], 0, "the same mask is not uploaded again");
      assertEquals(texel(m, 1, 0, 0, LM_DLIGHT), 0, "not the face beside");

      // gone the next frame: cleared once
      lm.rUpdateSurfaceLightmap(m, 0, null, 3);
      assertEquals(texel(m, 0, 1, 1, LM_DLIGHT, 3), 0, "cleared");
      assertEquals(m.surfaces!.cachedDlight[0], 0);

      lightmapChangeClear(changes, 0);
      r_dynamic.value = 0;
      light(m, 0, 4);
      lm.rUpdateSurfaceLightmap(m, 0, null, 4);
      assertEquals(changes.dirty[0], 0, "r_dynamic 0");
    } finally {
      lm.lightmapState.pixel = was;
      lm.lightmapState.dlightIndex = wasIndex;
    }
  });
});

Deno.test("a dynamic light reaches only its radius, and r_dynamic 0 marks nothing", () => {
  withCvars(() => {
    const changes = changesFor(1);
    const m = build([face([0, 0, 0, 0])], changes);
    light(m, 0, 2);

    // radius 20: luxel (1, 0), 16 units away, has 4 left; (1, 1) is out
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(20), 2);
    assertEquals(texel(m, 0, 1, 0, LM_DLIGHT), 8, "inside the radius");
    assertEquals(texel(m, 0, 1, 1, LM_DLIGHT), 0, "past the radius");

    lightmapChangeClear(changes, 0);
    r_dynamic.value = 0;
    light(m, 0, 3);
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(100), 3);
    assertEquals(changes.dirty[0], 0, "r_dynamic 0");
  });
});

Deno.test("gl_overbright keeps dynamic light above 128 and clamps at 255", () => {
  withCvars(() => {
    const m = build([face([0, 0, 0, 0])], changesFor(1));
    light(m, 0, 1);
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(300), 1);
    assertEquals(texel(m, 0, 0, 0, LM_DLIGHT), 255, ">> 7 clamps 300");
    gl_overbright.value = 1;
    light(m, 0, 2);
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(200), 2);
    assertEquals(texel(m, 0, 0, 0, LM_DLIGHT), 200, ">> 8 keeps 200");
  });
});

Deno.test("a changed stain darkens the style plane and marks it", () => {
  withCvars(() => {
    const changes = changesFor(1);
    const m = build([face([100, 100, 200, 200])], changes);
    const { stained, stainChanged } = m.surfaces!;
    stainMaps.set(0, new Uint8Array(4 * 3).fill(128));
    stained[0] = 1;
    stainChanged[0] = 1;
    stainChangedSurfaces.push(0);

    lm.rFillStains(m);
    assertEquals(stainChangedSurfaces.length, 0, "taken");
    assertEquals(stainChanged[0], 0);
    assertEquals(changes.dirty[0], 1, "the one style plane");
    assertEquals(rows(changes, 0), [0, 1]);
    // (127 + light * stain) >> 8
    assertEquals(texel(m, 0, 0, 0), (127 + 100 * 128) >> 8);
    assertEquals(texel(m, 0, 0, 1), (127 + 200 * 128) >> 8);

    // a dynamic light on the page in the same frame keeps its own plane
    lightmapChangeClear(changes, 0);
    light(m, 0, 4);
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(100), 4);
    stainChanged[0] = 1;
    stainChangedSurfaces.push(0);
    lm.rFillStains(m);
    assertEquals(changes.dirty[0], DLIGHT | 1, "both planes");
  });
});

Deno.test("lightmapChangesMarkAll marks each page's dlight plane whole", () => {
  withCvars(() => {
    const changes = changesFor(2);
    build([face([0, 0, 0, 0])], changes);
    lightmapChangesMarkAll(changes, 1);
    assertEquals(changes.dirty[0], DLIGHT);
    assertEquals(rows(changes, 0).length, BLOCK_HEIGHT);
    assertEquals(changes.dirty[1], 0, "past the map's pages");
  });
});

Deno.test("the view's full light stands in for r_fullbright and a world with no light data", () => {
  withCvars(() => {
    const old = r_fullbright.value;
    const lit = { lightdata: new Uint8Array(4) } as unknown as Model;
    const unlit = { lightdata: null } as unknown as Model;
    const view = newViewRecord();
    const full = (world: Model | null): number => {
      lm.lightmapViewFill(view, world, 1);
      return view.fullLight;
    };
    try {
      r_fullbright.value = 0;
      assertEquals(full(lit), 0, "the lightmaps");
      assertEquals(full(unlit), 1, "no light data");
      assertEquals(full(null), 0, "no world");
      r_fullbright.value = 1;
      assertEquals(full(lit), 1, "r_fullbright");
      gl_overbright.value = 1;
      assertEquals(full(lit), 128 / 255, "half, which the shader doubles");
    } finally {
      r_fullbright.value = old;
    }
  });
});

Deno.test("the view has dynamic lightmaps only in the frame that wrote them", () => {
  withCvars(() => {
    const m = build([face([0, 0, 0, 0])], changesFor(1));
    const view = newViewRecord();
    light(m, 0, 5);
    lm.rUpdateSurfaceLightmap(m, 0, lightAt(100), 5);
    lm.lightmapViewFill(view, null, 5);
    assertEquals(view.dynamicLightmaps, true);
    lm.lightmapViewFill(view, null, 6);
    assertEquals(view.dynamicLightmaps, false);
  });
});

Deno.test("released style planes fill again with the same bytes, stains included", () => {
  withCvars(() => {
    const m = build([face([100, 100, 200, 200])], changesFor(1));
    stainMaps.set(0, new Uint8Array(4 * 3).fill(128));
    m.surfaces!.stained[0] = 1;
    const source = lm.rStylePlaneSource;
    assertEquals(source.wanted(), false, "r_stains 0 and no stain to write");

    source.release();
    assertEquals([source.resident(), lm.lightmapShared[0]], [false, null]);
    const [plane] = source.fill();
    assertEquals(plane, lm.lightmapShared[0]);
    assertEquals(texel(m, 0, 0, 1), (127 + 200 * 128) >> 8);

    // one page's block, filled with the planes still released
    source.release();
    const block = new Uint8Array(BLOCK_BYTES);
    source.fillBlock(0, [block]);
    assertEquals([block, source.resident()], [plane, false]);

    // a stain that changes while they are released fills them itself
    source.release();
    stainMaps.get(0)!.fill(255);
    m.surfaces!.stainChanged[0] = 1;
    stainChangedSurfaces.push(0);
    assertEquals(source.wanted(), true);
    lm.rFillStains(m);
    assertEquals(texel(m, 0, 0, 1), (127 + 200 * 255) >> 8);
    stainMaps.clear();
  });
});
