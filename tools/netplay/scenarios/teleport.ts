// Web-only developer tool, no Quake equivalent: leaving a teleporter at high
// ping. On lqdm7 one client runs (+forward, yaw 0) into the teleporter at x
// 1385 to 1399, which puts it at 1072 -64 -128 facing yaw 180. The moves it
// sent before it saw the teleport still face yaw 0, so the server runs them
// that way and the player is pushed back the way it came. The scenario
// measures, from the server origins of the acknowledged moves, how far the
// player went along its new facing, and across it, in the half second after
// the teleport. At lag 0 it runs straight on.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     tools/netplay/scenarios/teleport.ts [--only=<regexp>]
//
// 45 runs of 2.5 s each. It prints a table, mean (min to max) over the runs.

import type { netplay_client_result_t } from "../client_child.ts";
import { netplay_run } from "../run.ts";
import {
  type Bytes,
  key,
  mapEntities,
  patchedPak,
  requireEntity,
  spawns,
  withEntities,
} from "./map_patch.ts";

type Path = NonNullable<netplay_client_result_t["path"]>;

const DEST = [1072, -64, -128];
/** The destination's facing, yaw 180, as a unit vector */
const AHEAD = [-1, 0];
const AFTER = 0.5;
const TICRATES = [0.05, 1 / 60, 0.0139];
const LAGS = [0, 100, 200];
const RUNS = 5;
// the baseline's seeds
const SEED = 1000;

/** lqdm7 with its only spawn 85 units before the teleporter, facing it */
export function spawnAtTeleporter(bsp: Bytes): Bytes {
  const entities = mapEntities(bsp);
  // the teleporter, and where it leads
  requireEntity(entities, "target", "tp2_outside", "trigger_teleport");
  requireEntity(
    entities,
    "origin",
    DEST.join(" "),
    "info_teleport_destination",
  );
  const kept = entities.filter((e) =>
    !(key(e, "classname") ?? "").startsWith("info_player")
  );
  kept.push(...spawns("1300 -128 296", 0));
  return withEntities(bsp, kept);
}

/**
 * Along and across the destination's facing, AFTER seconds after the
 * teleport (the first step of over 200 units), or null without one
 */
function exit(path: Path): { along: number; across: number } | null {
  const at = path.findIndex((p, i) =>
    i > 0 && Math.hypot(
        p.origin[0] - path[i - 1].origin[0],
        p.origin[1] - path[i - 1].origin[1],
      ) > 200
  );
  if (at < 0) return null;
  const end = path.find((p) => p.time >= path[at].time + AFTER);
  if (end === undefined) return null;
  const dx = end.origin[0] - DEST[0];
  const dy = end.origin[1] - DEST[1];
  return {
    along: dx * AHEAD[0] + dy * AHEAD[1],
    across: Math.abs(-dx * AHEAD[1] + dy * AHEAD[0]),
  };
}

const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / (values.length || 1);
const span = (values: number[]) =>
  `${mean(values).toFixed(1)} (${Math.min(...values).toFixed(1)} to ${
    Math.max(...values).toFixed(1)
  })`;

if (import.meta.main) {
  const only = Deno.args.find((a) => a.startsWith("--only="))?.slice(7);
  const pak = await patchedPak("lqdm7", spawnAtTeleporter);
  console.log("| cell | runs | along | across | error p95 | max |");
  console.log("|" + " --- |".repeat(6));
  for (const ticrate of TICRATES) {
    for (const lag of LAGS) {
      const id = `t${Number(ticrate.toFixed(4))}/lag${lag}`;
      if (only !== undefined && !new RegExp(only).test(id)) continue;
      const along: number[] = [];
      const across: number[] = [];
      const errors: number[] = [];
      for (let run = 0; run < RUNS; run++) {
        const result = await netplay_run({
          map: "lqdm7",
          ticrate,
          impair: "socket",
          seconds: 2.5,
          settle: 0,
          seed: SEED + 100 * run,
          clients: [{
            profile: { lag },
            moves: [{ at: 0, cmd: "+forward" }],
            path: true,
          }],
        }, { pak });
        const client = result.results[0].clients[0];
        errors.push(...client.errors);
        const found = exit(client.path ?? []);
        if (found === null) continue;
        along.push(found.along);
        across.push(found.across);
      }
      errors.sort((a, b) => a - b);
      const p95 = errors[Math.ceil(0.95 * errors.length) - 1] ?? 0;
      const max = errors.at(-1) ?? 0;
      console.log(
        `| ${id} | ${along.length} | ${span(along)} | ${span(across)} | ${
          p95.toFixed(2)
        } | ${max.toFixed(2)} |`,
      );
    }
  }
  await Deno.remove(pak.slice(0, pak.lastIndexOf("/")), { recursive: true });
}
