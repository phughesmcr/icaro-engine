// src/app/dev/edicts.ts: finding, reading and writing edicts through the
// session runner (tools/dev/), on Icaro's base and on LibreQuake, each in a
// child process, and what keeps the game from reaching it.

import { fileURLToPath } from "node:url";
import { dev_open } from "../tools/dev/session.ts";
import { analyse } from "../tools/layer_graph.js";
import { GD_BASE_MAPS, GD_MAPS } from "../server/game_data.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function assert(condition, message) {
  if (condition !== true) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`);
}

async function assertRejects(promise, pattern, message) {
  try {
    await promise;
  } catch (err) {
    assert(
      pattern.test(err.message),
      `${message}: wrong error: ${err.message}`,
    );
    return;
  }
  throw new Error(message + ": did not reject");
}

/** An edict's origin and the abs box SV_LinkEdict alone writes */
const BOX = ["origin", "absmin", "absmax"];

/** How far each of them moved */
function moved(before, after) {
  return BOX.map((name) =>
    after.fields[name].value.map((v, i) => v - before.fields[name].value[i])
  );
}

function edicts(session) {
  return {
    find: (...args) => session.dev("edicts", "find", ...args),
    get: (...args) => session.dev("edicts", "get", ...args),
    set: (...args) => session.dev("edicts", "set", ...args),
  };
}

Deno.test("dev edicts: find, read and write on Icaro's base", async () => {
  const s = await dev_open({ base: "icaro" });
  const { find, get, set } = edicts(s);
  try {
    await assertRejects(
      set(1, { health: 1 }),
      /edicts set refused: this process runs no server/,
      "a write before a map",
    );
    await assertRejects(get(1), /runs no server/, "a read before a map");
    await assertRejects(find(), /runs no server/, "a search before a map");

    await s.map(GD_BASE_MAPS.hub);
    await s.step(8);

    // finding: by classname, by field, by value
    const all = await find();
    assertEqual(all.total, all.edicts.length, "every row");
    assertEqual(all.edicts[0].classname, "worldspawn", "the world first");
    assertEqual(
      (await find({ classname: "play*" })).edicts.map((e) => e.num),
      [1],
      "by classname",
    );
    assertEqual(
      (await find({ field: "health", value: "100" })).edicts.map((e) => e.num),
      [1],
      "by a float",
    );
    const [trigger] = (await find({ classname: "trigger_changelevel" })).edicts;
    assert(trigger !== undefined, "the hub has an exit");
    const limited = await find({ field: "classname", limit: 1 });
    assertEqual(
      [limited.total, limited.edicts.length],
      [all.total, 1],
      "limit",
    );
    // JSON sends an argument left out in the middle as null
    assertEqual(await find(null), all, "no query");
    assertEqual(
      await find({ classname: null, field: null, value: null, limit: null }),
      all,
      "empty parts",
    );
    assertEqual(await get(1, null), await get(1), "no names");
    await assertRejects(find({ limit: -1 }), /limit wants/, "a bad limit");
    await assertRejects(find({ value: 1 }), /needs a field/, "a value alone");

    // reading: fields typed from the progs, and the client's entity
    const player = await get(1);
    assertEqual(
      player.fields.classname,
      { type: "string", value: "player" },
      "a string",
    );
    assertEqual(player.fields.health, { type: "float", value: 100 }, "a float");
    assertEqual(player.fields.origin.type, "vector", "a vector");
    assertEqual(player.fields.enemy, undefined, "a zero field is left out");
    assertEqual(
      (await get(1, ["enemy"])).fields,
      { enemy: { type: "entity", value: 0 } },
      "unless named",
    );
    assertEqual(player.client.model, "progs/player.mdl", "the client's model");
    assertEqual(player.client.current, true, "updated by the last message");

    // a written origin relinks: absmin and absmax follow with no tic run
    const before = await get(trigger.num, BOX);
    assertEqual(before.server.linked, true, "the trigger is linked");
    const origin = before.fields.origin.value;
    const after = await set(trigger.num, {
      origin: [origin[0] + 64, origin[1] - 32, origin[2] + 16],
    });
    assertEqual(
      Object.keys(after.fields),
      ["origin"],
      "set returns its writes",
    );
    assertEqual(after.server.linked, true, "still linked");
    assertEqual(
      moved(before, await get(trigger.num, BOX)),
      [[64, -32, 16], [64, -32, 16], [64, -32, 16]],
      "relinked",
    );

    // and the client is told: noclip, so the player stays where it is put
    const at = player.fields.origin.value;
    const up = [at[0], at[1], Math.round(at[2]) + 40];
    await set(1, { movetype: 8, velocity: "0 0 0", origin: up });
    await s.step(2);
    assertEqual(
      (await get(1)).client.msg_origins[0],
      up,
      "the client's last update",
    );

    // each type of value, and finding by it
    await set(trigger.num, { targetname: "dev exit", enemy: 1 });
    for (
      const query of [
        { field: "targetname", value: "dev exit" },
        { field: "enemy", value: 1 },
        { field: "enemy" },
        { field: "origin", value: after.fields.origin.value },
      ]
    ) {
      assert(
        (await find(query)).edicts.some((e) => e.num === trigger.num),
        "not found by " + JSON.stringify(query),
      );
    }
    assertEqual((await set(1, { alpha: 0.5 })).server.alpha, 128, "alpha");

    // all or nothing: a bad name or value writes none of them
    for (
      const [values, error] of [
        [{ health: 5, nosuch: 1 }, /no field nosuch/],
        [{ health: 5, frame: "high" }, /frame wants a number/],
        [{ health: 5, origin: [1, 2] }, /origin wants three numbers/],
        [{ health: 5, enemy: 100000 }, /enemy wants an edict number/],
        [{ health: 5, enemy: -1 }, /enemy wants an edict number/],
        [{ health: 5, netname: 7 }, /netname wants a Latin-1 string/],
        [{ health: 5, think: "no_such_function" }, /think wants the name/],
        [{}, /set wants/],
      ]
    ) {
      await assertRejects(set(1, values), error, JSON.stringify(values));
    }
    assertEqual((await get(1)).fields.health.value, 100, "nothing was written");
    await assertRejects(get(all.count), /no edict/, "past the last");
    await assertRejects(get(-1), /no edict/, "before the first");
    await assertRejects(set(1.5, { health: 1 }), /no edict/, "not a number");

    // a free edict has no fields and takes none
    await s.eval(async (load, num) => {
      const { ED_Free } = await load("src/core/pr_edict.ts");
      const { sv } = await load("src/core/server/server.ts");
      ED_Free(sv.edicts[num]);
    }, trigger.num);
    const freed = await get(trigger.num);
    assertEqual([freed.free, freed.fields], [true, {}], "freed");
    await assertRejects(set(trigger.num, { health: 1 }), /is free/, "freed");
    assert(
      (await find()).edicts.every((e) => e.num !== trigger.num),
      "a free edict isn't found",
    );

    // a guest, as a hosted room has: active, and not on the loopback socket
    await s.eval(async (load) => {
      const { svs } = await load("src/core/server/server.ts");
      svs.clients[1].active = true;
      svs.clients[1].netconnection = null;
    });
    await assertRejects(
      set(1, { health: 1 }),
      /edicts set refused: client 1 is not the loopback one/,
      "with a guest",
    );
    assertEqual((await get(1)).fields.health.value, 100, "not written");
  } finally {
    await s.close();
  }
});

Deno.test("dev edicts: relinking and functions on LibreQuake", async () => {
  const s = await dev_open(); // LibreQuake, the repository's data
  const { find, get, set } = edicts(s);
  try {
    await s.map(GD_MAPS.level);
    await s.step(36); // items drop to the floor

    const [item] = (await find({ classname: "item_health", limit: 1 })).edicts;
    const before = await get(item.num, BOX);
    const [x, y, z] = before.fields.origin.value;
    await set(item.num, { origin: `${x + 8} ${y} ${z + 24}` });
    assertEqual(
      moved(before, await get(item.num, BOX)),
      [[8, 0, 24], [8, 0, 24], [8, 0, 24]],
      "relinked",
    );

    const written = await set(item.num, { think: "SUB_Null" });
    assertEqual(
      written.fields.think,
      { type: "function", value: "SUB_Null" },
      "a function",
    );
    assert(
      (await find({ field: "think", value: "SUB_Null" })).edicts
        .some((e) => e.num === item.num),
      "found by its function",
    );
  } finally {
    await s.close();
  }
});

Deno.test("dev edicts: no console command or builtin leads to them", async () => {
  // a command or builtin that called them would have to import the module
  const { edges } = analyse(ROOT);
  assert(
    edges.some((e) => e.from === "src/app/dev/edicts.ts"),
    "the graph doesn't know the module",
  );
  assertEqual(
    edges.filter((e) => e.to === "src/app/dev/edicts.ts").map((e) => e.from),
    [],
    "importers",
  );

  // and loading it, as a session's first call does, registers nothing
  const s = await dev_open({ base: "icaro" });
  try {
    await s.map(GD_BASE_MAPS.hub);
    const registered = async () => [
      await s.dev("commands", "find", "*"),
      await s.dev("cvars", "find", "*"),
    ];
    const before = await registered();
    await s.dev("edicts", "find");
    assertEqual(await registered(), before, "commands and cvars");
  } finally {
    await s.close();
  }
});
