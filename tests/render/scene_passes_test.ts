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
const { rRenderDlights } = await import("../../src/render/dynamic_light.ts");
const { TR_BindClient, TR_RenderDlights, clFrame } = await import(
  "../support/render_bind.ts"
);
const { threeTables } = await import("../../src/render/scene_tables.ts");
const { gameClientState } = await import(
  "../../src/host/game_client.ts"
);
const { createQuakeClient } = await import("../../src/games/quake/client.ts");
TR_BindClient();
const { rAvertexNormalDots } = await import("../../src/render/normal_dots.ts");
const { vectorSubtract, vectorLength } = await import(
  "../../src/sim/mathlib.ts"
);
const { gl_dlightcap, rDlightCap } = await import(
  "../../src/render/frontend/coronas.ts"
);
const THREE = await import("three");
const { rState } = await import("../../src/render/render_state.ts");
const { threeScene } = await import("../../src/render/three_scene.ts");
const { instancesAddViewModels } = await import(
  "../../src/render/frontend/instances.ts"
);
const gl_rmisc = await import("../../src/render/startup.ts");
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
  const { instances } = threeScene.tables;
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
    instancesAddViewModels(instances, clFrame);
    assertEqual(modelReads, 0, "chase viewmodel suppression");

    cvar.cvarSet("chase_active", "0");
    assertEqual(view.vDrawViewModel(), true, "first person");
    clFrame.drawviewmodel = view.vDrawViewModel();
    instancesAddViewModels(instances, clFrame);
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

