// The map tour (tools/dev/tour.ts, deno task dev-tour): what fails it, and
// headless tours of Icaro's base and LibreQuake, each session a child process.

import {
  assert,
  assertJson,
  assertThrows,
} from "../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import {
  dev_tour,
  dev_tour_args,
  dev_tour_failed,
  dev_tour_judge,
  type DevTourResult,
} from "../dev/tour.ts";
import type { DevLogEntry } from "../../apps/headless/mcp/sessions.ts";
import { GD_BASE_MAPS, GD_MAPS } from "../../src/platform/deno/game_data.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const failed = (results: DevTourResult[]) =>
  results.filter((r) => r.errors.length > 0).map((r) => r.map);

Deno.test("dev-tour: errors fail a tour, warnings don't", () => {
  const judge = (kind: DevLogEntry["kind"], text: string, strict = true) =>
    dev_tour_judge({ kind, text }, strict);

  assertJson(judge("error", "boom"), "error", "console.error");
  assertJson(judge("gpu", "GPUValidationError: x"), "error", "validation");
  assertJson(judge("console", "Host_Error: bad"), "error", "Host_Error");
  assertJson(judge("warn", "slow"), "warning", "console.warn");
  assertJson(judge("console", "Warning: no x"), "warning", "the engine's");
  assertJson(judge("console", "a line"), null, "anything else");

  const missing = "HTTP 404: http://127.0.0.1/static/pak9.pak";
  assertJson(judge("http", missing), "error", "LibreQuake and the base");
  assertJson(judge("http", missing, false), "note", "other content");
  assertJson(
    judge("http", "HTTP 404: http://127.0.0.1/static/maps/a.lit"),
    "note",
    "a map without a .lit",
  );
  assertJson(
    judge("http", "HTTP 500: http://127.0.0.1/x", false),
    "error",
    "any other status",
  );
});

Deno.test("dev-tour: reads its command line", () => {
  assertJson(
    dev_tour_args([
      "--base",
      "id1",
      "--game",
      "mod",
      "--renderer=webgl",
      "--tics",
      "36",
      "--timeout",
      "300",
      "a",
      "b",
    ]),
    {
      maps: ["a", "b"],
      base: "id1",
      game: ["mod"],
      renderer: "webgl",
      backend: "browser",
      tics: 36,
      timeout: 300000,
    },
    "every flag",
  );
  for (const bad of [["--renderer", "x"], ["--tics", "-1"], ["--what"]]) {
    assertThrows(
      () => dev_tour_args(bad),
      new RegExp(bad[0]),
      "refused: " + bad.join(" "),
    );
  }
});

Deno.test("dev-tour: every map of the base tours cleanly", async () => {
  const results = await dev_tour({ base: "icaro", tics: 8 });
  const maps = results.map((r) => r.map);

  assert(maps.includes(GD_BASE_MAPS.hub), "the hub is listed: " + maps);
  assert(maps.includes(GD_BASE_MAPS.next), "and the next map: " + maps);
  assert(results.at(-1)?.map?.includes(" -> "), "then a level change: " + maps);
  assertJson(failed(results), [], "no errors: " + JSON.stringify(results));
  assertJson(dev_tour_failed(results), false, "so it passes");
});

Deno.test("dev-tour: LibreQuake's maps tour cleanly", async () => {
  const maps = [GD_MAPS.hub, GD_MAPS.level];
  const results = await dev_tour({ maps, tics: 8 });

  assertJson(
    results.map((r) => r.map),
    [...maps, maps.join(" -> ")],
    "one result a map, and the level change",
  );
  assertJson(failed(results), [], "no errors: " + JSON.stringify(results));
  assert(results.slice(0, 2).every((r) => r.load_ms !== null), "load times");
});

Deno.test("dev-tour: an injected console error fails its map", async () => {
  const results = await dev_tour(
    { base: "icaro", maps: [GD_BASE_MAPS.hub, GD_BASE_MAPS.next], tics: 8 },
    {
      each: async (session, map) => {
        if (map !== GD_BASE_MAPS.hub) return;
        await session.eval(() => console.error("injected by the test"));
      },
    },
  );

  assertJson(failed(results), [GD_BASE_MAPS.hub], "only that map");
  assert(
    results[0].errors.some((e) => e.includes("injected by the test")),
    "with the error: " + results[0].errors,
  );
  assertJson(dev_tour_failed(results), true, "so the tour fails");
});

Deno.test("dev-tour: a map that fails exits 1, and the next one runs", async () => {
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "task",
      "dev-tour",
      "--base",
      "icaro",
      "--tics",
      "8",
      "no_such_map",
      GD_BASE_MAPS.hub,
    ],
    cwd: ROOT,
    env: { NO_COLOR: "1" },
  }).output();
  const text = new TextDecoder().decode(out.stdout);

  assertJson(out.code, 1, "exit status: " + text);
  assert(/FAIL +no_such_map/.test(text), "the failure: " + text);
  assert(text.includes('no map "no_such_map"'), "and why: " + text);
  assert(
    new RegExp("ok +" + GD_BASE_MAPS.hub + " ").test(text),
    "then the next: " + text,
  );
  assert(text.includes("2 maps, 1 failed"), "the count: " + text);
});
