// scene_passes.ts: rInit, the view model's chase cvar, alias model lighting
// (rAliasLightPoint, rSetupAliasLighting), dlight coronas and sprite axes.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_rmain = await import("../../src/render/scene_passes.ts");
const glquake = await import("../../src/render/definitions.ts");
const chase = await import("../../src/client/view/chase.ts");
const cvar = await import("../../src/console/cvar.ts");
const { cl, clDlights } = await import("../../src/client/session.ts");
const { MAX_DLIGHTS } = await import("../../src/sim/limits.ts");
const view = await import("../../src/client/view/view.ts");
const { quakeClientAssets } = await import("../../src/games/quake/assets.ts");
const { TR_BindClient, clFrame } = await import("../support/render_bind.ts");
const { gameClientState } = await import(
  "../../src/host/game_client.ts"
);
const { createQuakeClient } = await import("../../src/games/quake/client.ts");
TR_BindClient();
const { rAvertexNormalDots } = await import("../../src/render/normal_dots.ts");
const { vectorSubtract, vectorLength } = await import(
  "../../src/sim/mathlib.ts"
);
const gl_rlight = await import("../../src/render/dynamic_light.ts");
const THREE = await import("three");
const types_mod = await import("../../src/sim/model/types.ts");
const { rOrigin, rRefdef, r_waterwarp, vpn, vright, vup } = await import(
  "../../src/render/frontend/refdef.ts"
);
const { rBound } = await import("../../src/render/bound.ts");
const { rState } = await import("../../src/render/render_state.ts");
const gl_rmisc = await import("../../src/render/startup.ts");
const { CONTENTS_EMPTY, CONTENTS_WATER } = await import(
  "../../src/sim/model/bspfile.ts"
);
const { conSetPrintFunctions } = await import("../../src/console/print.ts");

Deno.test("viewmodel uses the registered chase camera cvar", () => {
  let registered = cvar.cvarFindVar("chase_active");
  if (registered === null) {
    cvar.cvarRegisterVariable(chase.chase_active);
    registered = cvar.cvarFindVar("chase_active");
  }
  assertEqual(registered, chase.chase_active, "registered chase cvar binding");

  const oldChaseString = chase.chase_active.string;
  const oldDrawViewmodel = glquake.r_drawviewmodel.value;
  const oldDrawEntities = glquake.r_drawentities.value;
  const oldFrameViewmodel = clFrame.drawviewmodel;
  const oldItems = cl.items;
  const oldHealth = cl.stats[0];
  const oldViewent = cl.viewent;
  const oldClient = gameClientState.client;
  let modelReads = 0;

  try {
    glquake.r_drawviewmodel.value = 1;
    glquake.r_drawentities.value = 1;
    cl.items = 0;
    cl.stats[0] = 100;
    cl.viewent = {};
    Object.defineProperty(cl.viewent, "model", {
      get() {
        modelReads++;
        return null;
      },
    });

    // the client decides (vRenderView fills the frame from vDrawViewModel)
    cvar.cvarSet("chase_active", "1");
    assertEqual(view.vDrawViewModel(), false, "chase view");
    clFrame.drawviewmodel = view.vDrawViewModel();
    gl_rmain.rDrawViewModel();
    assertEqual(modelReads, 0, "chase viewmodel suppression");

    cvar.cvarSet("chase_active", "0");
    assertEqual(view.vDrawViewModel(), true, "first person");
    clFrame.drawviewmodel = view.vDrawViewModel();
    gl_rmain.rDrawViewModel();
    assertEqual(modelReads, 1, "first-person viewmodel lookup");

    cl.items = 524288; // IT_INVISIBILITY
    // the item check is the game's (GameClient.hidesViewModel)
    gameClientState.client = null;
    assertEqual(view.vDrawViewModel(), true, "no game client: items ignored");
    gameClientState.client = createQuakeClient({});
    assertEqual(view.vDrawViewModel(), false, "invisible");
    cl.items = 0;
    cl.stats[0] = 0;
    assertEqual(view.vDrawViewModel(), false, "dead");
  } finally {
    cvar.cvarSet("chase_active", oldChaseString);
    glquake.r_drawviewmodel.value = oldDrawViewmodel;
    glquake.r_drawentities.value = oldDrawEntities;
    clFrame.drawviewmodel = oldFrameViewmodel;
    cl.items = oldItems;
    cl.stats[0] = oldHealth;
    cl.viewent = oldViewent;
    gameClientState.client = oldClient;
  }
});

// R_AliasLightPoint: Ironwail's retry from half the model's height when the
// first rLightPoint trace from an alias model's origin is pitch black.

const LEAF = { contents: -1 };

// One lightmapped floor at height `dist`, 128x128 units around the origin,
// every luxel `value` in light style 0.
function floorAt(dist, value) {
  const plane = { type: 2, normal: new Float32Array([0, 0, 1]), dist: dist };
  const surface = {
    flags: 0,
    plane: plane,
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [-64, -64],
    lmshift: 4,
    extents: [128, 128],
    samples: new Uint8Array(9 * 9).fill(value),
    sampleOffset: 0,
    styles: [0, 255, 255, 255],
  };
  const node = {
    contents: 0,
    plane: plane,
    children: [LEAF, LEAF],
    firstsurface: 0,
    numsurfaces: 1,
  };
  return { lightdata: new Uint8Array(1), nodes: [node], surfaces: [surface] };
}

