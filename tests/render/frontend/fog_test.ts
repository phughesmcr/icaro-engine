// Tests for src/render/frontend/fog.ts (Ironwail gl_fog.c): worldspawn parsing,
// the fog
// command's argument forms, fades and the per-frame Three.js fog.

import * as THREE from "three";
import { assertInstanceOf, assertNear } from "../../support/assert.ts";
import { makeModel } from "../../support/render_fakes.ts";

import * as common from "../../../src/console/print.ts";
import { cmdTokenizeString } from "../../../src/console/cmd.ts";
import { cl } from "../../../src/client/session.ts";
import {
  clFog,
  fogFillFrame,
  fogFogCommandF,
  fogGetColor,
  fogGetDensity,
  fogGetState,
  fogNewMap,
  fogParseWorldspawn,
  fogScanFloats,
  fogSetClock,
  r_skyfog,
  skyParseSkyfog,
} from "../../../src/render/frontend/fog.ts";
import type { FogScene } from "../../../src/render/definitions.ts";
import { glGetSkyFog } from "../../../src/render/materials/surfaces.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { rSetupFog } = await import("../../../src/render/scene_passes.ts");
const { viewRecordFog } = await import(
  "../../../src/render/frontend/view_record.ts"
);
const { newViewRecord } = await import("../../../src/render/shared/tables.ts");
const view = newViewRecord();

// fogInit binds the client's clock; the fades here run against cl.time.
fogSetClock(cl);

// Ironwail Fog_SetupFrame, split by the Renderer port: the client fills the
// frame's fog, the front-end copies it into the view record, the renderer
// applies it.
function setupFrame(scene: FogScene): void {
  fogFillFrame();
  viewRecordFog(view, clFog);
  rSetupFog(scene, view);
}

/** The scene's fog, which three types as either of its two kinds */
function fogOf({ fog }: FogScene): THREE.FogExp2 {
  assertInstanceOf(fog, THREE.FogExp2);
  return fog;
}

function worldspawn(keys: string): string {
  return '{\n"classname" "worldspawn"\n' + keys +
    '\n}\n{\n"classname" "light"\n"fog" "0.9 1 1 1"\n}\n';
}

function runFog(args: string): void {
  cmdTokenizeString("fog " + args);
  fogFogCommandF();
}

function withTime(t: number, fn: () => void): void {
  const saved = cl.time;
  cl.time = t;
  try {
    fn();
  } finally {
    cl.time = saved;
  }
}

Deno.test("Fog_ParseWorldspawn reads the worldspawn fog key and resets to no fog", () => {
  withTime(0, () => {
    fogParseWorldspawn(worldspawn('"fog" "0.025 0.576471 0.266667 0.431373"'));
    let s = fogGetState();
    assertNear(s.density, 0.025, 1e-6, "density");
    assertNear(s.red, 0.576471, 1e-6, "red");
    assertNear(s.green, 0.266667, 1e-6, "green");
    assertNear(s.blue, 0.431373, 1e-6, "blue");

    // a map without the key: no fog, grey
    fogParseWorldspawn(worldspawn('"message" "x"'));
    s = fogGetState();
    assertNear(s.density, 0, 1e-6, "no-fog density");
    assertNear(s.red, 0.3, 1e-6, "no-fog red");
    if (s.fadeTime !== 0 || s.fadeDone !== 0) {
      throw new Error("fade not reset");
    }

    // a leading '_' is stripped, and only the worldspawn is read
    fogParseWorldspawn(worldspawn('"_fog" "0.05 1 0 0"'));
    assertNear(fogGetDensity(), 0.05, 1e-6, "_fog density");
    assertNear(fogGetState().red, 1, 1e-6, "_fog red");
  });
});

