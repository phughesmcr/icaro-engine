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
import { stainChangedSurfaces } from "../../../src/fx/stain.ts";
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
} from "../../../src/platform/ports/render_port.ts";
import type { Model, MSurface } from "../../../src/sim/model/types.ts";

const W = BLOCK_WIDTH;
const DLIGHT = 1 << LM_DLIGHT;

/** A 2x2-luxel face on z = 0 with one style and the given mono samples. */
function face(samples: number[]): MSurface {
  return {
    flags: 0,
    numedges: 0,
    firstedge: 0,
    polys: null,
    extents: new Int16Array([16, 16]),
    texturemins: new Int16Array([0, 0]),
    lmshift: 4,
    styles: new Uint8Array([0, 255, 255, 255]),
    cachedDlight: false,
    dlightframe: -1,
    dlightbits: new Uint32Array(2),
    samples: new Uint8Array(samples),
    sampleOffset: 0,
    rgbsamples: false,
    stain: null,
    stained: false,
    stainChanged: false,
    plane: { normal: new Float32Array([0, 0, 1]), dist: 0 },
    texinfo: {
      vecs: [new Float32Array([1, 0, 0, 0]), new Float32Array([0, 1, 0, 0])],
    },
    lightmaptexturenum: 0,
    lightS: 0,
    lightT: 0,
  } as unknown as MSurface;
}

function changesFor(pages: number): LightmapChanges {
  return { rects: new Int32Array(pages * 4), dirty: new Uint8Array(pages) };
}

/** Places the faces as glBuildLightmaps does and fills the planes. */
function build(faces: MSurface[], changes: LightmapChanges): void {
  lm.rResetLightmapBlocks();
  lm.rSetLightmapFormat(false);
  for (const f of faces) lm.glCreateSurfaceLightmap(f);
  const world = {
    modelPrecache: [null, {
      name: "maps/__fe_lightmap.bsp",
      numsurfaces: faces.length,
      surfaces: faces,
    }],
  } as unknown as RenderWorld;
  lm.rFillLightmapPlanes(world, false);
  lm.rLightmapChangesLoad(changes);
}

/** The byte of plane p at luxel (s, t) of the face, channel c. */
function texel(f: MSurface, s: number, t: number, p = 0, c = 0): number {
  const data = lm.lightmapShared[p]!;
  return data[
    f.lightmaptexturenum * BLOCK_BYTES +
    ((f.lightT + t) * W + f.lightS + s) * 4 + c
  ];
}

function rect(changes: LightmapChanges, page: number): number[] {
  return Array.from(changes.rects.subarray(page * 4, page * 4 + 4));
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
    const a = face([10, 20, 30, 40]);
    const b = face([50, 60, 70, 80]);
    const changes = changesFor(1);
    changes.dirty[0] = 0xff; // a stale change from a last map
    build([a, b], changes);

    assertEquals(lm.lightmapState.count, 1, "one page");
    assertEquals([a.lightS, a.lightT, b.lightS, b.lightT], [0, 0, 2, 0]);
    assertEquals(lm.lightmapPlanes, 1, "mono samples take one plane");
    assertEquals(
      [texel(a, 0, 0), texel(a, 1, 0), texel(a, 0, 1), texel(a, 1, 1)],
      [10, 20, 30, 40],
      "a's samples, row by row",
    );
    assertEquals(texel(b, 1, 1), 80, "b's last sample");
    assertEquals(changes.dirty[0], 0, "the build empties the pages' changes");
    assertEquals(rect(changes, 0), [W, BLOCK_HEIGHT, 0, 0]);
  });
});

Deno.test("rStyleCount counts the styles up to the first 255", () => {
  const f = face([0, 0, 0, 0]);
  assertEquals(lm.rStyleCount(f), 1);
  f.styles.set([0, 3, 4, 255]);
  assertEquals(lm.rStyleCount(f), 3);
  f.styles.set([0, 3, 4, 5]);
  assertEquals(lm.rStyleCount(f), 4, "all four");
});