function withWorld(worldmodel, fn) {
  const oldWorld = cl.worldmodel;
  const oldStyle = glquake.dLightStyleValue[0];
  try {
    cl.worldmodel = worldmodel;
    glquake.dLightStyleValue[0] = 256;
    fn();
  } finally {
    cl.worldmodel = oldWorld;
    glquake.dLightStyleValue[0] = oldStyle;
  }
}

function aliasEntity(z) {
  // modLoadAliasModel gives every alias model maxs of 16
  return {
    origin: new Float32Array([0, 0, z]),
    model: { maxs: new Float32Array([16, 16, 16]) },
  };
}

Deno.test("R_AliasLightPoint retries from half the model height when the origin is black", () => {
  // origin 5 units under a floor at 0: the first trace finds nothing,
  // the retry from 8 units up (3 above the floor) lands on it
  withWorld(floorAt(0, 60), () => {
    assertEqual(
      gl_rmain.rAliasLightPoint(aliasEntity(-5)),
      60,
      "retry lights the model",
    );
  });
});

Deno.test("R_AliasLightPoint keeps the first sample when it is lit", () => {
  // floors at 0 (60) and 14 (90). From the origin at 10 the trace hits the
  // floor at 0; a retry from 18 would hit the one at 14 instead.
  const world = floorAt(0, 60);
  const upper = floorAt(14, 90);
  upper.nodes[0].children[1] = world.nodes[0];
  world.nodes[0].firstsurface = 1;
  withWorld({
    lightdata: world.lightdata,
    nodes: [upper.nodes[0], world.nodes[0]],
    surfaces: [upper.surfaces[0], world.surfaces[0]],
  }, () => {
    assertEqual(
      gl_rmain.rAliasLightPoint(aliasEntity(10)),
      60,
      "first sample kept",
    );
    assertEqual(
      gl_rmain.rAliasLightPoint(aliasEntity(18)),
      90,
      "upper floor reachable",
    );
  });
});

Deno.test("R_AliasLightPoint stays black when the retry finds nothing either", () => {
  // origin 20 under a floor at 4: the retry starts at -12, still under it
  withWorld(floorAt(4, 60), () => {
    assertEqual(gl_rmain.rAliasLightPoint(aliasEntity(-20)), 0, "black");
  });
});

// R_SetupAliasLighting: id's alias-model lighting (gl_rmain.c) carrying
// QuakeSpasm's lightcolor, so .lit maps tint alias models. Without a .lit the
// shade must equal id's scalar shadelight exactly. Every world here is
// synthetic: commercial data must never be committed.

// One lightmapped floor at height 0, 128x128 units around the origin, every
// luxel `rgb` in light style 0. A single value gives a mono map.
function floor(rgb) {
  const plane = { type: 2, normal: new Float32Array([0, 0, 1]), dist: 0 };
  const lit = rgb.length === 3;
  const samples = new Uint8Array(9 * 9 * rgb.length);
  for (let i = 0; i < samples.length; i++) samples[i] = rgb[i % rgb.length];
  const surface = {
    flags: 0,
    plane: plane,
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [-64, -64],
    lmshift: 4,
    extents: [128, 128],
    samples: samples,
    rgbsamples: lit,
    sampleOffset: 0,
    styles: [0, 255, 255, 255],
  };
  const node = {
    contents: 0,
    plane: plane,
    children: [LEAF, LEAF],
    firstsurface: 0,
    numsurfaces: 1,
  };
  return { lightdata: new Uint8Array(1), nodes: [node], surfaces: [surface] };
}

function aliasEntityAliasTint(name = "progs/test.mdl") {
  return {
    origin: new Float32Array([0, 0, 10]),
    angles: new Float32Array([0, 45, 0]),
    model: {
      name: name,
      fulllight: quakeClientAssets.fullLightModels.includes(name),
      maxs: new Float32Array([16, 16, 16]),
    },
  };
}

