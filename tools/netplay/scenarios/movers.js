// Web-only developer tool, no Quake equivalent: Phase 9 step 9.17's lift and
// door cells on LibreQuake (docs/netplay-baseline-2026-12.md, "G11, lifts").
// One client rides a func_plat, or walks into a pair of sliding doors as they
// open, and its prediction error is measured per acknowledged move, with the
// view's corrections after and before smoothing. "from 3rd" leaves out each
// run's first two acks: the first is predicted from the only snapshot there is,
// which can't show motion, and the second before prediction.ts has measured the
// server's frame.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     tools/netplay/scenarios/movers.js [results.jsonl] [--only=<regexp>]
//
// 360 runs of a few seconds each, about 18 minutes. It prints a table and,
// given a file, appends each run to it.

import { netplay_run } from "../run.ts";
import {
  key,
  mapEntities,
  patchedPak,
  spawnOnLift,
  spawns,
  withEntities,
} from "./map_patch.js";

const SPEEDS = [100, 150, 400];
const TICRATES = [0.05, 1 / 60, 0.0139];
const LAGS = [0, 100];
const RUNS = 5;
// the baseline's seeds
const SEED = 1000;

/**
 * lq_e0m1 with its only spawn facing its first pair of sliding doors (*15 and
 * *16), no monsters, and the pair's speed set to speed. The spawn is off the
 * seam, so the player meets one door. angle, if given, turns both: 90 slides
 * them away from the player, 270 towards the player, each 230 units.
 */
function spawnAtDoors(bsp, speed, angle) {
  const set = (entity, name, value) =>
    entity.replace(new RegExp('\\s*"' + name + '"\\s+"[^"]*"'), "")
      .replace("{", '{\n"' + name + '" "' + value + '"');
  const kept = mapEntities(bsp).filter((e) => {
    const name = key(e, "classname") ?? "";
    return !name.startsWith("info_player") && !name.startsWith("monster_");
  }).map((e) => {
    const model = key(e, "model");
    if (model !== "*15" && model !== "*16") return e;
    const door = set(e, "speed", speed);
    return angle === undefined ?
      door :
      set(set(door, "angle", angle), "lip", -200);
  });
  kept.push(...spawns("616 820 -6", 90));
  return withEntities(bsp, kept);
}

/** The player walks into the doors, which open at the given angle */
const door = (angle, seconds) => ({
  map: "lq_e0m1",
  patch: (bsp, speed) => spawnAtDoors(bsp, speed, angle),
  seconds,
  moves: [{ at: 0, cmd: "+forward" }],
});

const MOVERS = {
  lift: {
    map: "lqdm11",
    patch: spawnOnLift,
    // as the baseline's: slower rides last long enough for more samples
    seconds: { 100: 2.5, 150: 1.5, 400: 0.6 },
    moves: [],
  },
  // sideways, as the map has them: the player barely touches them
  door: door(undefined, { 100: 2, 150: 2, 400: 2 }),
  // ahead of the player, and into the player, while both are still moving
  "door-away": door(90, { 100: 2, 150: 1.5, 400: 0.8 }),
  "door-toward": door(270, { 100: 2, 150: 1.5, 400: 0.8 }),
};

const mean = (values) =>
  values.reduce((a, b) => a + b, 0) / (values.length || 1);
const rank = (sorted, q) =>
  sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;

if (import.meta.main) {
  const path = Deno.args.find((a) => a.startsWith("--") === false);
  const only = Deno.args.find((a) => a.startsWith("--only="))?.slice(7);
  console.log(
    "| cell | acks | mean | p95 | max | from 3rd: mean | p95 " +
      "| view p95 | max | replay p95 | max |",
  );
  console.log("|" + " --- |".repeat(11));
  for (const [kind, mover] of Object.entries(MOVERS)) {
    for (const speed of SPEEDS) {
      let pak = null;
      for (const ticrate of TICRATES) {
        for (const lag of LAGS) {
          const id = `${kind}-${speed}/t${
            Number(ticrate.toFixed(4))
          }/lag${lag}`;
          if (only !== undefined && !new RegExp(only).test(id)) continue;
          pak ??= await patchedPak(
            mover.map,
            (bsp) => mover.patch(bsp, speed),
          );
          const errors = [];
          const later = [];
          const corrections = [];
          const replays = [];
          for (let run = 0; run < RUNS; run++) {
            const seed = SEED + 100 * run;
            const result = await netplay_run({
              map: mover.map,
              ticrate,
              impair: "socket",
              seconds: mover.seconds[speed],
              // the ride starts at the spawn: don't settle through it
              settle: 0,
              seed,
              clients: [{ profile: { lag }, moves: mover.moves }],
            }, { pak });
            const client = result.results[0].clients[0];
            errors.push(...client.errors);
            later.push(...client.errors.slice(2));
            corrections.push(...client.corrections);
            replays.push(...client.replays);
            if (path !== undefined) {
              const record = { id, run, seed, client };
              await Deno.writeTextFile(path, JSON.stringify(record) + "\n", {
                append: true,
              });
            }
          }
          for (const list of [errors, later, corrections, replays]) {
            list.sort((a, b) => a - b);
          }
          const cells = [
            mean(errors),
            rank(errors, 0.95),
            rank(errors, 1),
            mean(later),
            rank(later, 0.95),
            rank(corrections, 0.95),
            rank(corrections, 1),
            rank(replays, 0.95),
            rank(replays, 1),
          ].map((value) => value.toFixed(2));
          console.log(`| ${id} | ${errors.length} | ${cells.join(" | ")} |`);
        }
      }
      if (pak !== null) {
        await Deno.remove(pak.slice(0, pak.lastIndexOf("/")), {
          recursive: true,
        });
      }
    }
  }
}
