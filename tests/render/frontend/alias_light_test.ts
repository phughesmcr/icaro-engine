// render/frontend/alias_light.ts: alias model lighting (rAliasLightPoint,
// rSetupAliasLighting) and the light columns of the instance table
// (aliasLightFill). When the fill runs in a view is view_passes_test.ts's.
// deno-lint-ignore-file no-explicit-any

import { assertEquals } from "@std/assert";
import { assertEqual, assertNear } from "../../support/assert.ts";
import {
  makeBrushModel,
  type NodeFixture,
  type SurfaceFixture,
} from "../../support/brush_model.ts";
import {
  INSTANCE_ALIAS,
  INSTANCE_BRUSH,
  INSTANCE_SKELETAL,
  INSTANCE_SPRITE,
} from "../../../src/platform/ports/scene_port.ts";
import { clFrame, clWorld } from "../../../src/client/frame.ts";
import { cl, clDlights } from "../../../src/client/session.ts";
import { quakeClientAssets } from "../../../src/games/quake/assets.ts";
import {
  aliasLightFill,
  rAliasLightPoint,
  rSetupAliasLighting,
  shadecolor,
} from "../../../src/render/frontend/alias_light.ts";
import { instancesWriteAlias } from "../../../src/render/frontend/instances.ts";
import {
  gl_fullbrights,
  gl_overbright_models,
} from "../../../src/render/shared/cvars.ts";
import {
  dLightStyleValue,
  newInstanceTable,
} from "../../../src/render/shared/tables.ts";
import { r_shadows } from "../../../src/render/frontend/refdef.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import { colormodEncode, MAX_DLIGHTS } from "../../../src/sim/limits.ts";
import {
  type LightGrid,
  parseLightGrid,
} from "../../../src/sim/model/bsp_lightgrid.ts";
import { vectorLength, vectorSubtract } from "../../../src/sim/mathlib.ts";
import { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import { mod_alias, type Model } from "../../../src/sim/model/types.ts";

// R_AliasLightPoint: Ironwail's retry from half the model's height when the
// first rLightPoint trace from an alias model's origin is pitch black.

const LEAF = { contents: -1 };

// One lightmapped floor at height `dist`, 128x128 units around the origin,
// every luxel `rgb` in light style 0.
function floorSurface(dist: number, ...rgb: number[]): SurfaceFixture {
  return {
    plane: { type: 2, normal: [0, 0, 1], dist },
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [-64, -64],
    extents: [128, 128],
    samples: Array(9 * 9).fill(rgb).flat(),
    styles: [0, 255, 255, 255],
  };
}

const floorAt = (dist: number, value: number): Model =>
  worldOf([floorSurface(dist, value)]);

// A world of the floors, the highest first.
function worldOf(surfaces: SurfaceFixture[]): Model {
  const root = surfaces.reduceRight<NodeFixture | typeof LEAF>(
    (below, { plane }, i) => ({
      plane: plane!,
      children: [LEAF, below],
      firstsurface: i,
      numsurfaces: 1,
    }),
    LEAF,
  );
  return makeBrushModel({ root, surfaces });
}

function withWorld(worldmodel: Model, fn: () => void): void {
  const oldWorld = cl.worldmodel;
  const oldStyle = dLightStyleValue[0];
  try {
    cl.worldmodel = worldmodel;
    dLightStyleValue[0] = 256;
    fn();
  } finally {
    cl.worldmodel = oldWorld;
    dLightStyleValue[0] = oldStyle;
  }
}

function aliasEntity(z: number): any {
  // modLoadAliasModel gives every alias model maxs of 16
  return {
    origin: new Float32Array([0, 0, z]),
    model: { maxs: new Float32Array([16, 16, 16]) },
  };
}

const lightPoint = (z: number) => rAliasLightPoint(aliasEntity(z), clWorld);

Deno.test("R_AliasLightPoint retries from half the model height when the origin is black", () => {
  // origin 5 units under a floor at 0: the first trace finds nothing,
  // the retry from 8 units up (3 above the floor) lands on it
  withWorld(floorAt(0, 60), () => {
    assertEqual(
      lightPoint(-5),
      60,
      "retry lights the model",
    );
  });
});

Deno.test("R_AliasLightPoint keeps the first sample when it is lit", () => {
  // floors at 0 (60) and 14 (90). From the origin at 10 the trace hits the
  // floor at 0; a retry from 18 would hit the one at 14 instead.
  withWorld(worldOf([floorSurface(14, 90), floorSurface(0, 60)]), () => {
    assertEqual(
      lightPoint(10),
      60,
      "first sample kept",
    );
    assertEqual(
      lightPoint(18),
      90,
      "upper floor reachable",
    );
  });
});

Deno.test("R_AliasLightPoint stays black when the retry finds nothing either", () => {
  // origin 20 under a floor at 4: the retry starts at -12, still under it
  withWorld(floorAt(4, 60), () => {
    assertEqual(lightPoint(-20), 0, "black");
  });
});

// R_SetupAliasLighting: id's alias-model lighting (gl_rmain.c) carrying
// QuakeSpasm's lightcolor, so .lit maps tint alias models. Without a .lit the
// shade must equal id's scalar shadelight exactly. Every world here is
// synthetic: commercial data must never be committed.

// One lightmapped floor at height 0, 128x128 units around the origin, every
// luxel `rgb` in light style 0. A single value gives a mono map.
function floor(rgb: number[]): Model {
  return Object.assign(worldOf([floorSurface(0, ...rgb)]), {
    litfile: rgb.length === 3,
  });
}

function aliasEntityAliasTint(name = "progs/test.mdl"): any {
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
  { world, viewent = null, maxclients = 1, dlights = [], overbright = 0 }: any,
  fn: () => void,
): void {
  const saved = {
    overbright: gl_overbright_models.value,
    worldmodel: cl.worldmodel,
    viewent: cl.viewent,
    maxclients: cl.maxclients,
    time: cl.time,
    style: dLightStyleValue[0],
  };
  const savedDlights = clDlights.map((d) => ({
    origin: Float32Array.from(d.origin),
    radius: d.radius,
    die: d.die,
  }));
  try {
    // id's clamps unless a test asks for gl_overbright_models
    gl_overbright_models.value = overbright;
    cl.worldmodel = world;
    cl.viewent = viewent;
    cl.maxclients = maxclients;
    cl.time = 10;
    dLightStyleValue[0] = 256;
    for (let i = 0; i < MAX_DLIGHTS; i++) clDlights[i].die = 0;
    dlights.forEach((d: any, i: number) => {
      clDlights[i].origin.set(d.origin);
      clDlights[i].radius = d.radius;
      clDlights[i].die = 20;
      clDlights[i].color.set(d.color ?? [1, 1, 1]);
    });
    fn();
  } finally {
    gl_overbright_models.value = saved.overbright;
    cl.worldmodel = saved.worldmodel;
    cl.viewent = saved.viewent;
    cl.maxclients = saved.maxclients;
    cl.time = saved.time;
    dLightStyleValue[0] = saved.style;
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
  light: number,
  { gun = false, player = false, flame = false, adds = [] }: any,
): number {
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

function shade(e: any) {
  const dots = rSetupAliasLighting(e, clFrame, clWorld);
  return { dots, c: shadecolor };
}

// dlight above the entity at `dist` units, so add = radius - dist
function dlightAt(dist: number, radius: number) {
  return { origin: [0, 0, 10 + dist], radius: radius };
}

Deno.test("R_SetupAliasLighting: without a .lit the shade is id's shadelight exactly", () => {
  const cases: any[] = [];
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
      // each dlight's add, computed as alias_light.ts does
      const adds = dlights.map((_d: any, i: number) => {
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
        2,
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
  const saved = gl_fullbrights.value;
  try {
    gl_fullbrights.value = 0;
    withClient({ world: floor([60]) }, () => {
      const { c } = shade(aliasEntityAliasTint("progs/flame.mdl"));
      assertEqual(c[0], 60 / 200, "flame lit normally");
    });
  } finally {
    gl_fullbrights.value = saved;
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
      assertEqual(dots, 2, "the shadedots row of yaw 45");
    });
  }
});

// A light grid of one cell, 128 units wide from the origin, `value` throughout
function gridOf(value: number): LightGrid {
  const bytes: number[] = [];
  const int = (v: number) =>
    bytes.push(...new Uint8Array(new Int32Array([v]).buffer));
  const ints = (...v: number[]) => v.forEach(int);
  bytes.push(...new Uint8Array(new Float32Array([128, 128, 128]).buffer));
  ints(2, 2, 2); // size
  ints(0, 0, 0); // mins, 0 as a float too
  bytes.push(1); // numstyles
  ints(0x80000000 | 0, 0); // the root is leaf 0; no nodes
  ints(1, 0, 0, 0, 2, 2, 2); // one leaf: its mins and size
  for (let i = 0; i < 8; i++) bytes.push(1, 0, value, value, value);
  return parseLightGrid(new Uint8Array(bytes))!;
}

// The rows of `entities`, each an alias model, filled for the client's frame
function lit(entities: any[], kinds: number[] = []) {
  const t = newInstanceTable(entities.length);
  const hdr = Object.assign(new AliasHdr(), {
    numframes: 1,
    numposes: 1,
    posedata: [],
    frames: [{ firstpose: 0, numposes: 1 }],
  });
  for (const e of entities) instancesWriteAlias(t, e, hdr, 10, false, 0);
  kinds.forEach((kind, row) => t.kind[row] = kind);
  aliasLightFill(t, clFrame, clWorld);
  const vec = (column: ArrayLike<number>, row: number) =>
    Array.from({ length: 3 }, (_, i) => column[row * 3 + i]);
  return entities.map((_, row) => ({
    dots: t.shadedots[row],
    shade: vec(t.shade, row),
    spot: vec(t.shadowSpot, row),
    vector: vec(t.shadeVector, row),
  }));
}

function entityAt(x: number, z: number, yaw = 0): Entity {
  const e = new Entity();
  e.model = {
    type: mod_alias,
    name: "progs/test.mdl",
    flags: 0,
    maxs: [16, 16, 16],
  } as any;
  e.origin.set([x, 0, z]);
  e.angles[1] = yaw;
  return e;
}

Deno.test("aliasLightFill gives each alias and skeletal row its own light, shade vector and spot", () => {
  const near = entityAt(1, 10, 90);
  const far = entityAt(32, 20);
  const red = Object.assign(dlightAt(0, 20), { color: [1, 0, 0] });
  withClient({ world: floorAt(4, 30), dlights: [red] }, () => {
    const rows = lit([near, far], [INSTANCE_ALIAS, INSTANCE_SKELETAL]);
    // in doubles: 30 and 19 over 200 have no exact float
    assertEquals(rows[0].shade, [49 / 200, 30 / 200, 30 / 200]);
    assertEquals(rows[1].shade, [30 / 200, 30 / 200, 30 / 200]);
    assertEquals(rows.map((r) => r.spot), [[1, 0, 4], [32, 0, 4]]);
    assertEquals(rows.map((r) => r.dots), [4, 0]);
    // gl_rmain.c: (cos(-yaw), sin(-yaw), 1), normalized
    const half = Math.fround(Math.SQRT1_2);
    assertNear(rows[0].vector[0], 0, 1e-7, "yaw 90, x");
    assertNear(rows[0].vector[1], -half, 1e-7, "yaw 90, y");
    assertNear(rows[0].vector[2], half, 1e-7, "yaw 90, z");
    assertNear(rows[1].vector[0], half, 1e-7, "yaw 0, x");
    assertEqual(Math.abs(rows[1].vector[1]), 0, "yaw 0, y");
  });
});

Deno.test("aliasLightFill multiplies the light by the entity's colormod, and only that entity's", () => {
  const plain = entityAt(1, 10);
  const tinted = entityAt(1, 10);
  tinted.colormod = colormodEncode(0.5, 2, 1); // red 16, green 64, blue 32
  const neutral = entityAt(1, 10);
  neutral.colormod = colormodEncode(1, 1, 1);
  withClient({ world: floor([30]) }, () => {
    const rows = lit([plain, tinted, neutral], [
      INSTANCE_ALIAS,
      INSTANCE_ALIAS,
      INSTANCE_SKELETAL,
    ]);
    assertEquals(rows[0].shade, [30 / 200, 30 / 200, 30 / 200]);
    assertEquals(rows[1].shade, [15 / 200, 60 / 200, 30 / 200]);
    assertEquals(rows[2].shade, rows[0].shade, "1 1 1 is no tint");
  });
});

Deno.test("aliasLightFill leaves brush and sprite rows, and rows with no world, unlit", () => {
  withClient({ world: floor([30]) }, () => {
    const kinds = [INSTANCE_BRUSH, INSTANCE_SPRITE];
    const rows = lit([entityAt(0, 10), entityAt(0, 10)], kinds);
    for (const row of rows) {
      assertEquals(row.dots, -1);
      assertEquals(row.shade, [0, 0, 0]);
    }
  });
  assertEqual(
    rSetupAliasLighting(entityAt(0, 10), clFrame, null),
    -1,
    "no world",
  );
});

// C's lightspot is a global: a row with no trace of its own has the last one's
Deno.test("a row a CSQC program lit has its light, and the spot of the row before", () => {
  const given = entityAt(50, 40);
  given.lightKnown = true;
  given.lightGiven.set([0, 0, 0, 0.5, 0.25, 4, 0.5, 0, 0]);
  withClient({ world: floorAt(4, 30), overbright: 1 }, () => {
    const rows = lit([entityAt(7, 10), given]);
    assertEquals(rows[1].shade, [0.375, 0.125, 1], "half, capped at 2");
    assertEquals(rows[1].spot, [7, 0, 4]);
  });
});

// QSS leaves lightspot stale there; Icaro's shadow is drawn at it
Deno.test("a light-grid map lights a row from the grid, and r_shadows still finds its floor", () => {
  const value = r_shadows.value;
  const world = Object.assign(floorAt(4, 30), { lightgrid: gridOf(90) });
  withClient({ world }, () => {
    try {
      r_shadows.value = 1;
      assertEquals(lit([entityAt(50, 40)])[0].spot, [50, 0, 4]);
      r_shadows.value = 0;
      const [unshadowed] = lit([entityAt(7, 10)]);
      assertEquals(unshadowed.shade, [90 / 200, 90 / 200, 90 / 200]);
      assertEquals(unshadowed.spot, [50, 0, 4], "no trace: the last one's");
      r_shadows.value = 1;
      const [shadowed] = lit([entityAt(7, 10)]);
      assertEquals(shadowed.shade, unshadowed.shade, "not the floor's 30");
      assertEquals(shadowed.spot, [7, 0, 4]);
    } finally {
      r_shadows.value = value;
    }
  });
});
