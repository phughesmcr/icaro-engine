// Tests for src/core/draw/gl_fog.ts (Ironwail gl_fog.c): worldspawn parsing,
// the fog
// command's argument forms, fades and the per-frame Three.js fog.
import { assertNear } from "../../support/assert.js";

import * as common from "../../../src/core/common/common.ts";
import { Cmd_TokenizeString } from "../../../src/core/console/cmd.ts";
import { cl } from "../../../src/core/client/client.ts";
import {
  cl_fog,
  Fog_FillFrame,
  Fog_FogCommand_f,
  Fog_GetColor,
  Fog_GetDensity,
  Fog_GetState,
  Fog_NewMap,
  Fog_ParseWorldspawn,
  Fog_ScanFloats,
  Fog_SetClock,
  r_skyfog,
  Sky_ParseSkyfog,
} from "../../../src/core/draw/gl_fog.ts";
import { GL_GetSkyFog } from "../../../src/render/gl_materials.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const { R_SetupFog } = await import("../../../src/render/gl_rmain.ts");

// Fog_Init binds the client's clock; the fades here run against cl.time.
Fog_SetClock(cl);

// Ironwail Fog_SetupFrame, split by the Renderer port: the client fills the
// frame's fog, the renderer applies it.
function setupFrame(scene) {
  Fog_FillFrame();
  R_SetupFog(scene, cl_fog);
}

function worldspawn(keys) {
  return '{\n"classname" "worldspawn"\n' + keys +
    '\n}\n{\n"classname" "light"\n"fog" "0.9 1 1 1"\n}\n';
}

function runFog(args) {
  Cmd_TokenizeString("fog " + args);
  Fog_FogCommand_f();
}

function withTime(t, fn) {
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
    Fog_ParseWorldspawn(worldspawn('"fog" "0.025 0.576471 0.266667 0.431373"'));
    let s = Fog_GetState();
    assertNear(s.density, 0.025, 1e-6, "density");
    assertNear(s.red, 0.576471, 1e-6, "red");
    assertNear(s.green, 0.266667, 1e-6, "green");
    assertNear(s.blue, 0.431373, 1e-6, "blue");

    // a map without the key: no fog, grey
    Fog_ParseWorldspawn(worldspawn('"message" "x"'));
    s = Fog_GetState();
    assertNear(s.density, 0, 1e-6, "no-fog density");
    assertNear(s.red, 0.3, 1e-6, "no-fog red");
    if (s.fade_time !== 0 || s.fade_done !== 0) {
      throw new Error("fade not reset");
    }

    // a leading '_' is stripped, and only the worldspawn is read
    Fog_ParseWorldspawn(worldspawn('"_fog" "0.05 1 0 0"'));
    assertNear(Fog_GetDensity(), 0.05, 1e-6, "_fog density");
    assertNear(Fog_GetState().red, 1, 1e-6, "_fog red");
  });
});

Deno.test("Fog_ParseWorldspawn keeps the defaults for fields sscanf does not fill", () => {
  withTime(0, () => {
    Fog_ParseWorldspawn(worldspawn('"fog" "0.05"'));
    let s = Fog_GetState();
    assertNear(s.density, 0.05, 1e-6, "density");
    assertNear(s.red, 0.3, 1e-6, "red");
    assertNear(s.blue, 0.3, 1e-6, "blue");

    Fog_ParseWorldspawn(worldspawn('"fog" "0.05 0.5 x 0.9"'));
    s = Fog_GetState();
    assertNear(s.red, 0.5, 1e-6, "red before the bad field");
    assertNear(s.green, 0.3, 1e-6, "green at the bad field");
    assertNear(s.blue, 0.3, 1e-6, "blue after the bad field");

    // mg1/mg3/dopa's fog_* keys are QuakeC fields, not engine keys
    Fog_ParseWorldspawn(
      worldspawn('"fog_density" "0.03"\n"fog_color" "60 55 50"'),
    );
    assertNear(Fog_GetDensity(), 0, 1e-6, "fog_* ignored");

    Fog_ParseWorldspawn(null);
    assertNear(Fog_GetDensity(), 0, 1e-6, "no entities");
  });
});

Deno.test("Fog_ScanFloats matches sscanf %f prefixes", () => {
  const out = [9, 9, 9];
  if (Fog_ScanFloats(" 1.5 -2e1 .25", out) !== 3) throw new Error("count");
  assertNear(out[1], -20, 1e-6, "exponent");
  assertNear(out[2], 0.25, 1e-6, "leading dot");
  const out2 = [9, 9];
  if (Fog_ScanFloats("3abc 4", out2) !== 1) {
    throw new Error("stops after a partial field");
  }
  assertNear(out2[0], 3, 1e-6, "prefix");
  assertNear(out2[1], 9, 1e-6, "untouched");
});