// Runs fn with the given world, view entity, player count and dlights
// ({ origin, radius }), restoring the client state afterwards.
function withClient(
  { world, viewent = null, maxclients = 1, dlights = [], overbright = 0 },
  fn,
) {
  const saved = {
    overbright: glquake.gl_overbright_models.value,
    worldmodel: cl.worldmodel,
    viewent: cl.viewent,
    maxclients: cl.maxclients,
    time: cl.time,
    style: glquake.dLightStyleValue[0],
  };
  const savedDlights = clDlights.map((d) => ({
    origin: Float32Array.from(d.origin),
    radius: d.radius,
    die: d.die,
  }));
  try {
    // id's clamps unless a test asks for gl_overbright_models
    glquake.gl_overbright_models.value = overbright;
    cl.worldmodel = world;
    cl.viewent = viewent;
    cl.maxclients = maxclients;
    cl.time = 10;
    glquake.dLightStyleValue[0] = 256;
    for (let i = 0; i < MAX_DLIGHTS; i++) clDlights[i].die = 0;
    dlights.forEach((d, i) => {
      clDlights[i].origin.set(d.origin);
      clDlights[i].radius = d.radius;
      clDlights[i].die = 20;
      clDlights[i].color.set(d.color ?? [1, 1, 1]);
    });
    fn();
  } finally {
    glquake.gl_overbright_models.value = saved.overbright;
    cl.worldmodel = saved.worldmodel;
    cl.viewent = saved.viewent;
    cl.maxclients = saved.maxclients;
    cl.time = saved.time;
    glquake.dLightStyleValue[0] = saved.style;
    savedDlights.forEach((d, i) => {
      clDlights[i].origin.set(d.origin);
      clDlights[i].radius = d.radius;
      clDlights[i].die = d.die;
      clDlights[i].color.fill(1);
    });
  }
}

// The scalar shadelight of rDrawAliasModel before .lit support: id's
// gl_rmain.c lighting block, transcribed. `adds` are the dlights'
// radius - distance, in order.
function idShadelight(
  light,
  { gun = false, player = false, flame = false, adds = [] },
) {
  let ambientlight, shadelight;
  ambientlight = shadelight = light;
  if (gun && ambientlight < 24) {
    ambientlight = shadelight = 24;
  }
  for (const add of adds) {
    if (add > 0) {
      ambientlight += add;
      shadelight += add;
    }
  }
  if (ambientlight > 128) {
    ambientlight = 128;
  }
  if (ambientlight + shadelight > 192) {
    shadelight = 192 - ambientlight;
  }
  if (player && ambientlight < 8) {
    ambientlight = shadelight = 8;
  }
  if (flame) {
    ambientlight = shadelight = 256;
  }
  return shadelight / 200.0;
}

function shade(e) {
  const dots = gl_rmain.rSetupAliasLighting(e);
  return { dots, c: gl_rmain.shadecolor };
}

// dlight above the entity at `dist` units, so add = radius - dist
function dlightAt(dist, radius) {
  return { origin: [0, 0, 10 + dist], radius: radius };
}

Deno.test("R_SetupAliasLighting: without a .lit the shade is id's shadelight exactly", () => {
  const cases = [];
  // plain, the clamp's three ranges (<= 96, (96, 128], > 128)
  for (const light of [0, 5, 23, 24, 60, 96, 97, 110, 128, 129, 200, 255]) {
    cases.push({ light, opts: {} });
  }
  // gun floor before a dlight, and with a non-integer dlight add
  cases.push({ light: 0, opts: { gun: true }, dlights: [dlightAt(0, 10)] });
  cases.push({
    light: 3,
    opts: { gun: true },
    dlights: [dlightAt(0.3, 17.7), dlightAt(1.1, 40.25)],
  });
  cases.push({
    light: 30,
    opts: { gun: true },
    dlights: [dlightAt(2.7, 100.9)],
  });
  // dlights pushing into each clamp range
  cases.push({ light: 70, opts: {}, dlights: [dlightAt(0.6, 33.3)] });
  cases.push({
    light: 90,
    opts: {},
    dlights: [dlightAt(1.3, 80.1), dlightAt(0.2, 9.9)],
  });
  // a player below 8, and one clamped
  cases.push({ light: 2, opts: { player: true } });
  cases.push({
    light: 2,
    opts: { player: true },
    dlights: [dlightAt(0.4, 3.1)],
  });
  cases.push({ light: 150, opts: { player: true } });
  // torches
  cases.push({
    light: 40,
    opts: { flame: true },
    dlights: [dlightAt(0.5, 20.5)],
  });

  for (const { light, opts, dlights = [] } of cases) {
    const e = aliasEntityAliasTint(
      opts.flame ? "progs/flame2.mdl" : "progs/test.mdl",
    );
    const viewent = opts.gun ? e : null;
    if (opts.player) e._entityIndex = 1;
    withClient({
      world: floor([light]),
      viewent,
      maxclients: opts.player ? 4 : 1,
      dlights,
    }, () => {
      // each dlight's add, computed as scene_passes.ts does
      const adds = dlights.map((_d, i) => {
        const dist = [0, 0, 0];
        vectorSubtract(e.origin, clDlights[i].origin, dist);
        return clDlights[i].radius - vectorLength(dist);
      });
      const expected = idShadelight(light, { ...opts, adds });
      const { dots, c } = shade(e);
      const label = `light ${light} ${JSON.stringify(opts)} adds ${
        adds.join(",")
      }`;
      assertEqual(
        dots,
        rAvertexNormalDots[2],
        `${label}: shadedots row for yaw 45`,
      );
      assertEqual(c[0], expected, `${label}: r`);
      assertEqual(c[1], expected, `${label}: g`);
      assertEqual(c[2], expected, `${label}: b`);
    });
  }
});

