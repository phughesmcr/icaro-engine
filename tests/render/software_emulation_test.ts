// r_softemu's palette lookup table (render/software_emulation.ts).

import { assertEquals } from "@std/assert";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");
const {
  r_softemu_metric,
  rSoftEmuLookupTable,
  SOFTEMU_BANDED,
  SOFTEMU_METRIC_NAIVE,
  SOFTEMU_METRIC_OKLAB,
} = await import("../../src/render/software_emulation.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
const { cl } = await import("../../src/client/session.ts");

TR_BindClient();

/** A renderer that notes the metric of each table it bakes. */
function bakeRenderer(metrics: number[]) {
  return {
    autoClear: true,
    target: null as unknown,
    getRenderTarget() {
      return this.target;
    },
    setRenderTarget(target: unknown) {
      this.target = target;
    },
    // deno-lint-ignore no-explicit-any
    render(scene: any) {
      metrics.push(scene.children[0].material.userData.uMetric.value);
    },
  };
}

Deno.test("the banded table picks the naive metric only once signed on to a map without .lit", () => {
  const view = threeTables.view;
  const oldWorld = cl.worldmodel;
  const oldSignon = view.signon;
  const oldMetric = r_softemu_metric.value;
  const metrics: number[] = [];
  // deno-lint-ignore no-explicit-any
  const r = bakeRenderer(metrics) as any;
  try {
    r_softemu_metric.value = -1; // auto
    // deno-lint-ignore no-explicit-any
    cl.worldmodel = { litfile: false } as any;
    view.signon = false; // the view record's: written at each frame's end
    rSoftEmuLookupTable(r, SOFTEMU_BANDED);
    view.signon = true;
    rSoftEmuLookupTable(r, SOFTEMU_BANDED);
    assertEquals(metrics.slice(-2), [
      SOFTEMU_METRIC_OKLAB,
      SOFTEMU_METRIC_NAIVE,
    ]);
  } finally {
    cl.worldmodel = oldWorld;
    view.signon = oldSignon;
    r_softemu_metric.value = oldMetric;
  }
});