Deno.test("a dynamic light writes the dlight plane and marks the page's rectangle", () => {
  withCvars(() => {
    const a = face([0, 0, 0, 0]);
    const b = face([0, 0, 0, 0]);
    const changes = changesFor(1);
    build([a, b], changes);
    const frame = lightAt(100);

    a.dlightframe = 5;
    a.dlightbits[0] = 1;
    lm.rUpdateSurfaceLightmap(a, frame, 5);
    assertEquals(changes.dirty[0], DLIGHT, "only the dlight plane");
    assertEquals(rect(changes, 0), [0, 0, 2, 2], "a's luxels");
    assertEquals(lm.dlightWriteFrame, 5);
    assertEquals(a.cachedDlight, true);
    // luxel (0, 0) is at the light: 100 units, 200 after >> 7
    assertEquals(texel(a, 0, 0, LM_DLIGHT), 200, "full radius at the light");
    // luxel (1, 0) is 16 units away: (100 - 16) * 256 >> 7
    assertEquals(texel(a, 1, 0, LM_DLIGHT), 168, "less a luxel away");

    b.dlightframe = 5;
    b.dlightbits[0] = 1;
    lm.rUpdateSurfaceLightmap(b, frame, 5);
    assertEquals(rect(changes, 0), [0, 0, 4, 2], "grown over b");

    // a face left of the rectangle grows it leftwards
    lightmapChangeClear(changes, 0);
    lm.rUpdateSurfaceLightmap(b, frame, 5);
    lm.rUpdateSurfaceLightmap(a, frame, 5);
    assertEquals(rect(changes, 0), [0, 0, 4, 2], "grown left over a");

    lightmapChangeClear(changes, 0);
    assertEquals(changes.dirty[0], 0);
    assertEquals(rect(changes, 0), [W, BLOCK_HEIGHT, 0, 0]);

    // the next frame the light has gone: the surface is cleared once
    lm.rUpdateSurfaceLightmap(a, frame, 6);
    assertEquals(changes.dirty[0], DLIGHT, "marked to clear");
    assertEquals(texel(a, 0, 0, LM_DLIGHT), 0, "cleared");
    assertEquals(a.cachedDlight, false);
    lightmapChangeClear(changes, 0);
    lm.rUpdateSurfaceLightmap(a, frame, 7);
    assertEquals(changes.dirty[0], 0, "nothing more to clear");
  });
});

Deno.test("a dynamic light reaches only its radius, and r_dynamic 0 marks nothing", () => {
  withCvars(() => {
    const a = face([0, 0, 0, 0]);
    const changes = changesFor(1);
    build([a], changes);
    a.dlightframe = 2;
    a.dlightbits[0] = 1;

    // radius 20: luxel (1, 0), 16 units away, has 4 left; (1, 1) is out
    lm.rUpdateSurfaceLightmap(a, lightAt(20), 2);
    assertEquals(texel(a, 1, 0, LM_DLIGHT), 8, "inside the radius");
    assertEquals(texel(a, 1, 1, LM_DLIGHT), 0, "past the radius");

    lightmapChangeClear(changes, 0);
    r_dynamic.value = 0;
    a.dlightframe = 3;
    lm.rUpdateSurfaceLightmap(a, lightAt(100), 3);
    assertEquals(changes.dirty[0], 0, "r_dynamic 0");
  });
});

Deno.test("gl_overbright keeps dynamic light above 128 and clamps at 255", () => {
  withCvars(() => {
    const a = face([0, 0, 0, 0]);
    build([a], changesFor(1));
    a.dlightframe = 1;
    a.dlightbits[0] = 1;
    lm.rUpdateSurfaceLightmap(a, lightAt(300), 1);
    assertEquals(texel(a, 0, 0, LM_DLIGHT), 255, ">> 7 clamps 300");
    gl_overbright.value = 1;
    a.dlightframe = 2;
    lm.rUpdateSurfaceLightmap(a, lightAt(200), 2);
    assertEquals(texel(a, 0, 0, LM_DLIGHT), 200, ">> 8 keeps 200");
  });
});

Deno.test("a changed stain darkens the style plane and marks it", () => {
  withCvars(() => {
    const a = face([100, 100, 200, 200]);
    const changes = changesFor(1);
    build([a], changes);
    a.stain = new Uint8Array(4 * 3).fill(128);
    a.stained = true;
    a.stainChanged = true;
    stainChangedSurfaces.push(a);

    lm.rFillStains();
    assertEquals(stainChangedSurfaces.length, 0, "taken");
    assertEquals(a.stainChanged, false);
    assertEquals(changes.dirty[0], 1, "the one style plane");
    assertEquals(rect(changes, 0), [0, 0, 2, 2]);
    // (127 + light * stain) >> 8
    assertEquals(texel(a, 0, 0), (127 + 100 * 128) >> 8);
    assertEquals(texel(a, 0, 1), (127 + 200 * 128) >> 8);

    // a dynamic light on the page in the same frame keeps its own plane
    lightmapChangeClear(changes, 0);
    a.dlightframe = 4;
    a.dlightbits[0] = 1;
    lm.rUpdateSurfaceLightmap(a, lightAt(100), 4);
    a.stainChanged = true;
    stainChangedSurfaces.push(a);
    lm.rFillStains();
    assertEquals(changes.dirty[0], DLIGHT | 1, "both planes");
  });
});

Deno.test("lightmapChangesMarkAll marks each page's dlight plane whole", () => {
  withCvars(() => {
    const changes = changesFor(2);
    build([face([0, 0, 0, 0])], changes);
    lightmapChangesMarkAll(changes, 1);
    assertEquals(changes.dirty[0], DLIGHT);
    assertEquals(rect(changes, 0), [0, 0, W, BLOCK_HEIGHT]);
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
    const a = face([0, 0, 0, 0]);
    build([a], changesFor(1));
    const view = newViewRecord();
    a.dlightframe = 5;
    a.dlightbits[0] = 1;
    lm.rUpdateSurfaceLightmap(a, lightAt(100), 5);
    lm.lightmapViewFill(view, null, 5);
    assertEquals(view.dynamicLightmaps, true);
    lm.lightmapViewFill(view, null, 6);
    assertEquals(view.dynamicLightmaps, false);
  });
});