Deno.test("fog command argument forms, clamping and usage", () => {
  const printed = [];
  common.Con_SetPrintFunctions((msg) => printed.push(msg), () => {});
  try {
    withTime(10, () => {
      Fog_ParseWorldspawn(worldspawn(""));

      runFog("0.04");
      let s = Fog_GetState();
      assertNear(s.density, 0.04, 1e-6, "1 arg density");
      assertNear(s.red, 0.3, 1e-6, "1 arg keeps colour");

      runFog("0.2 0.4 0.6");
      s = Fog_GetState();
      assertNear(s.density, 0.04, 1e-6, "3 args keep density");
      assertNear(s.green, 0.4, 1e-6, "3 args green");

      runFog("0.1 1 0 0");
      s = Fog_GetState();
      assertNear(s.density, 0.1, 1e-6, "4 args density");
      assertNear(s.red, 1, 1e-6, "4 args red");
      if (s.fade_time !== 0) throw new Error("no fade without a time");

      runFog("-1 2 -3 0.5");
      s = Fog_GetState();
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
    common.Con_SetPrintFunctions(null, null);
  }
});

Deno.test("timed fog commands fade on cl.time, and a new fade starts from the current mix", () => {
  withTime(100, () => {
    Fog_ParseWorldspawn(worldspawn(""));
    runFog("0.1 1 0 0");

    // fog <density> <red> <green> <blue> <time>
    runFog("0.3 0 1 0 2");
  });

  withTime(101, () => {
    assertNear(Fog_GetDensity(), 0.2, 1e-6, "halfway density");
    const c = Fog_GetColor();
    assertNear(
      c[0],
      Math.round(0.5 * 255) / 255,
      1e-6,
      "halfway red, rounded to 24-bit",
    );
    assertNear(c[1], Math.round(0.5 * 255) / 255, 1e-6, "halfway green");

    // a new fade from mid-fade starts at the current mix
    runFog("0 4"); // fog <density> <time>
    const s = Fog_GetState();
    assertNear(s.old_density, 0.2, 1e-6, "old density is the current mix");
    assertNear(s.old_red, 0.5, 1e-6, "old red is the current mix");
    assertNear(s.red, 0, 1e-6, "colour kept by the 2-arg form");
    assertNear(s.green, 1, 1e-6, "colour kept by the 2-arg form");
  });

  withTime(
    103,
    () => assertNear(Fog_GetDensity(), 0.1, 1e-6, "second fade halfway"),
  );
  withTime(105, () => assertNear(Fog_GetDensity(), 0, 1e-6, "fade done"));
});

Deno.test("Fog_FillFrame and R_SetupFog keep one scene fog, density 0 while it is off", () => {
  const scene = { fog: null, fogNode: null, scale: { x: 1 } };
  const savedSky = r_skyfog.value;
  try {
    withTime(0, () => {
      Fog_NewMap({ entities: worldspawn("") });
      setupFrame(scene);
      // the node is there from the first frame, so turning the fog on or off
      // never changes three's render object cache keys
      if (scene.fog === null || scene.fogNode === null) {
        throw new Error("no-fog map should still have the scene fog node");
      }
      assertNear(scene.fog.density, 0, 1e-6, "no-fog map density");
      assertNear(GL_GetSkyFog().w, 0, 1e-6, "no sky fog without fog");
      const fogNode = scene.fogNode;

      Fog_NewMap({ entities: worldspawn('"fog" "0.032 1 0.5 0"') });
      setupFrame(scene);
      if (scene.fog === null) throw new Error("fogged map has no scene.fog");
      assertNear(scene.fog.density, 0.032 / 64, 1e-6, "FogExp2 density");
      const hex = scene.fog.color.getHex("srgb");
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
      assertNear(GL_GetSkyFog().w, 0.5, 1e-6, "r_skyfog default");
      assertNear(GL_GetSkyFog().x, 1, 1e-6, "sky fog colour");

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
      assertNear(scene.fog.density, 0, 1e-6, "fog 0 density");
    });
  } finally {
    r_skyfog.value = savedSky;
    r_skyfog.string = String(savedSky);
  }
});

Deno.test("skyfog worldspawn key overrides r_skyfog until the cvar changes", () => {
  const savedValue = r_skyfog.value;
  const savedString = r_skyfog.string;
  const scene = { fog: null, scale: { x: 1 } };
  try {
    withTime(0, () => {
      const ents = worldspawn('"fog" "0.05 0.2 0.2 0.2"\n"_skyfog" "0.8"');
      Sky_ParseSkyfog(ents);
      Fog_ParseWorldspawn(ents);
      setupFrame(scene);
      assertNear(GL_GetSkyFog().w, 0.8, 1e-6, "map skyfog");
      assertNear(Fog_GetState().skyfog, 0.8, 1e-6, "state skyfog");

      // R_SetSkyfog_f: setting the cvar overrides the map's value
      r_skyfog.value = 0.1;
      setupFrame(scene);
      assertNear(GL_GetSkyFog().w, 0.1, 1e-6, "cvar skyfog");

      // clamped to [0, 1] in R_SetupFog
      r_skyfog.value = 3;
      setupFrame(scene);
      assertNear(GL_GetSkyFog().w, 1, 1e-6, "clamped skyfog");
    });
  } finally {
    r_skyfog.value = savedValue;
    r_skyfog.string = savedString;
  }
});
