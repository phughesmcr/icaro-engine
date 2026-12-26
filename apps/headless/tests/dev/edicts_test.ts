// apps/headless/dev/edicts.ts: finding, reading and writing edicts through the
// session runner (tools/dev/), on Icaro's base and on LibreQuake, each in a
// child process, and what keeps the game from reaching it.

import {
  assert,
  assertJson,
  assertRejects,
} from "../../../../tests/support/assert.ts";
import { dev_open, type DevSession } from "../../mcp/sessions.ts";
import type * as dev_edicts from "../../dev/edicts.ts";
import {
  GD_BASE_MAPS,
  GD_MAPS,
} from "../../../../src/platform/deno/game_data.ts";

/** An edict's origin and the abs box svLinkEdict alone writes */
const BOX = ["origin", "absmin", "absmax"];

type Fields = Pick<dev_edicts.DevEdict, "fields">;

const vector = (of: Fields, name: string) => of.fields[name].value as number[];

/** How far each of them moved */
function moved(before: Fields, after: Fields): number[][] {
  return BOX.map((name) => {
    const from = vector(before, name);
    return vector(after, name).map((v, i) => v - from[i]);
  });
}

/** The module's functions, which take wrong arguments here too */
function edicts(session: DevSession) {
  return {
    find: (...args: unknown[]): Promise<ReturnType<typeof dev_edicts.find>> =>
      session.dev("edicts", "find", ...args),
    get: (...args: unknown[]): Promise<dev_edicts.DevEdict> =>
      session.dev("edicts", "get", ...args),
    set: (...args: unknown[]): Promise<ReturnType<typeof dev_edicts.set>> =>
      session.dev("edicts", "set", ...args),
  };
}