Deno.test("Fog_ParseWorldspawn keeps the defaults for fields sscanf does not fill", () => {
  withTime(0, () => {
    fogParseWorldspawn(worldspawn('"fog" "0.05"'));
    let s = fogGetState();
    assertNear(s.density, 0.05, 1e-6, "density");
    assertNear(s.red, 0.3, 1e-6, "red");
    assertNear(s.blue, 0.3, 1e-6, "blue");

    fogParseWorldspawn(worldspawn('"fog" "0.05 0.5 x 0.9"'));
    s = fogGetState();
    assertNear(s.red, 0.5, 1e-6, "red before the bad field");
    assertNear(s.green, 0.3, 1e-6, "green at the bad field");
    assertNear(s.blue, 0.3, 1e-6, "blue after the bad field");

    // mg1/mg3/dopa's fog_* keys are QuakeC fields, not engine keys
    fogParseWorldspawn(
      worldspawn('"fog_density" "0.03"\n"fog_color" "60 55 50"'),
    );
    assertNear(fogGetDensity(), 0, 1e-6, "fog_* ignored");

    fogParseWorldspawn(null);
    assertNear(fogGetDensity(), 0, 1e-6, "no entities");
  });
});

Deno.test("Fog_ScanFloats matches sscanf %f prefixes", () => {
  const out = [9, 9, 9];
  if (fogScanFloats(" 1.5 -2e1 .25", out) !== 3) throw new Error("count");
  assertNear(out[1], -20, 1e-6, "exponent");
  assertNear(out[2], 0.25, 1e-6, "leading dot");
  const out2 = [9, 9];
  if (fogScanFloats("3abc 4", out2) !== 1) {
    throw new Error("stops after a partial field");
  }
  assertNear(out2[0], 3, 1e-6, "prefix");
  assertNear(out2[1], 9, 1e-6, "untouched");
});

Deno.test("fog command argument forms, clamping and usage", () => {
  const printed: string[] = [];
  common.conSetPrintFunctions((msg) => printed.push(msg), () => {});
  try {
    withTime(10, () => {
      fogParseWorldspawn(worldspawn(""));

      runFog("0.04");
      let s = fogGetState();
      assertNear(s.density, 0.04, 1e-6, "1 arg density");
      assertNear(s.red, 0.3, 1e-6, "1 arg keeps colour");

      runFog("0.2 0.4 0.6");
      s = fogGetState();
      assertNear(s.density, 0.04, 1e-6, "3 args keep density");
      assertNear(s.green, 0.4, 1e-6, "3 args green");

      runFog("0.1 1 0 0");
      s = fogGetState();
      assertNear(s.density, 0.1, 1e-6, "4 args density");
      assertNear(s.red, 1, 1e-6, "4 args red");
      if (s.fadeTime !== 0) throw new Error("no fade without a time");

      runFog("-1 2 -3 0.5");
      s = fogGetState();
      assertNear(s.density, 0, 1e-6, "density clamped at 0");
      assertNear(s.red, 1, 1e-6, "red clamped at 1");
      assertNear(s.green, 0, 1e-6, "green clamped at 0");
      assertNear(s.blue, 0.5, 1e-6, "blue");

      runFog("");
      const text = printed.join("");
      if (
        !text.includes("usage:") || !text.includes('"red"     is "1"') ||
        !text.includes('"blue"    is "0.5"')
      ) {
        throw new Error("usage text: " + text);
      }
    });
  } finally {
    common.conSetPrintFunctions(null, null);
  }
});

Deno.test("timed fog commands fade on cl.time, and a new fade starts from the current mix", () => {
  withTime(100, () => {
    fogParseWorldspawn(worldspawn(""));
    runFog("0.1 1 0 0");

    // fog <density> <red> <green> <blue> <time>
    runFog("0.3 0 1 0 2");
  });

  withTime(101, () => {
    assertNear(fogGetDensity(), 0.2, 1e-6, "halfway density");
    const c = fogGetColor();
    assertNear(
      c[0],
      Math.round(0.5 * 255) / 255,
      1e-6,
      "halfway red, rounded to 24-bit",
    );
    assertNear(c[1], Math.round(0.5 * 255) / 255, 1e-6, "halfway green");

    // a new fade from mid-fade starts at the current mix
    runFog("0 4"); // fog <density> <time>
    const s = fogGetState();
    assertNear(s.oldDensity, 0.2, 1e-6, "old density is the current mix");
    assertNear(s.oldRed, 0.5, 1e-6, "old red is the current mix");
    assertNear(s.red, 0, 1e-6, "colour kept by the 2-arg form");
    assertNear(s.green, 1, 1e-6, "colour kept by the 2-arg form");
  });

  withTime(
    103,
    () => assertNear(fogGetDensity(), 0.1, 1e-6, "second fade halfway"),
  );
  withTime(105, () => assertNear(fogGetDensity(), 0, 1e-6, "fade done"));
});

