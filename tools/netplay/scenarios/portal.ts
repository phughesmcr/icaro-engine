// Web-only developer tool, no Quake equivalent: walking and falling through
// portal pairs at high ping (docs/wiki/netplay.md). In a room of
// Icaro's base with the portal game (content/portal/), one client opens a
// pair, turning (+left, +right) between the shots, then
// goes into the first holding +forward. Portal-style, it should come out of
// the second still going forward, facing out of it. Each case is a pair:
//
// - opposite: walls facing each other (x 1024 and x 0): no turn
// - same: two portals on the x 1024 wall, both facing -x: half a turn. It
//   walks in 15 degrees off the wall's normal, so it comes out 15 degrees
//   off the other way, about 85 across by the time it is measured
// - square: the x 1024 wall and the y 1024 wall: a quarter turn
// - floor: the x 1024 wall, then the floor underfoot (+lookdown), falling in
//   and out of the wall: the view turns from down to level, then walks on
//
// The moves the client sent before it saw the crossing still face the old
// way, so the server turns them by it; those it sent after it predicted the
// crossing say so, and are not turned twice. From the server origins of the
// acknowledged moves the scenario measures how far the player went out of
// the second portal along its facing, and across, AFTER seconds after the
// crossing (the first step of over 200 units), and how many more times it
// went through a portal by then (it should not). At lag 0 it walks straight
// out.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     tools/netplay/scenarios/portal.ts [--only=<regexp>]
//
// 60 runs of up to 8 s each, at a 60 Hz tick. It prints a table, mean (min
// to max) over the runs.

import { fileURLToPath } from "node:url";
import type {
  netplay_client_result_t,
  netplay_move_command_t,
} from "../client_child.ts";
import { netplay_run } from "../run.ts";
import { Base_Build, Base_Progs } from "../../../content/base/gen/build.js";
import { EnginePak_Build } from "../../../content/base/gen/engine_pak.js";
import { Base_ReadSources } from "../../../content/base/gen/sources.js";
import { Room_Build, Room_Parse } from "../../../content/base/gen/room.js";
import { Portal_Build } from "../../../content/portal/gen/build.js";
import { Pak_Write } from "../../formats/pak.js";

type Path = NonNullable<netplay_client_result_t["path"]>;

const MAP = "portalroom";
const START = [512, 512, 24];
/** Seconds after the crossing it is measured at, before it walks back in */
const AFTER = 1.0;
/**
 * Seconds of +left or +right that turn the view by degrees: cl_yawspeed 140
 * times cl_anglespeedkey 1.5, as cl_alwaysrun 1 runs
 */
const turn = (degrees: number) => degrees / 210;

interface Case {
  id: string;
  /** A point on the second portal, and its facing, level */
  face: number[];
  facing: number[];
  moves: netplay_move_command_t[];
  seconds: number;
}

const CASES: Case[] = [
  {
    id: "opposite",
    face: [0, 512, 24],
    facing: [1, 0],
    moves: [
      { at: 0, cmd: "+attack" },
      { at: 0.1, cmd: "-attack" },
      { at: 0.3, cmd: "+left" },
      { at: 0.3 + turn(180), cmd: "-left" },
      { at: 1.8, cmd: "+use" },
      { at: 1.9, cmd: "-use" },
      { at: 2.1, cmd: "+right" },
      { at: 2.1 + turn(180), cmd: "-right" },
      { at: 3.6, cmd: "+forward" },
    ],
    seconds: 7.6,
  },
  {
    id: "same",
    face: [1024, 375, 24],
    facing: [-1, 0],
    moves: [
      { at: 0, cmd: "+left" },
      { at: turn(15), cmd: "-left" },
      { at: 0.3, cmd: "+attack" },
      { at: 0.4, cmd: "-attack" },
      { at: 0.6, cmd: "+right" },
      { at: 0.6 + turn(30), cmd: "-right" },
      { at: 1.0, cmd: "+use" },
      { at: 1.1, cmd: "-use" },
      { at: 1.3, cmd: "+left" },
      { at: 1.3 + turn(30), cmd: "-left" },
      { at: 1.7, cmd: "+forward" },
    ],
    seconds: 5.8,
  },
  {
    id: "square",
    face: [512, 1024, 24],
    facing: [0, -1],
    moves: [
      { at: 0, cmd: "+attack" },
      { at: 0.1, cmd: "-attack" },
      { at: 0.3, cmd: "+left" },
      { at: 0.3 + turn(90), cmd: "-left" },
      { at: 1.0, cmd: "+use" },
      { at: 1.1, cmd: "-use" },
      { at: 1.3, cmd: "+right" },
      { at: 1.3 + turn(90), cmd: "-right" },
      { at: 2.0, cmd: "+forward" },
    ],
    seconds: 6.0,
  },
  {
    id: "floor",
    face: [1024, 512, 24],
    facing: [-1, 0],
    moves: [
      // the wall ahead, level
      { at: 0, cmd: "+attack" },
      { at: 0.1, cmd: "-attack" },
      // straight down (cl_pitchspeed 150), then the floor underfoot
      { at: 0.3, cmd: "+lookdown" },
      { at: 1, cmd: "-lookdown" },
      { at: 1.1, cmd: "+use" },
      { at: 1.2, cmd: "-use" },
      { at: 1.8, cmd: "+forward" },
    ],
    seconds: 3.4,
  },
];
const TICRATE = 1 / 60;
const LAGS = [0, 100, 200];
const RUNS = 5;
// the baseline's seeds
const SEED = 1000;