Deno.test("R_SetupAliasLighting: a .lit tints the shade", () => {
  withClient({ world: floor([80, 40, 20]) }, () => {
    const { c } = shade(aliasEntityAliasTint());
    assertEqual(c[0], 80 / 200, "r");
    assertEqual(c[1], 40 / 200, "g");
    assertEqual(c[2], 20 / 200, "b");
  });
});

Deno.test("R_SetupAliasLighting: a coloured shade over the clamp keeps its hue", () => {
  // mean 120 (ambient 120 + shade 120 > 192): id clamps shadelight to 72
  withClient({ world: floor([240, 90, 30]) }, () => {
    const { c } = shade(aliasEntityAliasTint());
    const k = 72 / 120;
    assertNear(c[0], 240 * k / 200, 1e-9, "r");
    assertNear(c[1], 90 * k / 200, 1e-9, "g");
    assertNear(c[2], 30 * k / 200, 1e-9, "b");
  });
});

Deno.test("R_SetupAliasLighting: a coloured dlight tints the shade", () => {
  // the 2021 quad glow: a blue dlight adding 20 lifts shadelight by 20 and
  // each channel by 20 times its colour (QuakeSpasm R_SetupAliasLighting)
  const blue = Object.assign(dlightAt(0, 20), { color: [0.25, 0.25, 1] });
  withClient({ world: floor([30, 30, 30]), dlights: [blue] }, () => {
    const { c } = shade(aliasEntityAliasTint());
    assertNear(c[0], 35 / 200, 1e-9, "r");
    assertNear(c[1], 35 / 200, 1e-9, "g");
    assertNear(c[2], 50 / 200, 1e-9, "b");
  });
});

Deno.test("R_SetupAliasLighting: floors and dlights lift every channel alike", () => {
  // gun in a dim red light: mean 3 (rLightPoint's integer mean), lifted to
  // 24 by adding 21 to each channel, then a white dlight adds 10 to each
  const e = aliasEntityAliasTint();
  withClient({
    world: floor([9, 0, 0]),
    viewent: e,
    dlights: [dlightAt(0, 10)],
  }, () => {
    const { c } = shade(e);
    assertNear(c[0], (9 + 21 + 10) / 200, 1e-9, "r");
    assertNear(c[1], (0 + 21 + 10) / 200, 1e-9, "g");
    assertNear(c[2], (0 + 21 + 10) / 200, 1e-9, "b");
  });

  // player in near darkness: mean 1 lifted to 8
  const p = aliasEntityAliasTint();
  p._entityIndex = 1;
  withClient({ world: floor([0, 3, 0]), maxclients: 4 }, () => {
    const { c } = shade(p);
    assertNear(c[0], 7 / 200, 1e-9, "r");
    assertNear(c[1], 10 / 200, 1e-9, "g");
    assertNear(c[2], 7 / 200, 1e-9, "b");
  });

  // torches stay white
  withClient({ world: floor([200, 10, 10]) }, () => {
    const { c } = shade(aliasEntityAliasTint("progs/flame.mdl"));
    assertEqual(c[0], 256 / 200, "flame r");
    assertEqual(c[1], 256 / 200, "flame g");
    assertEqual(c[2], 256 / 200, "flame b");
  });

  // gl_fullbrights 0: the torch is lit as any model
  const saved = glquake.gl_fullbrights.value;
  try {
    glquake.gl_fullbrights.value = 0;
    withClient({ world: floor([60]) }, () => {
      const { c } = shade(aliasEntityAliasTint("progs/flame.mdl"));
      assertEqual(c[0], 60 / 200, "flame lit normally");
    });
  } finally {
    glquake.gl_fullbrights.value = saved;
  }
});

Deno.test("R_SetupAliasLighting: gl_overbright_models clamps the sum at 288 and lights torches", () => {
  // under 96 a channel: id's shade, unclamped
  withClient({ world: floor([60]), overbright: 1 }, () => {
    const { c } = shade(aliasEntityAliasTint());
    assertEqual(c[0], 60 / 200, "dim r");
    assertEqual(c[2], 60 / 200, "dim b");
  });

  // mono 200: QuakeSpasm scales the sum 600 to 288 (96 each), where id gives
  // 192 - 128 = 64
  withClient({ world: floor([200]), overbright: 1 }, () => {
    const { c } = shade(aliasEntityAliasTint());
    assertNear(c[0], 96 / 200, 1e-9, "bright r");
    assertNear(c[1], 96 / 200, 1e-9, "bright g");
  });

  // a coloured shade keeps its hue
  withClient({ world: floor([240, 90, 30]), overbright: 1 }, () => {
    const { c } = shade(aliasEntityAliasTint());
    const k = 288 / 360;
    assertNear(c[0], 240 * k / 200, 1e-9, "hue r");
    assertNear(c[1], 90 * k / 200, 1e-9, "hue g");
    assertNear(c[2], 30 * k / 200, 1e-9, "hue b");
  });

  // no flame hack: the torch is lit as any model, its fullbrights do the rest
  withClient({ world: floor([60]), overbright: 1 }, () => {
    const { c } = shade(aliasEntityAliasTint("progs/flame.mdl"));
    assertEqual(c[0], 60 / 200, "flame lit normally");
  });
});

