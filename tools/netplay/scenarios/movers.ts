// Web-only developer tool, no Quake equivalent: the netplay harness's lift,
// door and train cells on LibreQuake. One client rides a func_plat or a
// func_train, or walks into a pair of sliding doors as they open, and its
// prediction error is measured per acknowledged move, with the view's
// corrections after and before smoothing. "from 3rd" leaves out each run's
// first two acks: the first is predicted from the only snapshot there is, which
// can't show motion, and the second before prediction.ts has measured the
// server's frame.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     tools/netplay/scenarios/movers.ts [results.jsonl] [--only=<regexp>]
//
// 360 runs of a few seconds each, about 18 minutes. It prints a table and,
// given a file, appends each run to it.

import type { netplay_move_command_t } from "../client_child.ts";
import { netplay_run } from "../run.ts";
import {
  type Bytes,
  key,
  mapEntities,
  modelBounds,
  patchedPak,
  requireEntity,
  requireKey,
  spawnOnLift,
  spawns,
  withEntities,
} from "./map_patch.ts";

const SPEEDS = [100, 150, 400] as const;
type Speed = typeof SPEEDS[number];
type Seconds = Record<Speed, number>;
const TICRATES = [0.05, 1 / 60, 0.0139];
const LAGS = [0, 100];
const RUNS = 5;
// the baseline's seeds
const SEED = 1000;

interface Mover {
  map: string;
  /** The map with its spawn at the mover, which moves at speed */
  patch: (bsp: Bytes, speed: number) => Bytes;
  /** The measured window at each speed */
  seconds: Seconds;
  moves: netplay_move_command_t[];
}

/** The entity with its key name set to value */
const setKey = (entity: string, name: string, value: string | number) =>
  entity.replace(new RegExp('\\s*"' + name + '"\\s+"[^"]*"'), "")
    // the entity's opening brace (mapEntities starts each with it)
    .replace(/^\{/, '{\n"' + name + '" "' + value + '"');

/**
 * lq_e0m1 with its only spawn facing its first pair of sliding doors (*15 and
 * *16), no monsters, and the pair's speed set to speed. The spawn is off the
 * seam, so the player meets one door. angle, if given, turns both: 90 slides
 * them away from the player, 270 towards the player, each 230 units.
 */
function spawnAtDoors(bsp: Bytes, speed: number, angle?: number): Bytes {
  const entities = mapEntities(bsp);
  const pair = ["*15", "*16"].map((model) =>
    requireEntity(entities, "model", model, "func_door")
  );
  const kept = entities.filter((e) => {
    const name = key(e, "classname") ?? "";
    return !name.startsWith("info_player") && !name.startsWith("monster_");
  }).map((e) => {
    if (!pair.includes(e)) return e;
    const door = setKey(e, "speed", speed);
    return angle === undefined ?
      door :
      setKey(setKey(door, "angle", angle), "lip", -200);
  });
  kept.push(...spawns("616 820 -6", 90));
  return withEntities(bsp, kept);
}

/**
 * lq_e1m5 with its only spawn on the func_train *16, which shuttles between
 * p3_1 and p3_2 (up 96 and across 224), no monsters, and the train's speed
 * set to speed. The map starts it at once, so it would be anywhere by the
 * time the client spawns: here it waits at p3_1 for a suit of armour on it,
 * which the player takes on spawning. wait, if given, replaces both corners'
 * 0.8 s: a train that goes straight on at a corner, if the progs lets it.
 */
function spawnOnTrain(bsp: Bytes, speed: number, wait?: number): Bytes {
  const entities = mapEntities(bsp);
  const train = requireEntity(entities, "model", "*16");
  const start = requireEntity(entities, "targetname", "p3_1");
  const { mins, maxs } = modelBounds(bsp, 16);
  // func_train_find puts the train's mins at its first corner
  const corner = requireKey(start, "origin").split(" ").map(Number);
  // modelBounds is a unit inside each face: the train is 96 by 64 by 16
  const top = [
    corner[0] + 1 + (maxs[0] - mins[0]) / 2,
    corner[1] + 1 + (maxs[1] - mins[1]) / 2,
    corner[2] + (maxs[2] - mins[2]) + 2,
  ].map(Math.round);
  const origin = [top[0], top[1], top[2] + 25].join(" ");
  const kept = entities.filter((e) => {
    const name = key(e, "classname") ?? "";
    return !name.startsWith("info_player") && !name.startsWith("monster_");
  }).map((e) => {
    // the train and its corners are "not in deathmatch" (2048), which the
    // room is
    if (e === train) {
      return setKey(
        setKey(setKey(e, "speed", speed), "spawnflags", 0),
        "targetname",
        "netplay_ride",
      );
    }
    const name = key(e, "targetname");
    if (name === "p3_1" || name === "p3_2") {
      const corner = setKey(e, "spawnflags", 0);
      return wait === undefined ? corner : setKey(corner, "wait", wait);
    }
    return e;
  });
  kept.push(...spawns(origin));
  kept.push(
    `{\n"classname" "item_armor1"\n"origin" "${top[0]} ${top[1]} ${
      top[2] + 2
    }"\n"target" "netplay_ride"\n}`,
  );
  return withEntities(bsp, kept);
}

/** The player rides the train through a stop at p3_2 and back */
const train = (wait?: number): Mover => ({
  map: "lq_e1m5",
  patch: (bsp, speed) => spawnOnTrain(bsp, speed, wait),
  // the first leg (244 units), the stop, and some of the way back
  seconds: { 100: 3.6, 150: 2.6, 400: 1.8 },
  moves: [],
});

/** The player walks into the doors, which open at the given angle */
const door = (angle: number | undefined, seconds: Seconds): Mover => ({
  map: "lq_e0m1",
  patch: (bsp, speed) => spawnAtDoors(bsp, speed, angle),
  seconds,
  moves: [{ at: 0, cmd: "+forward" }],
});

export const MOVERS: Record<string, Mover> = {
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
  // a train that stops at its corners, as the map has it, and one told not to
  train: train(undefined),
  "train-nowait": train(0),
};

const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / (values.length || 1);
const rank = (sorted: number[], q: number) =>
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
      let pak: string | null = null;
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
          const errors: number[] = [];
          const later: number[] = [];
          const corrections: number[] = [];
          const replays: number[] = [];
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