/**
 * Icaro's base, then the portal game and a room, as one game directory: the
 * pak the room and the clients mount (the portal game's progs.dat is the
 * later pak's)
 */
async function portalPaks(): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "netplay-portal-" });
  const source = (path: string) =>
    Base_ReadSources(
      fileURLToPath(new URL(path, import.meta.url)),
    );
  const base = source("../../../content/base/");
  const room = Room_Build(
    Room_Parse(MAP, {
      title: "portal room",
      size: [1024, 1024, 256],
      light: [64, 176],
      start: { origin: START, angle: 0 },
      spawns: [[512, 800, 24]],
    }),
  );
  await Deno.mkdir(dir + "/icaro");
  await Deno.writeFile(dir + "/engine.pak", EnginePak_Build(base));
  await Deno.writeFile(
    dir + "/icaro/pak0.pak",
    Base_Build(base, Base_Progs(base)),
  );
  await Deno.writeFile(
    dir + "/icaro/pak1.pak",
    Portal_Build(source("../../../content/portal/")),
  );
  await Deno.writeFile(
    dir + "/icaro/pak2.pak",
    Pak_Write([{ name: "maps/" + MAP + ".bsp", data: room }]),
  );
  return dir + "/icaro/pak0.pak";
}

/** Steps of over 200 units in path: its crossings */
function crossings(path: Path): number[] {
  const at: number[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1].origin, b = path[i].origin;
    if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 200) at.push(i);
  }
  return at;
}

/**
 * Out of the second portal along its facing and across it AFTER seconds
 * after the first crossing, and the crossings after it by then; or null
 * without one
 */
function exit(
  path: Path,
  face: number[],
  facing: number[],
): { out: number; across: number; again: number } | null {
  const at = crossings(path);
  if (at.length === 0) return null;
  const start = path[at[0]];
  const end = path.find((p) => p.time >= start.time + AFTER);
  if (end === undefined) return null;
  const dx = end.origin[0] - face[0], dy = end.origin[1] - face[1];
  const sx = end.origin[0] - start.origin[0];
  const sy = end.origin[1] - start.origin[1];
  return {
    out: dx * facing[0] + dy * facing[1],
    across: Math.abs(-sx * facing[1] + sy * facing[0]),
    again: at.filter((i) => path[i].time <= end.time).length - 1,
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
  const pak = await portalPaks();
  console.log(
    "| cell | runs | out | across | again | error p95 | max |",
  );
  console.log("|" + " --- |".repeat(7));
  for (const c of CASES) {
    for (const lag of LAGS) {
      const id = `${c.id}/lag${lag}`;
      if (only !== undefined && !new RegExp(only).test(id)) continue;
      const out: number[] = [];
      const across: number[] = [];
      const again: number[] = [];
      const errors: number[] = [];
      for (let run = 0; run < RUNS; run++) {
        const result = await netplay_run({
          map: MAP,
          ticrate: TICRATE,
          impair: "socket",
          coop: true,
          seconds: c.seconds,
          settle: 0,
          seed: SEED + 100 * run,
          clients: [{ profile: { lag }, moves: c.moves, path: true }],
        }, { pak });
        const client = result.results[0].clients[0];
        errors.push(...client.errors);
        const found = exit(client.path ?? [], c.face, c.facing);
        if (found === null) continue;
        out.push(found.out);
        across.push(found.across);
        again.push(found.again);
      }
      errors.sort((a, b) => a - b);
      const p95 = errors[Math.ceil(0.95 * errors.length) - 1] ?? 0;
      const max = errors.at(-1) ?? 0;
      console.log(
        `| ${id} | ${out.length} | ${span(out)} | ${span(across)} | ${
          span(again)
        } | ${p95.toFixed(2)} | ${max.toFixed(2)} |`,
      );
    }
  }
  await Deno.remove(pak.slice(0, pak.lastIndexOf("/icaro/")), {
    recursive: true,
  });
}