Deno.test("R_SetupAliasLighting: gl_overbright_models floors the gun and players after the dlights", () => {
  // black, with a dlight adding 20: id's order would give 24 + 20, QuakeSpasm
  // only lifts a sum under 72
  const e = aliasEntityAliasTint();
  withClient({
    world: floor([0]),
    viewent: e,
    dlights: [dlightAt(0, 20)],
    overbright: 1,
  }, () => {
    assertNear(shade(e).c[0], 24 / 200, 1e-9, "gun floor after the dlight");
  });

  // a dim blue dlight: channel sum 12 + 12 + 24 floors, 2 + 2 + 8 does not
  const player = aliasEntityAliasTint();
  player._entityIndex = 1;
  const blue = Object.assign(dlightAt(0, 8), { color: [0.25, 0.25, 1] });
  withClient({
    world: floor([0]),
    maxclients: 4,
    dlights: [blue],
    overbright: 1,
  }, () => {
    const { c } = shade(player);
    assertNear(c[0], 6 / 200, 1e-9, "player r");
    assertNear(c[2], 12 / 200, 1e-9, "player b");
  });
});

// Dynamic light rendering under gl_flashblend 1 uses lightweight additive
// corona Sprites capped by gl_dlightcap, with zero PointLights and zero
// shader-bucket padding.
Deno.test("R_DlightCap clamps gl_dlightcap between 1 and MAX_DLIGHTS", () => {
  const oldCap = gl_rmain.gl_dlightcap.value;
  try {
    for (
      const [val, expected] of [
        [0, 1],
        [-5, 1],
        [1, 1],
        [4, 4],
        [10, 10],
        [64, 64],
        [500, 64],
      ]
    ) {
      gl_rmain.gl_dlightcap.value = val;
      assertEqual(gl_rmain.rDlightCap(), expected, "cap for " + val);
    }
  } finally {
    gl_rmain.gl_dlightcap.value = oldCap;
  }
});

Deno.test("R_RenderDlights uses additive coronas with zero PointLights and no filler buckets", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  function render(active) {
    for (let i = 0; i < clDlights.length; i++) {
      const light = clDlights[i];
      light.die = i < active ? 11 : 0;
      light.radius = i < active ? 200 : 0;
      light.minlight = 0;
      light.origin.set([1000, 1000, 1000]);
    }

    gl_rlight.rRenderDlights(clFrame, scene);

    let sprites = 0;
    let pointLights = 0;
    for (const child of scene.children) {
      if (child instanceof THREE.Sprite) sprites++;
      if (child instanceof THREE.PointLight) pointLights++;
    }

    return { total: scene.children.length, sprites, pointLights };
  }

  try {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;

    for (const active of [0, 1, 3, 5, 20, 64, 2, 0]) {
      const result = render(active);
      assertEqual(result.pointLights, 0, "zero PointLights for " + active);
      assertEqual(result.sprites, active, "exact corona count for " + active);
      assertEqual(result.total, active, "no filler lights for " + active);
    }

    // A light that has died is not counted
    render(2);
    clDlights[1].die = 9;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 1, "dead corona detached");
    assertEqual(gl_rmain.rCountRenderedDlights(), 1, "dead light not counted");

    // gl_flashblend 0 draws no coronas
    glquake.gl_flashblend.value = 0;
    assertEqual(
      gl_rmain.rCountRenderedDlights(),
      0,
      "no count without flashblend",
    );
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 0, "coronas removed without flashblend");

    glquake.gl_flashblend.value = 1;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 1, "corona back with flashblend 1");
  } finally {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    gl_rlight.rRenderDlights(clFrame, scene);

    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    clDlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
  }
});

function assertVec(actual, expected, message) {
  for (let i = 0; i < 3; i++) {
    assertNear(actual[i], expected[i], 1e-5, message + "[" + i + "]");
  }
}

// Runs fn with the view looking along +x (forward), right = -y, up = +z,
// or with the given vectors, and restores the view afterwards.
function withView(forward, right, up, origin, fn) {
  const saved = [vpn, vright, vup, rOrigin].map((v) => new Float32Array(v));
  vpn.set(forward);
  vright.set(right);
  vup.set(up);
  rOrigin.set(origin);
  try {
    fn();
  } finally {
    vpn.set(saved[0]);
    vright.set(saved[1]);
    vup.set(saved[2]);
    rOrigin.set(saved[3]);
  }
}

function entity(origin, angles) {
  return { origin: new Float32Array(origin), angles: new Float32Array(angles) };
}

const up = new Float32Array(3);

const right = new Float32Array(3);

Deno.test("SPR_VP_PARALLEL uses the view axes", () => {
  withView([0.6, 0, -0.8], [0, -1, 0], [0.8, 0, 0.6], [0, 0, 0], () => {
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_VP_PARALLEL,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0.8, 0, 0.6], "up");
    assertVec(right, [0, -1, 0], "right");
  });
});