Deno.test("dev edicts: find, read and write on Icaro's base", async () => {
  const s = await dev_open({ base: "icaro" });
  const { find, get, set } = edicts(s);
  try {
    await assertRejects(
      () => set(1, { health: 1 }),
      /edicts set refused: this process runs no server/,
      "a write before a map",
    );
    await assertRejects(() => get(1), /runs no server/, "a read before a map");
    await assertRejects(
      () => find(),
      /runs no server/,
      "a search before a map",
    );

    await s.map(GD_BASE_MAPS.next);
    await s.step({ tics: 8 });

    // finding: by classname, by field, by value
    const all = await find();
    assertJson(all.total, all.edicts.length, "every row");
    assertJson(all.edicts[0].classname, "worldspawn", "the world first");
    assertJson(
      (await find({ classname: "play*" })).edicts.map((e) => e.num),
      [1],
      "by classname",
    );
    assertJson(
      (await find({ field: "health", value: "100" })).edicts.map((e) => e.num),
      [1],
      "by a float",
    );
    const [trigger] = (await find({ classname: "trigger_changelevel" })).edicts;
    assert(trigger !== undefined, "the hub has an exit");
    const limited = await find({ field: "classname", limit: 1 });
    assertJson(
      [limited.total, limited.edicts.length],
      [all.total, 1],
      "limit",
    );
    // JSON sends an argument left out in the middle as null
    assertJson(await find(null), all, "no query");
    assertJson(
      await find({ classname: null, field: null, value: null, limit: null }),
      all,
      "empty parts",
    );
    assertJson(await get(1, null), await get(1), "no names");
    await assertRejects(
      () => find({ limit: -1 }),
      /limit wants/,
      "a bad limit",
    );
    await assertRejects(
      () => find({ value: 1 }),
      /needs a field/,
      "a value alone",
    );

    // reading: fields typed from the progs, and the client's entity
    const player = await get(1);
    assertJson(
      player.fields.classname,
      { type: "string", value: "player" },
      "a string",
    );
    assertJson(player.fields.health, { type: "float", value: 100 }, "a float");
    assertJson(player.fields.origin.type, "vector", "a vector");
    assertJson(player.fields.enemy, undefined, "a zero field is left out");
    assertJson(
      (await get(1, ["enemy"])).fields,
      { enemy: { type: "entity", value: 0 } },
      "unless named",
    );
    assertJson(player.client?.model, "progs/player.mdl", "the client's model");
    assertJson(player.client?.current, true, "updated by the last message");

    // a written origin relinks: absmin and absmax follow with no tic run
    const before = await get(trigger.num, BOX);
    assertJson(before.server.linked, true, "the trigger is linked");
    const origin = vector(before, "origin");
    const after = await set(trigger.num, {
      origin: [origin[0] + 64, origin[1] - 32, origin[2] + 16],
    });
    assertJson(
      Object.keys(after.fields),
      ["origin"],
      "set returns its writes",
    );
    assertJson(
      Object.keys(after),
      ["num", "fields", "server"],
      "and nothing of the client's",
    );
    assertJson(Object.keys(after.server), ["linked", "alpha"], "set's server");
    assertJson(after.server.linked, true, "still linked");
    assertJson(
      moved(before, await get(trigger.num, BOX)),
      [[64, -32, 16], [64, -32, 16], [64, -32, 16]],
      "relinked",
    );

    // and the client is told: noclip, so the player stays where it is put
    const at = vector(player, "origin");
    const up = [at[0], at[1], Math.round(at[2]) + 40];
    await set(1, { movetype: 8, velocity: "0 0 0", origin: up });
    await s.step({ tics: 2 });
    assertJson(
      (await get(1)).client?.msg_origins[0],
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
    assertJson((await set(1, { alpha: 0.5 })).server.alpha, 128, "alpha");

    // all or nothing: a bad name or value writes none of them
    const refused: [values: Record<string, unknown>, error: RegExp][] = [
      [{ health: 5, nosuch: 1 }, /no field nosuch/],
      [{ health: 5, frame: "high" }, /frame wants a number/],
      [{ health: 5, origin: [1, 2] }, /origin wants three numbers/],
      [{ health: 5, enemy: 100000 }, /enemy wants an edict number/],
      [{ health: 5, enemy: -1 }, /enemy wants an edict number/],
      [{ health: 5, netname: 7 }, /netname wants a Latin-1 string/],
      [{ health: 5, think: "no_such_function" }, /think wants the name/],
      [{}, /set wants/],
    ];
    for (const [values, error] of refused) {
      await assertRejects(() => set(1, values), error, JSON.stringify(values));
    }
    assertJson((await get(1)).fields.health.value, 100, "nothing was written");
    await assertRejects(() => get(all.count), /no edict/, "past the last");
    await assertRejects(() => get(-1), /no edict/, "before the first");
    await assertRejects(
      () => set(1.5, { health: 1 }),
      /no edict/,
      "not a number",
    );

    // a free edict has no fields and takes none
    await s.serverEval(async (load, num) => {
      const { edFree } = await load("src/vm/edict.ts");
      const { sv } = await load("src/server/state.ts");
      edFree(sv.edicts[num]);
    }, trigger.num);
    const freed = await get(trigger.num);
    assertJson([freed.free, freed.fields], [true, {}], "freed");
    await assertRejects(
      () => set(trigger.num, { health: 1 }),
      /is free/,
      "freed",
    );
    assert(
      (await find()).edicts.every((e) => e.num !== trigger.num),
      "a free edict isn't found",
    );

    // a guest, as a hosted room has: active, and not on the loopback socket
    await s.serverEval(async (load) => {
      const { svs } = await load("src/server/state.ts");
      svs.clients[1].active = true;
      svs.clients[1].netconnection = null;
    });
    await assertRejects(
      () => set(1, { health: 1 }),
      /edicts set refused: client 1 is not the loopback one/,
      "with a guest",
    );
    assertJson((await get(1)).fields.health.value, 100, "not written");
  } finally {
    await s.close();
  }
});

Deno.test("dev edicts: relinking and functions on LibreQuake", async () => {
  const s = await dev_open(); // LibreQuake, the repository's data
  const { find, get, set } = edicts(s);
  try {
    await s.map(GD_MAPS.level);
    await s.step({ tics: 36 }); // items drop to the floor

    const [item] = (await find({ classname: "item_health", limit: 1 })).edicts;
    const before = await get(item.num, BOX);
    const [x, y, z] = vector(before, "origin");
    await set(item.num, { origin: `${x + 8} ${y} ${z + 24}` });
    assertJson(
      moved(before, await get(item.num, BOX)),
      [[8, 0, 24], [8, 0, 24], [8, 0, 24]],
      "relinked",
    );

    const written = await set(item.num, { think: "SUB_Null" });
    assertJson(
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

// goto waits while the lift under the player moves, however slowly (macros.ts):
// at this speed it comes no nearer for longer than a walk may be stuck
Deno.test("dev edicts: goto rides a lift that was made slow", async () => {
  const s = await dev_open();
  try {
    await s.map("lq_e4m4");
    await s.request("cmd", { text: "god" });
    await s.request("cmd", { text: "notarget" });
    await edicts(s).set(48, { speed: 3 });
    await s.request("cmd", { text: "setpos -1496 -344 -311" });
    await s.request("cmd", { text: "noclip" }); // setpos turned it on
    const walked = await s.request("goto", {
      pos: [-1496, -344, -200],
      ents: 0,
      stop_on_enemy: false,
    });
    const { text } = walked as { text: string };
    assert(/^goto \S+: arrived /.test(text), text.split("\n")[0]);
  } finally {
    await s.close();
  }
});

// dev_run_test.js checks nothing the game or the servers import reaches
// apps/headless/dev/
Deno.test("dev edicts: loading them registers no command or cvar", async () => {
  const s = await dev_open({ base: "icaro" });
  try {
    await s.map(GD_BASE_MAPS.next);
    const registered = async () => [
      await s.dev("commands", "find", "*"),
      await s.dev("cvars", "find", "*"),
    ];
    const before = await registered();
    await s.dev("edicts", "find");
    assertJson(await registered(), before, "commands and cvars");
  } finally {
    await s.close();
  }
});
