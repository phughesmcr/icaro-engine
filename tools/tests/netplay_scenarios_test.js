// tools/netplay/scenarios/: what they refuse, with a clear error, and the
// temporary folder their runs use.

import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { dev_temp_dir } from "../dev/temp_dir.ts";
import { readResults } from "../netplay/scenarios/baseline.ts";
import { withEntities } from "../netplay/scenarios/map_patch.ts";
import { MOVERS } from "../netplay/scenarios/movers.ts";
import { spawnAtTeleporter } from "../netplay/scenarios/teleport.ts";

/** A map file with these entities and nothing else */
const mapOf = (...entities) => withEntities(new Uint8Array(124), entities);
const door = (model) => `{ "classname" "func_door" "model" "${model}" }`;

Deno.test("a map without the scenario's doors or teleporter is refused", () => {
  const patch = (bsp) => MOVERS.door.patch(bsp, 100);
  assertThrows(
    () => patch(mapOf(door("*15"))),
    Error,
    "the map has no func_door with model *16",
  );
  patch(mapOf(door("*15"), door("*16")));
  assertThrows(
    () => spawnAtTeleporter(mapOf(door("*1"))),
    Error,
    "the map has no trigger_teleport with target tp2_outside",
  );
});

Deno.test("a results file from an older baseline is refused", async () => {
  await using dir = await dev_temp_dir("icaro-netplay-results-");
  const path = dir.path + "/results.jsonl";
  assertEquals(await readResults(path), []);

  const failed = { id: "a", error: "no room" };
  const now = { id: "b", clients: [{ corrections: [], snapshots: {} }] };
  const lines = (...records) =>
    records.map((r) => JSON.stringify(r) + "\n").join("");
  await Deno.writeTextFile(path, lines(failed, now));
  assertEquals(await readResults(path), [failed, now]);

  for (const client of [{ corrections: [] }, { snapshots: {} }]) {
    await Deno.writeTextFile(path, lines(now, { id: "c", clients: [client] }));
    await assertRejects(
      () => readResults(path),
      Error,
      "results file is from an older version",
    );
  }
});

Deno.test("a temporary folder that is already gone doesn't hide the run's error", async () => {
  await assertRejects(
    async () => {
      await using dir = await dev_temp_dir("icaro-temp-dir-");
      await Deno.remove(dir.path);
      throw new RangeError("the run's own");
    },
    RangeError,
    "the run's own",
  );
});
