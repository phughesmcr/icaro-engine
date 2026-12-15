// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
// vid_quality presets (web-only), the vid_dprcap pixel-ratio cap, the
// dlight bucket cap and the particle limit.

await import("../../../src/render/world_surfaces.ts"); // load the renderer graph first (import cycle)
const { vidCheckPixelRatio } = await import(
  "../../../src/platform/browser/video.ts"
);
const { vid_dprcap } = await import("../../../src/platform/vid_state.ts");
await import("../../../src/render/scene_passes.ts");
const quality = await import("../../../src/render/frontend/quality.ts");
const THREE = await import("three");
const glquake = await import("../../../src/render/definitions.ts");
const { gl_flashblend } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { gl_dlightcap } = await import(
  "../../../src/render/frontend/coronas.ts"
);
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const gl_rlight = await import("../../../src/render/dynamic_light.ts");
const r_part = {
  ...(await import("../../../src/render/particles/points.ts")),
  ...(await import("../../../src/fx/particles.ts")),
};
const { cl, clDlights } = await import("../../../src/client/session.ts");
const { rOrigin } = await import("../../../src/render/frontend/refdef.ts");
const { cvarRegisterVariable, cvarFindVar, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);
const { rSetParticleLimit, rGetParticleLimit, partState } = await import(
  "../../../src/fx/particles.ts"
);
const { advancedPages } = await import(
  "../../../src/ui/menu/cvars.ts"
);
const { TR_BindClient, TR_RenderDlights, TR_DrawParticles } = await import(
  "../../support/render_bind.ts"
);
// The drivers this file loads, as a root's compose installs them
const { vidDriverInstall } = await import("../../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);
TR_BindClient();

// The cvars a preset writes: the real objects (rInit isn't run here), and
// stand-ins for host_maxfps and gl_texture_anisotropy.
for (
  const name of [
    "vid_dprcap",
    "vid_quality",
    "r_particlecap",
    "gl_dlightcap",
    "host_maxfps",
    "gl_texture_anisotropy",
  ]
) {
  if (cvarFindVar(name) === null) {
    const real = {
      vid_dprcap,
      vid_quality: quality.vid_quality,
      r_particlecap: quality.r_particlecap,
      gl_dlightcap: gl_dlightcap,
    }[name];
    const cvar = real !== undefined ?
      real :
      { name, string: "0", value: 0, archive: false };
    cvar.archive = false; // keep the test out of localStorage
    cvarRegisterVariable(cvar);
  }
}

const names = [
  "vid_dprcap",
  "vid_quality",
  "r_particlecap",
  "gl_dlightcap",
  "host_maxfps",
  "gl_texture_anisotropy",
];

function withSavedCvars(fn) {
  const saved = names.map((n) => [n, cvarFindVar(n).string]);
  try {
    fn();
  } finally {
    for (const [n, v] of saved) cvarSet(n, v);
    quality.qualityReset();
  }
}

Deno.test("VID_CheckPixelRatio fires a resize when vid_dprcap changes", () => {
  const oldWindow = globalThis.window;
  const oldValue = vid_dprcap.value;
  let events = 0;
  globalThis.window = {
    dispatchEvent: (e) => {
      if (e.type === "resize") events++;
      return true;
    },
  };
  try {
    vidCheckPixelRatio();
    const base = events;
    vidCheckPixelRatio();
    assertEqual(events, base, "no change, no event");
    vid_dprcap.value = 1;
    vidCheckPixelRatio();
    assertEqual(events, base + 1, "changed");
    vidCheckPixelRatio();
    assertEqual(events, base + 1, "once per change");
  } finally {
    vid_dprcap.value = oldValue;
    vidCheckPixelRatio();
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

Deno.test("vid_quality presets write the underlying cvars", () => {
  withSavedCvars(() => {
    quality.qualityApply(0);
    assertEqual(cvarFindVar("vid_dprcap").value, 1, "battery dprcap");
    assertEqual(cvarFindVar("host_maxfps").value, 30, "battery maxfps");
    assertEqual(cvarFindVar("gl_dlightcap").value, 4, "battery dlights");
    assertEqual(cvarFindVar("r_particlecap").value, 2048, "battery particles");
    assertEqual(
      cvarFindVar("gl_texture_anisotropy").value,
      1,
      "battery anisotropy",
    );

    quality.qualityApply(1);
    assertEqual(cvarFindVar("host_maxfps").value, 60, "balanced maxfps");
    assertEqual(cvarFindVar("vid_dprcap").value, 1.5, "balanced dprcap");

    quality.qualityApply(2);
    assertEqual(cvarFindVar("host_maxfps").value, 250, "high maxfps");
    assertEqual(cvarFindVar("vid_dprcap").value, 0, "high dprcap");
    assertEqual(cvarFindVar("gl_dlightcap").value, 64, "high dlights");
    assertEqual(cvarFindVar("r_particlecap").value, 0, "high particles");

    cvarSet("host_maxfps", "45");
    quality.qualityApply(3);
    assertEqual(cvarFindVar("host_maxfps").value, 45, "custom writes nothing");
  });
});

Deno.test("R_CheckQuality applies a change once and leaves later hand edits alone", () => {
  withSavedCvars(() => {
    const oldWindow = globalThis.window;
    globalThis.window = { dispatchEvent: () => true };
    try {
      cvarSet("vid_quality", "1"); // medium: host_maxfps 60
      cvarSet("host_maxfps", "72");
      quality.qualityReset();
      quality.qualityCheck(); // first frame: records, applies nothing
      assertEqual(
        cvarFindVar("host_maxfps").value,
        72,
        "first check applies nothing",
      );

      cvarSet("vid_quality", "0");
      quality.qualityCheck();
      assertEqual(cvarFindVar("host_maxfps").value, 30, "preset applied");

      cvarSet("host_maxfps", "60");
      quality.qualityCheck();
      quality.qualityCheck();
      assertEqual(cvarFindVar("host_maxfps").value, 60, "hand edit kept");
      // the startup case is "a saved vid_quality is adopted at the first check"
    } finally {
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    }
  });
});

Deno.test("R_SetParticleLimit bounds the limit by the pool", () => {
  try {
    rSetParticleLimit(0);
    assertEqual(
      rGetParticleLimit(),
      partState.numParticles,
      "zero = whole pool",
    );
    rSetParticleLimit(2048);
    assertEqual(rGetParticleLimit(), 2048, "set");
    rSetParticleLimit(10);
    assertEqual(rGetParticleLimit(), 512, "floor is the C minimum");
    rSetParticleLimit(1e9);
    assertEqual(
      rGetParticleLimit(),
      partState.numParticles,
      "capped at the pool",
    );
  } finally {
    rSetParticleLimit(0);
  }
});

Deno.test("the Graphics menu page lists the preset and the resolution cap", () => {
  const graphics = advancedPages.find((p) => p.title === "Graphics");
  for (const cvar of ["vid_quality", "vid_dprcap"]) {
    if (graphics.items.find((i) => i.cvar === cvar) === undefined) {
      throw new Error("missing " + cvar);
    }
  }
});

Deno.test("a saved vid_quality is adopted at the first check without writing its cvars", () => {
  withSavedCvars(() => {
    const oldWindow = globalThis.window;
    globalThis.window = { dispatchEvent: () => true };
    try {
      // config.cfg has run: a saved preset and hand-tuned values
      cvarSet("vid_quality", "0");
      cvarSet("host_maxfps", "72");
      cvarSet("gl_dlightcap", "32");
      cvarSet("r_particlecap", "4096");
      quality.qualityReset();

      quality.qualityCheck(); // first frame
      assertEqual(cvarFindVar("host_maxfps").value, 72, "maxfps kept");
      assertEqual(cvarFindVar("gl_dlightcap").value, 32, "dlightcap kept");
      assertEqual(
        cvarFindVar("r_particlecap").value,
        4096,
        "particlecap kept",
      );
      assertEqual(
        rGetParticleLimit(),
        4096,
        "the live particle limit follows the cvar",
      );

      quality.qualityCheck();
      assertEqual(cvarFindVar("host_maxfps").value, 72, "still kept");

      cvarSet("vid_quality", "1");
      quality.qualityCheck();
      assertEqual(
        cvarFindVar("host_maxfps").value,
        60,
        "a later change applies",
      );
    } finally {
      rSetParticleLimit(0);
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    }
  });
});

Deno.test("particle live count follows the limit, dying particles and R_ClearParticles", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();
  const org = new Float32Array(3);

  // Each explosion asks for 1024 particles; returns how many are drawn
  function explodeAndDraw(explosions, time) {
    cl.time = time;
    cl.oldtime = time;
    for (let i = 0; i < explosions; i++) r_part.rParticleExplosion(org);
    TR_DrawParticles();
    return scene.children.length > 0 ? scene.children[0].count : 0;
  }

  try {
    r_part.rInitParticles();
    r_part.rSetParticleScene(scene);

    rSetParticleLimit(2048);
    assertEqual(explodeAndDraw(5, 10), 2048, "allocation stops at the limit");

    // the particles die; the free paths in rDrawParticles give the count back
    TR_DrawParticles(); // same time: nothing dies, nothing allocates
    cl.time = 100;
    cl.oldtime = 100;
    TR_DrawParticles();
    assertEqual(scene.children.length, 0, "all dead, mesh removed");
    assertEqual(explodeAndDraw(5, 100), 2048, "room again after they died");

    // rClearParticles resets the count, with no draw in between
    r_part.rClearParticles();
    assertEqual(
      explodeAndDraw(1, 100),
      1024,
      "allocation resumes after a clear",
    );

    // raising the limit lets more in, lowering stops new ones only
    rSetParticleLimit(3072);
    assertEqual(explodeAndDraw(5, 100), 3072, "raised limit");
    rSetParticleLimit(512);
    assertEqual(
      explodeAndDraw(1, 100),
      3072,
      "lowered limit allocates nothing, keeps the live ones",
    );
  } finally {
    rSetParticleLimit(0);
    r_part.rClearParticles();
    TR_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("R_RenderDlights adds at most the dlight cap of coronas, live", () => {
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(rOrigin);
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    gl_flashblend.value = 1;
    cl.time = 10;
    rOrigin.set([1000, 1000, 1000]);
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    for (let i = 0; i < 6; i++) {
      clDlights[i].origin.fill(0);
      clDlights[i].radius = 200;
      clDlights[i].minlight = 32;
      clDlights[i].die = 20;
    }

    const count = () =>
      scene.children.filter((c) => c instanceof THREE.Sprite).length;

    gl_dlightcap.value = 64;
    TR_RenderDlights(scene);
    assertEqual(count(), 6, "cap above the count: all drawn");

    gl_dlightcap.value = 4;
    TR_RenderDlights(scene);
    assertEqual(count(), 4, "cap below the count: min( N, cap )");

    gl_dlightcap.value = 2;
    TR_RenderDlights(scene);
    assertEqual(count(), 2, "shrinking the cap removes the extras");

    gl_dlightcap.value = 64;
    TR_RenderDlights(scene);
    assertEqual(count(), 6, "growing it brings them back");
  } finally {
    gl_dlightcap.value = 64;
    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    rOrigin.set(oldOrigin);
    clDlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
    threeTables.coronas.count = 0;
    gl_rlight.rRenderDlights(threeTables.coronas, scene);
  }
});