Deno.test("R_DrawEntitiesOnList leaves the weapon's and the mirror body's rows to their own passes", async () => {
  const port = await import("../../src/platform/ports/scene_port.ts");
  const { drawCachePeek } = await import("../../src/render/draw_cache.ts");
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  try {
    t.count = 2;
    t.kind.fill(port.INSTANCE_ALIAS, 0, 2);
    t.flags.set([port.INSTANCE_VIEWMODEL, port.INSTANCE_MIRROR_ONLY]);
    t.key.set([9001, 9002]);
    gl_rmain.rDrawEntitiesOnList();
    assertEqual(drawCachePeek(9001), null, "the weapon");
    assertEqual(drawCachePeek(9002), null, "the mirror's body");
  } finally {
    t.flags.fill(0, 0, 2);
    t.count = oldCount;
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
  const oldCap = gl_dlightcap.value;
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
      gl_dlightcap.value = val;
      assertEqual(rDlightCap(), expected, "cap for " + val);
    }
  } finally {
    gl_dlightcap.value = oldCap;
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

    TR_RenderDlights(scene);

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
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "dead corona detached");
    assertEqual(threeScene.tables.coronas.count, 1, "dead light not counted");

    // gl_flashblend 0 draws no coronas
    glquake.gl_flashblend.value = 0;
    TR_RenderDlights(scene);
    assertEqual(threeScene.tables.coronas.count, 0, "none without flashblend");
    assertEqual(scene.children.length, 0, "coronas removed without flashblend");

    glquake.gl_flashblend.value = 1;
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "corona back with flashblend 1");

    // the table's place, size and display colour
    const { coronas } = threeScene.tables;
    coronas.origin.set([1, 2, 3]);
    coronas.radius[0] = 35;
    coronas.color.set([1, 0.5, 0.2]);
    rRenderDlights(coronas, scene);
    const [corona] = scene.children;
    assertEqual(corona.position.toArray().join(), "1,2,3", "place");
    assertEqual(corona.scale.x, 70, "its diameter");
    assertEqual(
      corona.material.userData.uTint.value.getHexString(),
      "ff8033",
      "colour",
    );
  } finally {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    TR_RenderDlights(scene);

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
  let alpha = 1;
  const alphas = []; // the clear colour's alpha at each clear
  let viewport = null;
  const viewports = []; // the viewport set before each clear, if one was
  const fake = {
    autoClear: true,
    setClearColor: (_color, a) => alpha = a,
    setRenderTarget: () => {},
    getDrawingBufferSize: (out) => out.set(640, 400),
    getPixelRatio: () => 1,
    setViewport: (...args) => viewport = args,
    clear: (color, depth) => {
      calls.push([color, depth]);
      alphas.push(alpha);
      viewports.push(viewport);
      viewport = null;
    },
  };
  const { threeTables } = await import("../../src/render/scene_tables.ts");
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const oldClear = glquake.gl_clear.value;
  const oldVrect = Array.from(view.vrect);
  const oldScale = view.vrectScale;
  try {
    vidState.renderer = fake;
    glquake.gl_clear.value = 0;

    rPostprocessBeginView(fake, false, 0, 0);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "false,true", "canvas view: depth only");
    assertEqual(viewports.at(-1), null, "for the whole canvas");

    rPostprocessBeginView(fake, true, 8, 8);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "true,true", "target view: colour too");
    gl_rmain.rClear(true);
    assertEqual(
      calls.pop().join(),
      "true,true",
      "a later view into a target of its own clears it too",
    );
    // the world or 2D under a view with VF_DRAWWORLD 0 shows through it
    view.drawworld = false;
    gl_rmain.rClear(true);
    assertEqual(calls.pop().join(), "true,true", "no world: colour too");
    assertEqual(alphas.at(-1), 0, "to transparent");
    assertEqual(alpha, 1, "the clear colour is put back");
    view.drawworld = true;
    rPostprocessEndView(fake);

    // a CSQC program's later view keeps what the canvas holds, even with
    // gl_clear on
    glquake.gl_clear.value = 1;
    rPostprocessBeginView(fake, false, 0, 0);
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "true,true", "the first view clears");
    assertEqual(viewports.at(-1), null, "the whole canvas");
    view.vrect.set([320, 100, 160, 200]);
    view.vrectScale = 1;
    gl_rmain.rClear(true);
    // three.js's clear copies its frame buffer to the canvas in the viewport,
    // over the 2D there
    assertEqual(
      viewports.at(-1).join(),
      "319,99,162,201",
      "in the view's rectangle alone",
    );
    assertEqual(
      calls.pop().join(),
      "false,true",
      "a view over one: depth only",
    );

    // a CSQC view with VF_DRAWWORLD 0 (the view record's drawworld) keeps
    // the colour behind it (in WebXR, where it has no target)
    view.drawworld = false;
    gl_rmain.rClear();
    assertEqual(calls.pop().join(), "false,true", "no world: depth only");
  } finally {
    view.drawworld = true;
    view.vrect.set(oldVrect);
    view.vrectScale = oldScale;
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
  // the view record, which rSetupGL reads
  const view = threeTables.view;
  const oldRect = Int32Array.from(view.vrect);
  const oldFovY = view.fovY;
  view.vrect.set([0, 0, 320, 200]);
  view.fovY = 70;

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
    view.vrect.set(oldRect);
    view.fovY = oldFovY;
  }
});

Deno.test("R_SetupGL puts the r_waterwarp 2 FOV scales on the camera", () => {
  gl_rmisc.rInit();
  // the view record, which rSetupGL reads
  const view = threeTables.view;
  const oldRect = Int32Array.from(view.vrect);
  const oldFovY = view.fovY;
  view.vrect.set([0, 0, 320, 200]);
  view.fovY = 70;
  const oldX = view.fovScaleX;
  const oldY = view.fovScaleY;

  try {
    view.fovScaleX = 1;
    view.fovScaleY = 1;
    gl_rmain.rSetupGL();
    assertEqual(rState.camera.fov, 70, "fov unscaled");
    assertEqual(rState.camera.aspect, 1.6, "aspect unscaled");

    view.fovScaleX = 0.97;
    view.fovScaleY = 1.03;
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
    view.fovScaleX = oldX;
    view.fovScaleY = oldY;
    gl_rmain.rSetupGL();
    view.vrect.set(oldRect);
    view.fovY = oldFovY;
  }
});