Deno.test("Fog_FillFrame and R_SetupFog keep one scene fog, density 0 while it is off", () => {
  const scene: FogScene = Object.assign(new THREE.Scene(), { fogNode: null });
  const savedSky = r_skyfog.value;
  try {
    withTime(0, () => {
      fogNewMap(makeModel({ entities: worldspawn("") }));
      setupFrame(scene);
      // the node is there from the first frame, so turning the fog on or off
      // never changes three's render object cache keys
      if (scene.fog === null || scene.fogNode === null) {
        throw new Error("no-fog map should still have the scene fog node");
      }
      assertNear(fogOf(scene).density, 0, 1e-6, "no-fog map density");
      assertNear(glGetSkyFog().w, 0, 1e-6, "no sky fog without fog");
      const fogNode = scene.fogNode;

      fogNewMap(
        makeModel({ entities: worldspawn('"fog" "0.032 1 0.5 0"') }),
      );
      setupFrame(scene);
      if (scene.fog === null) throw new Error("fogged map has no scene.fog");
      assertNear(
        fogOf(scene).density,
        0.032 * 0.85 / 64,
        1e-6,
        "FogExp2 density, with Ironwail's 0.85",
      );
      const hex = fogOf(scene).color.getHex("srgb");
      if (hex !== 0xff8000) {
        throw new Error(
          "fog colour rounded to 24-bit: expected 0xff8000, got 0x" +
            hex.toString(16),
        );
      }
      const fogObject = scene.fog;
      // three draws scene.fogNode, the display-space mix, not scene.fog
      if (scene.fogNode === null || scene.fogNode === undefined) {
        throw new Error("fogged map has no scene.fogNode");
      }
      assertNear(glGetSkyFog().w, 0.5, 1e-6, "r_skyfog default");
      assertNear(glGetSkyFog().x, 1, 1e-6, "sky fog colour");

      setupFrame(scene);
      if (scene.fog !== fogObject) {
        throw new Error("fog object should be reused");
      }

      if (scene.fogNode !== fogNode) {
        throw new Error("fog node should not change when the fog turns on");
      }

      runFog("0");
      setupFrame(scene);
      if (scene.fog !== fogObject || scene.fogNode !== fogNode) {
        throw new Error("fog 0 should keep the scene fog and its node");
      }
      assertNear(fogOf(scene).density, 0, 1e-6, "fog 0 density");
    });
  } finally {
    r_skyfog.value = savedSky;
    r_skyfog.string = String(savedSky);
  }
});

Deno.test("skyfog worldspawn key overrides r_skyfog until the cvar changes", () => {
  const savedValue = r_skyfog.value;
  const savedString = r_skyfog.string;
  const scene = new THREE.Scene();
  try {
    withTime(0, () => {
      const ents = worldspawn('"fog" "0.05 0.2 0.2 0.2"\n"_skyfog" "0.8"');
      skyParseSkyfog(ents);
      fogParseWorldspawn(ents);
      setupFrame(scene);
      assertNear(glGetSkyFog().w, 0.8, 1e-6, "map skyfog");
      assertNear(fogGetState().skyfog, 0.8, 1e-6, "state skyfog");

      // R_SetSkyfog_f: setting the cvar overrides the map's value
      r_skyfog.value = 0.1;
      setupFrame(scene);
      assertNear(glGetSkyFog().w, 0.1, 1e-6, "cvar skyfog");

      // clamped to [0, 1] in rSetupFog
      r_skyfog.value = 3;
      setupFrame(scene);
      assertNear(glGetSkyFog().w, 1, 1e-6, "clamped skyfog");
    });
  } finally {
    r_skyfog.value = savedValue;
    r_skyfog.string = savedString;
  }
});