Deno.test("SPR_VP_PARALLEL_UPRIGHT keeps up vertical and right in the view plane", () => {
  // looking along +x and down 36.87 degrees
  withView([0.8, 0, -0.6], [0, -1, 0], [0.6, 0, 0.8], [0, 0, 0], () => {
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_VP_PARALLEL_UPRIGHT,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    assertVec(right, [0, -1, 0], "right");
  });

  // within 1 degree of straight down: not drawn, as in WinQuake r_sprite.c
  withView([0, 0, -1], [0, -1, 0], [1, 0, 0], [0, 0, 0], () => {
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_VP_PARALLEL_UPRIGHT,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      false,
      "skipped looking down",
    );
  });
});

Deno.test("SPR_FACING_UPRIGHT faces the viewer, whatever the view direction", () => {
  // sprite at +y of the viewer; the view direction doesn't matter
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_FACING_UPRIGHT,
        entity([0, 100, 50], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    // perpendicular to the viewer->sprite line, horizontal
    assertVec(right, [1, 0, 0], "right");

    // directly above the viewer: not drawn
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_FACING_UPRIGHT,
        entity([0, 0, 100], [0, 0, 0]),
        up,
        right,
      ),
      false,
      "skipped overhead",
    );
  });
});

Deno.test("SPR_ORIENTED takes its axes from the entity angles", () => {
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    // yaw 90: forward +y, right +x
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_ORIENTED,
        entity([0, 0, 0], [0, 90, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    assertVec(right, [1, 0, 0], "right");
  });
});

Deno.test("SPR_VP_PARALLEL_ORIENTED rotates the view axes by the roll", () => {
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    assertEqual(
      gl_rmain.rSpriteAxes(
        types_mod.SPR_VP_PARALLEL_ORIENTED,
        entity([0, 0, 0], [0, 0, 90]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    // right = vright * cos + vup * sin, up = -vright * sin + vup * cos
    assertVec(right, [0, 0, 1], "right");
    assertVec(up, [0, 1, 0], "up");
  });
});

Deno.test("an unknown sprite type is not drawn", () => {
  assertEqual(
    gl_rmain.rSpriteAxes(99, entity([0, 0, 0], [0, 0, 0]), up, right),
    false,
    "unknown type",
  );
});

Deno.test("oriented sprites get their own material with a decal polygon offset", () => {
  const texture = {};
  const normal = gl_rmain.rSpriteMaterial(texture, false);
  const decal = gl_rmain.rSpriteMaterial(texture, true);
  assertEqual(normal === decal, false, "separate materials");
  assertEqual(
    gl_rmain.rSpriteMaterial(texture, true),
    decal,
    "decal material cached",
  );
  assertEqual(decal.polygonOffset, true, "decal polygon offset");
  assertEqual(decal.polygonOffsetFactor, -1, "decal offset factor");
  assertEqual(decal.polygonOffsetUnits, -1, "decal offset units");
  assertEqual(
    normal.polygonOffset === true,
    false,
    "no offset on normal sprites",
  );
});

// rInit's console prints are whole lines, so neither runs into the next one.

Deno.test("R_Init prints whole lines", () => {
  const printed = [];
  conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
  try {
    gl_rmain.rInit();
  } finally {
    conSetPrintFunctions(null, null);
  }

  const lines = printed.filter((text) => text.startsWith("R_Init"));
  if (lines.length === 0) throw new Error("R_Init printed nothing");
  const broken = lines.filter((text) => !text.endsWith("\n"));
  if (broken.length !== 0) {
    throw new Error("unterminated: " + JSON.stringify(broken));
  }
});

Deno.test("gl_clear defaults to 1, and an off-screen view clears colour whatever it says", async () => {
  assertEqual(glquake.gl_clear.value, 1, "QuakeSpasm and Ironwail default");

  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { rPostprocessBeginView, rPostprocessEndView } = await import(
    "../../src/render/post_process.ts"
  );
  const calls = [];
  const fake = {
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: () => {},
    clear: (color, depth) => calls.push([color, depth]),
  };
  const oldRenderer = vidState.renderer;
  const oldClear = glquake.gl_clear.value;
  try {
    vidState.renderer = fake;
    glquake.gl_clear.value = 0;

    rPostprocessBeginView(fake, false, 0, 0);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "false,true", "canvas view: depth only");

    rPostprocessBeginView(fake, true, 8, 8);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "true,true", "target view: colour too");
    gl_rmain.rClear(true);
    assertEqual(
      calls.pop().join(),
      "true,true",
      "a later view into a target of its own clears it too",
    );
    rPostprocessEndView(fake);

    // a CSQC program's later view keeps what the canvas holds, even with
    // gl_clear on
    glquake.gl_clear.value = 1;
    rPostprocessBeginView(fake, false, 0, 0);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "true,true", "the first view clears");
    gl_rmain.rClear(true);
    assertEqual(
      calls.pop().join(),
      "false,true",
      "a view over one: depth only",
    );
  } finally {
    rPostprocessBeginView(fake, false, 0, 0);
    vidState.renderer = oldRenderer;
    glquake.gl_clear.value = oldClear;
  }
});