Deno.test("rPolyBlendWarmupMesh shares the material and geometry rPolyBlend draws", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const scenes = [];
  const fake = { render: (scene) => scenes.push(scene) };
  const oldRenderer = vidState.renderer;
  const oldBlend = glquake.gl_polyblend.value;
  const oldVBlend = Float32Array.from(threeScene.tables.view.vBlend);
  try {
    vidState.renderer = fake;
    glquake.gl_polyblend.value = 1;
    threeScene.tables.view.vBlend.set([0.5, 0.25, 0, 0.5]);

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
    threeScene.tables.view.vBlend.set(oldVBlend);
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

Deno.test("a pass presents the view before it only under a later view or a target's", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { threeTables } = await import("../../src/render/scene_tables.ts");
  const post = await import("../../src/render/post_process.ts");
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const fake = {
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: () => {},
    clear: () => {},
    render: () => {},
  };
  // whether the last view is still to be presented after this one's pass
  const waits = (viewsdrawn, viewtarget) => {
    view.viewsdrawn = viewsdrawn;
    view.viewtarget = viewtarget;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    gl_rmain.rDrawPass("view");
    const pending = post.rPostprocessPending();
    post.rPostprocessPresented();
    return pending;
  };
  try {
    TR_BindClient();
    vidState.renderer = fake;
    assertEqual(d2dList.quads, 0, "no 2D is waiting");
    glquake.r_norefresh.value = 1; // the pass's start alone
    assertEqual(waits(0, -1), true, "the frame's first view on the screen");
    assertEqual(waits(1, -1), false, "a later one");
    assertEqual(waits(0, 4), false, "a target's");
  } finally {
    glquake.r_norefresh.value = 0;
    view.viewsdrawn = 0;
    view.viewtarget = -1;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a pass draws the 2D since the last view under the screen's, not a target's", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { d2dFlushList, d2dList } = await import("../../src/ui/draw2d.ts");
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const left = (viewtarget) => {
    view.viewtarget = viewtarget;
    d2dList.quads = 1;
    gl_rmain.rDrawPass("view");
    return d2dList.quads;
  };
  try {
    TR_BindClient();
    vidState.renderer = null; // what the list holds says enough
    glquake.r_norefresh.value = 1; // the pass's start alone
    assertEqual(left(4), 1, "it waits for the next view on the screen");
    assertEqual(left(-1), 0, "drawn");
  } finally {
    glquake.r_norefresh.value = 0;
    view.viewtarget = -1;
    d2dFlushList();
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a view over a skyroom goes on from it: nothing is presented or cleared", async () => {
  const post = await import("../../src/render/post_process.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const fake = { autoClear: true, setRenderTarget: () => {}, clear: () => {} };
  const oldEntities = glquake.r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = rState.rWorldEntity;
  // whether the pass began the view: a later view presents the one before
  const begins = (skyMask) => {
    view.skyMask = skyMask;
    view.viewsdrawn = 1;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    gl_rmain.rDrawPass("view");
    const pending = post.rPostprocessPending();
    post.rPostprocessPresented();
    return pending === false;
  };
  try {
    TR_BindClient();
    view.drawworld = false;
    glquake.r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = {};
    rState.rWorldEntity = { model: cl.worldmodel };
    assertEqual(begins(false), true, "a view alone");
    assertEqual(begins(true), false, "over a skyroom");
  } finally {
    view.skyMask = false;
    view.viewsdrawn = 0;
    view.drawworld = true;
    glquake.r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    rState.rWorldEntity = oldEntity;
  }
});

Deno.test("the view before is presented with its own blend, and the later view keeps its own", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const post = await import("../../src/render/post_process.ts");
  const { rPostprocessWanted } = await import("../../src/render/gamma.ts");
  const { gl_polyblend } = await import("../../src/render/definitions.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const oldView = [view.gamma, view.contrast, view.inLiquid];
  // with gl_polyblend 0 alone, a view has a blend if it needs the gamma pass
  const presented = [];
  const fake = {
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    getDrawingBufferSize: (size) => size.set(8, 8),
    getPixelRatio: () => 1,
    clear: () => {},
    render: () => {
      if (post.rPostprocessPending()) presented.push(rPostprocessWanted());
    },
  };
  const oldRenderer = vidState.renderer;
  const oldPolyblend = gl_polyblend.value;
  const oldEntities = glquake.r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = rState.rWorldEntity;
  const pass = (viewsdrawn, alpha) => {
    view.viewsdrawn = viewsdrawn;
    view.vBlend.set([1, 0, 0, alpha]);
    presented.length = 0;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    vidState.renderer = fake;
    gl_rmain.rDrawPass("view");
    vidState.renderer = null;
    post.rPostprocessPresented();
    return [presented[0], rPostprocessWanted()];
  };
  try {
    TR_BindClient();
    view.gamma = view.contrast = 1;
    view.inLiquid = false;
    gl_polyblend.value = 0;
    glquake.r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = {};
    rState.rWorldEntity = { model: cl.worldmodel };
    pass(0, 0.5);
    assertEqual(pass(1, 0).join(), "true,false", "a blend, then none");
    assertEqual(pass(1, 0.5).join(), "false,true", "none, then a blend");
  } finally {
    post.rPostprocessPresented();
    [view.gamma, view.contrast, view.inLiquid] = oldView;
    view.viewsdrawn = 0;
    view.drawworld = true;
    view.vBlend.fill(0);
    gl_polyblend.value = oldPolyblend;
    glquake.r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    rState.rWorldEntity = oldEntity;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a frame checks the pixel ratio, times the GPU and lets targets clear again", async () => {
  const { vidDriverDefaults, vidDriverInstall, vidState } = await import(
    "../../src/platform/vid_state.ts"
  );
  const { r_gputime } = await import("../../src/render/gpu_time.ts");
  const { rTargetBind, rTargetFirstView } = await import(
    "../../src/render/draw2d_pass.ts"
  );
  const oldRenderer = vidState.renderer;
  const backend = { trackTimestamp: false };
  let checks = 0;
  try {
    vidDriverInstall({ ...vidDriverDefaults, checkPixelRatio: () => checks++ });
    vidState.renderer = {
      backend,
      hasFeature: () => true,
      resolveTimestampsAsync: () => Promise.resolve(1),
    };
    r_gputime.value = 1;
    rTargetBind({});
    assertEqual(rTargetFirstView(), true);
    assertEqual(rTargetFirstView(), false, "its second view this frame");

    gl_rmain.rBeginFrame(250, true, 0);
    assertEqual(checks, 1, "the pixel ratio");
    assertEqual(backend.trackTimestamp, true, "timing");
    gl_rmain.rEndFrame();
    assertEqual(backend.trackTimestamp, false, "timed");
    assertEqual(rTargetFirstView(), true, "a new frame for the target");
  } finally {
    rTargetBind(null);
    r_gputime.value = 0;
    vidDriverInstall(vidDriverDefaults);
    vidState.renderer = oldRenderer;
  }
});

Deno.test("each pass gives the GPU the changed lightmaps and light styles", async () => {
  const { glGetLightstyle } = await import("../../src/render/materials.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const oldEntities = glquake.r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = rState.rWorldEntity;
  const oldStyle = threeTables.styles[5];
  try {
    TR_BindClient();
    view.drawworld = false; // rBlendLightmaps runs for the entities all the same
    glquake.r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = {};
    rState.rWorldEntity = { model: cl.worldmodel };
    for (const pass of ["view", "skyroom"]) {
      threeTables.styles[5] = 64;
      gl_rmain.rDrawPass(pass);
      const before = glGetLightstyle(5);
      threeTables.styles[5] = 128;
      gl_rmain.rDrawPass(pass);
      assertEqual(glGetLightstyle(5), before * 2, pass);
      assertEqual(before > 0, true, "a style that lights");
    }
  } finally {
    threeTables.styles[5] = oldStyle;
    view.drawworld = true;
    glquake.r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    rState.rWorldEntity = oldEntity;
  }
});
