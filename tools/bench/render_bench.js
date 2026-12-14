// CPU-side benchmark of the client's per-frame render paths: particles, the
// rocket trail, and the 2D drawing calls that record the command list. The
// 2D rows run on the repository's real gfx.wad and palette (src/platform/deno/game_data.ts,
// run deno task fetch-data first), so the charset and pics are really built.
//
//   deno run --allow-read tools/bench/render_bench.js [-runs N] [-json]
//
// Not part of the engine or the test suite. Prints median microseconds per
// call over several runs, so changes can be compared on the same machine.

globalThis.window = { devicePixelRatio: 1 };

const THREE = await import("three");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);
const { cl } = await import("../../src/client/session.ts");
const {
  rInitParticles,
  rSetParticleScene,
  rDrawParticles: rDrawParticlePools,
} = await import("../../src/render/particles/points.ts");
const {
  rClearParticles,
  rRocketTrail,
  rParticleExplosion,
  rStepParticles,
} = await import("../../src/render/particles/fx_particles.ts");
const { threeScene } = await import("../../src/render/scene_tables.ts");
const { drawBeginFrame, drawSetExternals } = await import(
  "../../src/ui/canvas.ts"
);
const { drawString } = await import("../../src/ui/text.ts");
const { drawFill, drawTileClear } = await import("../../src/ui/primitives.ts");
const { drawInit } = await import("../../src/ui/draw_init.ts");
// What clHostRegister does through Renderer.bind: particles read the clock
// from the client's frame
const { rBindScene } = await import("../../src/render/bound.ts");
const { clFrame, clWorld } = await import(
  "../../src/client/frame.ts"
);
rBindScene(clFrame, clWorld);
import { median } from "./args.js";

const args = Deno.args;
const RUNS = Number(
  args.includes("-runs") ? args[args.indexOf("-runs") + 1] : 7,
);
const JSON_OUT = args.includes("-json");
const results = {};

// fn is called iters times per run; reports microseconds per call
function bench(name, iters, fn, setup = null) {
  for (let i = 0; i < Math.min(iters, 200); i++) fn(i);
  const times = [];
  for (let r = 0; r < RUNS; r++) {
    if (setup !== null) setup();
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn(i);
    times.push((performance.now() - t0) * 1000 / iters);
  }

  results[name] = median(times);
  if (!JSON_OUT) console.log(name.padEnd(44), results[name].toFixed(3), "us");
}

//------------------------------------------------------------------ particles

// What a frame's first screen view does: fx's step, then the draw
function rDrawParticles() {
  const pools = threeScene.tables.particles;
  rStepParticles(cl.time, cl.oldtime, clFrame.sv_gravity, pools);
  rDrawParticlePools(pools);
}

const scene = new THREE.Scene();
rInitParticles();
rSetParticleScene(scene);
const a = new Float32Array([0, 0, 0]);
const b = new Float32Array([300, 0, 0]);
const org = new Float32Array([0, 0, 0]);

cl.time = 10;
cl.oldtime = 9.99;

// the full 16384 pool of long-lived static particles: the walk and the pack
function fillStatic() {
  rClearParticles();
  cl.time = 10;
  cl.oldtime = 9.99;
  for (let i = 0; i < 160; i++) rRocketTrail(a, b, 128 + 3); // tracers: 300 each, die in 0.5 s
  cl.time = 10;
}

// pt_grav particles that live for 2 s (blood): physics, no death
function fillBlood() {
  rClearParticles();
  cl.time = 10;
  for (let i = 0; i < 40; i++) rRocketTrail(a, b, 128 + 2);
}

bench("R_DrawParticles, 12000 blood", 200, () => {
  cl.oldtime = cl.time;
  cl.time += 0.001; // never reach the 2 s lifetime
  rDrawParticles();
}, fillBlood);

bench("R_DrawParticles, 2000 explosion (mixed)", 200, () => {
  cl.oldtime = cl.time;
  cl.time += 0.0005;
  rDrawParticles();
}, () => {
  rClearParticles();
  cl.time = 10;
  cl.oldtime = 9.99;
  for (let i = 0; i < 2; i++) rParticleExplosion(org);
});

bench("R_RocketTrail 300u (alloc + fill 100)", 100, () => {
  rRocketTrail(a, b, 0);
}, () => {
  rClearParticles();
  cl.time = 10;
});

bench("alloc/free churn: trail + draw (4 rockets)", 500, (i) => {
  cl.oldtime = cl.time;
  cl.time += 0.016;
  for (let k = 0; k < 4; k++) rRocketTrail(a, b, 0);
  rDrawParticles();
}, () => {
  rClearParticles();
  cl.time = 10;
});

//--------------------------------------------------------------------- 2D layer

// drawInit puts the charset, conback and WAD pics in the 2D pages

// The charset and pics come from gfx.wad, the palette from gfx/palette.lmp,
// as hostInit loads them (src/platform/deno/game_data.ts names the data)
const { GD_PAK_PATH } = await import("../../src/platform/deno/game_data.ts");
const { comAddPakSequence, comLoadFile } = await import(
  "../../src/fs/game_files.ts"
);
const { wLoadWadFile } = await import("../../src/fs/wad.ts");
const { vidSetPalette } = await import("../../src/platform/vid_state.ts");
const realLog = console.log;
console.log = () => {};
const paks = await comAddPakSequence(GD_PAK_PATH);
console.log = realLog;
if (paks === 0) {
  throw new Error(GD_PAK_PATH + " missing: run deno task fetch-data");
}
const wadData = comLoadFile("gfx.wad");
const palData = comLoadFile("gfx/palette.lmp");
if (wadData === null || palData === null) {
  throw new Error("gfx.wad or gfx/palette.lmp not in the pak");
}
wLoadWadFile(wadData);
const pal = new Uint8Array(palData);
vidSetPalette(pal);
drawSetExternals({ hostBasepal: pal });
drawInit();
const { d2dList, D2D_MAX_QUADS } = await import(
  "../../src/ui/draw2d.ts"
);

// Each 2D row must reach the command list: a bench that draws nothing times a
// no-op. The list holds D2D_MAX_QUADS and then drops quads, so it starts over
// before it is full, as a frame does.
function bench2d(name, iters, fn) {
  let quads = 0;
  bench(name, iters, (i) => {
    if (d2dList.quads > D2D_MAX_QUADS - 64) {
      quads += d2dList.quads;
      drawBeginFrame();
    }
    fn(i);
  });
  if (quads + d2dList.quads === 0) {
    throw new Error(name + ": no quads reached the command list");
  }
}

bench("Draw_BeginFrame", 20000, () => drawBeginFrame());
bench2d(
  "Draw_String 40 chars",
  20000,
  () => drawString(0, 0, "the quick brown fox jumps over the lazy dog!"),
);
bench2d(
  "Draw_Fill (palette colour)",
  100000,
  (i) => drawFill(0, 0, 8, 8, i & 255),
);
bench2d("Draw_TileClear x4 (viewsize < 100)", 50000, () => {
  drawTileClear(0, 0, 320, 20);
  drawTileClear(0, 220, 320, 20);
  drawTileClear(0, 20, 20, 200);
  drawTileClear(300, 20, 20, 200);
});

if (JSON_OUT) console.log(JSON.stringify(results));