Deno.test("rClear fills with the palette colour r_clearcolor names", async () => {
  assertEqual(glquake.r_clearcolor.value, 2, "QuakeSpasm and Ironwail default");

  const { vidState, d8to24table } = await import(
    "../../src/platform/vid_state.ts"
  );
  const colours = [];
  const fake = {
    setClearColor: (c) => colours.push(c),
    clear: () => {},
  };
  const oldRenderer = vidState.renderer;
  const oldClear = glquake.gl_clear.value;
  const oldColour = glquake.r_clearcolor.value;
  const oldEntry = d8to24table[6];
  try {
    vidState.renderer = fake;
    glquake.gl_clear.value = 1;
    d8to24table[6] = (255 << 24) | (0x33 << 16) | (0x22 << 8) | 0x11; // r g b
    glquake.r_clearcolor.value = 6 + 256; // (int)value & 0xFF
    gl_rmain.rClear();
    assertEqual(colours.pop(), 0x112233, "palette index 6 as 0xRRGGBB");
  } finally {
    d8to24table[6] = oldEntry;
    vidState.renderer = oldRenderer;
    glquake.gl_clear.value = oldClear;
    glquake.r_clearcolor.value = oldColour;
  }
});

// QuakeSpasm and Ironwail gl_rmain.c. id's 4096 clips the sky of large maps.
Deno.test("R_SetupGL takes the far plane from gl_farclip", () => {
  gl_rmisc.rInit();
  const oldString = gl_rmain.gl_farclip.string;
  const defaultString = gl_rmain.gl_farclip.defaultString;
  const oldRect = { ...rRefdef.vrect };
  const oldFovY = rRefdef.fovY;
  rRefdef.vrect.x = 0;
  rRefdef.vrect.y = 0;
  rRefdef.vrect.width = 320;
  rRefdef.vrect.height = 200;
  rRefdef.fovY = 70;

  try {
    cvar.cvarSet("gl_farclip", defaultString);
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.near, 4, "near on creation");
    assertEqual(rState.camera.far, 65536, "far on creation");

    cvar.cvarSet("gl_farclip", "4096");
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.far, 4096, "far after gl_farclip 4096");
  } finally {
    cvar.cvarSet("gl_farclip", oldString);
    Object.assign(rRefdef.vrect, oldRect);
    rRefdef.fovY = oldFovY;
  }
});

Deno.test("R_SetupGL puts the r_waterwarp 2 FOV scales on the camera", () => {
  gl_rmisc.rInit();
  const oldRect = { ...rRefdef.vrect };
  const oldFovY = rRefdef.fovY;
  rRefdef.vrect.x = 0;
  rRefdef.vrect.y = 0;
  rRefdef.vrect.width = 320;
  rRefdef.vrect.height = 200;
  rRefdef.fovY = 70;
  const oldX = rState.fovScaleX;
  const oldY = rState.fovScaleY;

  try {
    rState.fovScaleX = 1;
    rState.fovScaleY = 1;
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.fov, 70, "fov unscaled");
    assertEqual(rState.camera.aspect, 1.6, "aspect unscaled");

    rState.fovScaleX = 0.97;
    rState.fovScaleY = 1.03;
    gl_rmain.rSetupGL();
    const tanY = Math.tan(70 * Math.PI / 360) * 1.03;
    assertNear(
      Math.tan(rState.camera.fov * Math.PI / 360),
      tanY,
      1e-9,
      "tan( fov_y / 2 ) scaled by 1.03",
    );
    // the width scales by 0.97, whatever the height does
    const tanX = Math.tan(rState.camera.fov * Math.PI / 360) *
      rState.camera.aspect;
    assertNear(
      tanX,
      Math.tan(70 * Math.PI / 360) * 1.6 * 0.97,
      1e-9,
      "tan( fov_x / 2 ) by 0.97",
    );
  } finally {
    rState.fovScaleX = oldX;
    rState.fovScaleY = oldY;
    gl_rmain.rSetupGL();
    Object.assign(rRefdef.vrect, oldRect);
    rRefdef.fovY = oldFovY;
  }
});

