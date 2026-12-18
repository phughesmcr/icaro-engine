// Web-only developer tool, no Quake equivalent: a fall through a portal pair at
// high ping (docs/design/portal-gun.md, stage 3). In a room of Icaro's base
// with the portal game (content/portal/), one client opens a portal on the
// wall ahead (x 1024, facing -x), looks straight down and opens the second
// under its feet, falls in and comes out of the wall facing -x, then walks
// on (+forward). Its moves sent before it saw the crossing still face down,
// so the server turns them by it; those it sent after it predicted the
// crossing say so, and are not turned twice. The scenario measures, from the
// server origins of the acknowledged moves, how far the player went out of
// the wall and across it 1.2 s after. At lag 0 it walks straight out.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     tools/netplay/scenarios/portal.js [--only=<regexp>]
//
// 15 runs of 3.4 s each, at a 60 Hz tick. It prints a table, mean (min to
// max) over the runs.

import { fileURLToPath } from "node:url";
import { netplay_run } from "../run.ts";
import { Base_Build, Base_Progs } from "../../../content/base/gen/build.js";
import { EnginePak_Build } from "../../../content/base/gen/engine_pak.js";
import { Base_ReadSources } from "../../../content/base/gen/sources.js";
import { Room_Build, Room_Parse } from "../../../content/base/gen/room.js";
import { Portal_Build } from "../../../content/portal/gen/build.js";
import { Pak_Write } from "../../formats/pak.js";

const MAP = "portalroom";
const START = [512, 512, 24];
/** The wall portal's face, and its facing, -x */
const WALL = 1024;
/** Seconds after the crossing it is measured at, before it walks back in */
const AFTER = 1.2;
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
async function portalPaks() {
  const dir = await Deno.makeTempDir({ prefix: "netplay-portal-" });
  const source = (path) =>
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

/**
 * Out of the wall and across it AFTER seconds after the crossing (the first
 * step of over 200 units), or null without one
 */
function exit(path) {
  const at = path.findIndex((p, i) =>
    i > 0 && Math.hypot(
        p.origin[0] - path[i - 1].origin[0],
        p.origin[2] - path[i - 1].origin[2],
      ) > 200
  );
  if (at < 0) return null;
  const end = path.find((p) => p.time >= path[at].time + AFTER);
  if (end === undefined) return null;
  return {
    out: WALL - end.origin[0],
    across: Math.abs(end.origin[1] - path[at].origin[1]),
  };
}

const mean = (values) =>
  values.reduce((a, b) => a + b, 0) / (values.length || 1);
const span = (values) =>
  `${mean(values).toFixed(1)} (${Math.min(...values).toFixed(1)} to ${
    Math.max(...values).toFixed(1)
  })`;

if (import.meta.main) {
  const only = Deno.args.find((a) => a.startsWith("--only="))?.slice(7);
  const pak = await portalPaks();
  console.log("| cell | runs | out | across | error p95 | max |");
  console.log("|" + " --- |".repeat(6));
  for (const lag of LAGS) {
    const id = `lag${lag}`;
    if (only !== undefined && !new RegExp(only).test(id)) continue;
    const out = [];
    const across = [];
    const errors = [];
    for (let run = 0; run < RUNS; run++) {
      const result = await netplay_run({
        map: MAP,
        ticrate: TICRATE,
        impair: "socket",
        coop: true,
        seconds: 3.4,
        settle: 0,
        seed: SEED + 100 * run,
        clients: [{
          profile: { lag },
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
          path: true,
        }],
      }, { pak });
      const client = result.results[0].clients[0];
      errors.push(...client.errors);
      const found = exit(client.path ?? []);
      if (found === null) continue;
      out.push(found.out);
      across.push(found.across);
    }
    errors.sort((a, b) => a - b);
    const p95 = errors[Math.ceil(0.95 * errors.length) - 1] ?? 0;
    const max = errors[errors.length - 1] ?? 0;
    console.log(
      `| ${id} | ${out.length} | ${span(out)} | ${span(across)} | ${
        p95.toFixed(2)
      } | ${max.toFixed(2)} |`,
    );
  }
  await Deno.remove(pak.slice(0, pak.lastIndexOf("/icaro/")), {
    recursive: true,
  });
}
