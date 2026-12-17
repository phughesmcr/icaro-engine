// The adaptive particle cap, fed frame times by hand.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import {
  particles,
  pscriptParseParticleEffectFile,
  pscriptParticleCount,
  pscriptRunEffect,
} from "../../src/fx/particle_script.ts";
import {
  PARTCAP_MIN,
  partCapFrame,
  r_part_adaptive,
} from "../../src/fx/particle_cap.ts";
import { vidState } from "../../src/platform/vid_state.ts";

let now = 0;

/** Spawns what the limit lets through of `count` particles */
function spawn(count) {
  pscriptRunEffect(
    null,
    "test.cap",
    new Float32Array(3),
    null,
    count,
    1,
  );
}

/** `seconds` of frames `dt` apart */
function run(seconds, dt, hold = false) {
  for (let t = 0; t < seconds; t += dt) partCapFrame(0, hold, now += dt);
}

/** Slow frames until the cap next steps down, or `seconds` pass */
function slowFor(seconds) {
  run(seconds, 1 / 30);
}

/**
 * The limit in force: how many an empty pool takes when asked for more than it
 * holds. The live particles are all alike, so refilling their slots loses none.
 */
function measureLimit() {
  const live = pscriptParticleCount();
  particles.count = 0;
  spawn(1e6);
  const limit = pscriptParticleCount();
  particles.count = live;
  return limit;
}

function withCap(fn) {
  const touch = vidState.touchPrimary;
  const { value } = r_part_adaptive;
  vidState.touchPrimary = true;
  r_part_adaptive.value = 1;
  try {
    partCapFrame(0, true, now); // back to the full limit
    // the first call loads the configs for this map, dropping any types
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part cap\n{\ncount 1\ndie 1000\n}\n",
    );
    spawn(1);
    particles.count = 0;
    run(4, 1 / 60); // the refresh estimate
    fn();
  } finally {
    partCapFrame(0, true, now);
    particles.count = 0;
    vidState.touchPrimary = touch;
    r_part_adaptive.value = value;
  }
}

Deno.test("slow frames lower the particle limit, refusing before dropping, and it grows back step by step", () => {
  withCap(() => {
    const full = measureLimit();
    spawn(20000);
    slowFor(1.2);
    assertEqual(measureLimit(), 12000, "a share of what is live");
    assertEqual(particles.count, 20000, "nothing dropped yet");

    slowFor(1.5);
    assertEqual(particles.count, 12000, "still slow: dropped to that limit");
    assertEqual(measureLimit(), 12000, "which stays");
    slowFor(1.5);
    assertEqual(measureLimit(), 7200, "lower");
    assertEqual(particles.count, 12000);
    slowFor(1.5);
    assertEqual(particles.count, 7200);

    run(5.5, 1 / 60);
    assertEqual(measureLimit(), 12000, "one step back");
    spawn(20000);
    assertEqual(particles.count, 12000);
    slowFor(3);
    assertEqual(measureLimit(), 7200, "the step up failed: what held");
    assertEqual(particles.count, 7200, "the overshoot dropped after refusing");

    run(10, 1 / 60);
    assertEqual(measureLimit(), 12000, "after twice the wait");
    run(60, 1 / 60);
    assertEqual(measureLimit(), full, "all of it back");
    assertEqual(particles.count, 7200, "growing drops nothing");
  });
});

Deno.test("the particle limit goes no lower than id's 2048 and stays there while frames are slow", () => {
  withCap(() => {
    const full = measureLimit();
    spawn(20000);
    slowFor(15);
    assertEqual(measureLimit(), PARTCAP_MIN);
    slowFor(30);
    assertEqual(measureLimit(), PARTCAP_MIN, "still slow");
    run(120, 1 / 60);
    assertEqual(measureLimit(), full, "recovered");
  });
});

Deno.test("the particle limit stays full with few particles, uneven frames, a held frame, cvar 0 or no touch screen", () => {
  withCap(() => {
    const full = measureLimit();
    spawn(PARTCAP_MIN);
    slowFor(10);
    assertEqual(measureLimit(), full, "few particles");

    particles.count = 0;
    spawn(20000);
    run(1, 1 / 60);
    for (let i = 0; i < 100; i++) {
      run(0.2, 1 / 30);
      run(0.2, 1 / 60);
    }
    assertEqual(measureLimit(), full, "uneven frames");

    run(3, 1 / 30, true);
    assertEqual(measureLimit(), full, "held, as for a timedemo");
    r_part_adaptive.value = 0;
    slowFor(3);
    assertEqual(measureLimit(), full, "off");
    r_part_adaptive.value = 1;
    vidState.touchPrimary = false;
    slowFor(3);
    assertEqual(measureLimit(), full, "1 is for touch screens");

    r_part_adaptive.value = 2;
    run(4, 1 / 60);
    slowFor(1.2);
    assertEqual(measureLimit(), 12000, "2 is everywhere");
    run(4, 1 / 60);
    slowFor(1.2);
    vidState.holdAdaptive = true; // r_bench
    slowFor(3);
    vidState.holdAdaptive = false;
    assertEqual(measureLimit(), 12000, "r_bench keeps it where it was");
    run(1, 1 / 30, true);
    assertEqual(measureLimit(), full, "holding lifts it");
  });
});