Deno.test("R_SetupFrame wobbles the FOV with r_waterwarp 2 in a liquid and resets it after", () => {
  const oldFrame = rBound.rFrame;
  const oldLeaf = rState.rViewLeaf;
  const oldWarp = r_waterwarp.value;
  const oldX = rState.fovScaleX;
  const oldY = rState.fovScaleY;
  const time = 0.5;
  const frame = {
    maxclients: 1,
    forceunderwater: false,
    time,
    lightstyles: [],
  };

  try {
    rBound.rFrame = frame;
    r_waterwarp.value = 2;
    rState.rViewLeaf = { contents: CONTENTS_WATER };
    gl_rmain.rSetupFrame();
    assertNear(
      rState.fovScaleX,
      0.97 + Math.sin(time * 1.5) * 0.03,
      1e-12,
      "x",
    );
    assertNear(
      rState.fovScaleY,
      1.03 - Math.sin(time * 1.5) * 0.03,
      1e-12,
      "y",
    );

    rState.rViewLeaf = { contents: CONTENTS_EMPTY };
    gl_rmain.rSetupFrame();
    assertEqual(rState.fovScaleX, 1, "x reset leaving the liquid");
    assertEqual(rState.fovScaleY, 1, "y reset leaving the liquid");

    frame.forceunderwater = true;
    gl_rmain.rSetupFrame();
    assertEqual(rState.fovScaleX !== 1, true, "forced underwater in air");

    frame.forceunderwater = false;
    rState.rViewLeaf = { contents: CONTENTS_WATER };
    r_waterwarp.value = 1;
    gl_rmain.rSetupFrame();
    assertEqual(rState.fovScaleX, 1, "r_waterwarp 1 is the screen warp");
  } finally {
    rBound.rFrame = oldFrame;
    rState.rViewLeaf = oldLeaf;
    r_waterwarp.value = oldWarp;
    rState.fovScaleX = oldX;
    rState.fovScaleY = oldY;
  }
});

Deno.test("rPolyBlendWarmupMesh shares the material and geometry rPolyBlend draws", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const scenes = [];
  const fake = { render: (scene) => scenes.push(scene) };
  const oldRenderer = vidState.renderer;
  const oldBlend = glquake.gl_polyblend.value;
  const oldVBlend = Float32Array.from(clFrame.vBlend);
  try {
    vidState.renderer = fake;
    glquake.gl_polyblend.value = 1;
    clFrame.vBlend.set([0.5, 0.25, 0, 0.5]);

    const warm = gl_rmain.rPolyBlendWarmupMesh();
    assertEqual(warm, gl_rmain.rPolyBlendWarmupMesh(), "one warm-up mesh");
    assertEqual(warm.frustumCulled, false, "never culled");

    gl_rmain.rPolyBlend();
    assertEqual(scenes.length, 1, "the blend draws");
    const drawn = scenes[0].children[0];
    assertEqual(drawn !== warm, true, "the warm-up has its own mesh");
    assertEqual(warm.material, drawn.material, "the same material");
    assertEqual(warm.geometry, drawn.geometry, "the same geometry");
  } finally {
    vidState.renderer = oldRenderer;
    glquake.gl_polyblend.value = oldBlend;
    clFrame.vBlend.set(oldVBlend);
  }
});

Deno.test("r_pos prints the origin and angles truncated, as Ironwail", () => {
  assertEqual(glquake.r_pos.string, "0", "off by default");
  assertEqual(
    gl_rmain.rPosLine([480.9, -1.5, 24.2], [10.7, -90.9, 0]),
    "x 480 y -1 z 24 (pitch 10 yaw -90 roll 0)\n",
    "(int) casts truncate toward zero",
  );
});

Deno.test("R_SetupAliasLighting: a CSQC program's light replaces the light of the world and the dlights", () => {
  const given = [0, 0, 1, 0.5, 0.25, 1, 0.2, 0.2, 0.2];
  for (const overbright of [0, 1]) {
    withClient({
      world: floor([200]),
      overbright,
      dlights: [dlightAt(0, 100)],
    }, () => {
      const e = aliasEntityAliasTint();
      e.lightKnown = true;
      e.lightGiven = Float32Array.from(given);
      const { dots, c } = shade(e);
      const k = overbright === 1 ? 0.5 : 1;
      assertNear(c[0], (0.5 + 0.1) * k, 1e-6, "r is avg plus half the range");
      assertNear(c[1], (0.25 + 0.1) * k, 1e-6, "g");
      assertNear(c[2], (1 + 0.1) * k, 1e-6, "b");
      assertEqual(dots.length > 0, true, "a shadedots row is returned");
    });
  }
});

Deno.test("a frame's first view steps the legacy particles into the scene's pools", async () => {
  const { rInitParticles, rSetParticleScene } = await import(
    "../../src/render/particles/points.ts"
  );
  const { rClearParticles, rParticleExplosion } = await import(
    "../../src/render/particles/fx_particles.ts"
  );
  const { threeScene } = await import("../../src/render/scene_tables.ts");
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldScene = rState.scene;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();
  const pools = threeScene.tables.particles;

  try {
    rInitParticles();
    rSetParticleScene(scene);
    rState.scene = scene;
    cl.time = 10;
    cl.oldtime = 9.9;
    rParticleExplosion(new Float32Array([0, 0, 0]));
    pools.count = 0;

    gl_rmain.rDrawFirstViewParticles();
    assertEqual(pools.count > 0, true, "the step wrote the live particles");
    const before = pools.position.slice(0, pools.count * 3);

    gl_rmain.rDrawFirstViewParticles();
    let moved = false;
    for (let i = 0; i < before.length; i++) {
      if (pools.position[i] !== before[i]) moved = true;
    }
    assertEqual(moved, true, "the next frame's step moved them");
  } finally {
    rClearParticles();
    gl_rmain.rDrawFirstViewParticles();
    rState.scene = oldScene;
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});
