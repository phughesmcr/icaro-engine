// apps/headless/mcp/session_child.ts as a process, with the flags sessions.ts
// gives each profile's child (read and env; benchmark's adds --benchmark): its
// protocol, a seeded run that gives the same state hash twice, in one process
// and in two, the fair-play refusal of the map tier and truth without a local
// server, truth off unless asked for, the benchmark child's refusals and
// observation, its fair impulses, its refused loads and their record, and play's
// cheat impulses. One test runs a benchmark engine in this process, to reach the
// impulse and load commands by an alias.

import { assert } from "../../../../tests/support/assert.ts";
import { TextLineStream } from "@std/streams/text-line-stream";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import { play_backend } from "../../mcp/sessions.ts";
import {
  session_child_open,
  session_child_run,
} from "../../mcp/session_child.ts";

const ROOT = new URL("../../../../", import.meta.url);
const CONTENT = { base: null, argv: [], gamedirs: [] };

// A child of the profile, with sessions.ts's flags, and its pipes; call sends
// an op and resolves with its reply
function spawn(profile = "play") {
  const child = new Deno.Command(Deno.execPath(), {
    args: play_backend("headless", ROOT, profile).args,
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const writer = child.stdin.getWriter();
  const lines = child.stdout.pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream())[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  let next = 1;
  return {
    child,
    // One line to the child, and the next line from it
    async send(message) {
      await writer.write(encoder.encode(JSON.stringify(message) + "\n"));
    },
    async read() {
      const { value, done } = await lines.next();
      assert(done !== true, "the child ended");
      return JSON.parse(value);
    },
    async call(op, ...args) {
      const id = next++;
      await writer.write(
        encoder.encode(JSON.stringify({ id, op, args }) + "\n"),
      );
      const { value, done } = await lines.next();
      assert(done !== true, op + ": the child ended");
      const reply = JSON.parse(value);
      assert(reply.id === id, op + ": reply " + value);
      return reply;
    },
    // The text of an op that must succeed, with its tic and hash
    async ok(op, args = {}) {
      const r = await this.call(op, args);
      assert(r.ok === true, op + " " + JSON.stringify(args) + ": " + r.error);
      return r.result;
    },
    async end() {
      await writer.close().catch(() => {});
      return await child.status;
    },
  };
}

const LOG = [
  ["step", { buttons: "forward", tics: 72 }],
  ["step", { yaw: 90, buttons: "forward,attack", tics: 90 }],
  ["cmd", { text: "give h 10" }],
  ["step", { buttons: "jump", tics: 36 }],
  ["step", { tics: 144 }],
];

async function play(s, seed) {
  const start = await s.ok("start", { map: GD_MAPS.level, skill: 1, seed });
  let end = start;
  for (const [op, args] of LOG) end = await s.ok(op, args);
  return { start, end };
}

const same = (a, b) => a.tic === b.tic && a.hash === b.hash;

Deno.test("session_child: a seeded run gives the same hash twice, in one process and in two", async () => {
  const one = spawn();
  const two = spawn();
  try {
    const [opened] = await Promise.all(
      [one, two].map((s) => s.ok("open", CONTENT)),
    );
    assert(opened.protocol === 2, "open: " + JSON.stringify(opened));

    // The process's first game against a second process's, then a restart
    const [a, b] = await Promise.all([play(one, 1234), play(two, 1234)]);
    const c = await play(one, 1234);
    for (const [name, r] of [["a second process", b], ["a restart", c]]) {
      assert(/^[0-9a-f]{8}$/.test(a.end.hash), "a hash: " + a.end.hash);
      assert(same(a.start, r.start), name + " at start");
      assert(
        same(a.end, r.end),
        name + " diverged:\n" + a.end.text + "\n---\n" + r.end.text,
      );
    }
    assert(a.end.tic > 300, "the log ran " + a.end.tic + " tics");

    const d = await play(two, 99);
    assert(d.end.hash !== a.end.hash, "seed 99 ends as seed 1234 does");
  } finally {
    await Promise.all([one.end(), two.end()]);
  }
});

Deno.test("session_child: the map tier and truth need a local server; the protocol's refusals", async () => {
  const s = spawn();
  try {
    const before = await s.call("observe", {});
    assert(before.ok === false && /open the session first/.test(before.error));
    const bad = await s.call("open", { base: "../x", argv: [], gamedirs: [] });
    assert(bad.ok === false && /-base takes/.test(bad.error), bad.error);
    await s.ok("open", CONTENT);
    const twice = await s.call("open", CONTENT);
    assert(twice.ok === false && /already running/.test(twice.error));
    const unknown = await s.call("eval", "1");
    assert(unknown.ok === false && /unknown op/.test(unknown.error));
    // dev-style positional arguments are refused, not run as defaults
    const positional = await s.call("step", 10, { buttons: "forward" });
    assert(positional.ok === false && /one object/.test(positional.error));
    const list = await s.call("step", [10]);
    assert(list.ok === false && /one object/.test(list.error));

    await s.ok("start", { seed: 1 });
    await s.ok("observe", { map: 5, truth: true });

    await s.ok("cmd", { text: "disconnect" });
    for (
      const [op, args] of [
        ["observe", { map: 21 }],
        ["observe", { truth: true }],
        ["step", { map: 5 }],
        ["goto", { id: 1, map: 5 }],
      ]
    ) {
      const r = await s.call(op, args);
      assert(
        r.ok === false && /needs a local server/.test(r.error),
        op + " " + JSON.stringify(args) + " was not refused: " +
          JSON.stringify(r),
      );
    }
    // a truth left out is simply off without a server
    await s.ok("observe", {});
    await s.ok("observe", { truth: false });

    const closed = await s.call("close");
    assert(closed.ok === true && closed.result === null, "close");
    const status = await s.end();
    assert(status.code === 0, "exit code " + status.code);
  } finally {
    await s.end();
  }
});

// The facts only truth gives in an observation: monster hp, brush entities
// (doors, buttons, lifts, ...) and the level's exits and teleporters
const TRUTH_ONLY =
  /^#[0-9]+ .*hp[0-9]+$|^#[0-9]+ (door|secret_door|button|lift|train|gate|exit|teleport) /m;

// The text of an observation, without its footer
const entities = (text) => text.split("\n").filter((l) => l.startsWith("#"));

Deno.test("session_child: truth is off unless asked for, on every op that observes", async () => {
  const s = spawn();
  try {
    const opened = await s.ok("open", CONTENT);
    assert(opened.profile === "play", "open: " + JSON.stringify(opened));
    const start = await s.ok("start", { seed: 1 });
    assert(!TRUTH_ONLY.test(start.text), "start told truth:\n" + start.text);
    const told = await s.ok("start", { seed: 1, truth: true });
    assert(TRUTH_ONLY.test(told.text), "truth: true told none:\n" + told.text);
    const grunt = Number(/^#([0-9]+) grunt /m.exec(told.text)?.[1]);
    assert(grunt > 0, "no grunt in:\n" + told.text);
    for (
      const [op, args] of [
        ["observe", { ents: 64 }],
        ["step", { ents: 64, tics: 2 }],
        ["turn_to", { ents: 64, yaw: 90 }],
        ["goto", { ents: 64, pos: [0, 0, 0], max_tics: 2 }],
        ["attack", { ents: 64, id: grunt, max_tics: 2 }],
      ]
    ) {
      const off = await s.ok(op, args);
      assert(!TRUTH_ONLY.test(off.text), op + " told truth:\n" + off.text);
      const on = await s.ok(op, { ...args, truth: true });
      assert(TRUTH_ONLY.test(on.text), op + " truth: true:\n" + on.text);
    }
  } finally {
    await s.end();
  }
});

// A refused call's error, which must name the benchmark profile
async function refused(s, op, args, pattern = /not in the benchmark profile/) {
  const r = await s.call(op, args);
  assert(
    r.ok === false && pattern.test(r.error),
    op + " " + JSON.stringify(args) + " was not refused: " + JSON.stringify(r),
  );
}

Deno.test("session_child: benchmark refuses the macros, cmd, truth, the map tier and the console over its pipes", async () => {
  const s = spawn("benchmark");
  try {
    const opened = await s.ok("open", CONTENT);
    assert(opened.profile === "benchmark", "open: " + JSON.stringify(opened));

    // With no game the console is up and takes the keys: only escape works
    for (const c of "god") await refused(s, "key", { name: c });
    await refused(s, "key", { name: "enter" });
    await refused(s, "key", { name: "~" });
    await refused(s, "key", { name: "`" });

    await s.ok("start", { seed: 1 });
    for (
      const [op, args] of [
        ["goto", { pos: [0, 0, 0] }],
        ["use", {}],
        ["turn_to", { yaw: 90 }],
        ["attack", { id: 1 }],
        ["cmd", { text: "god" }],
        ["exec", { code: "return 1" }],
        ["observe", { truth: true }],
        ["observe", { map: 5 }],
        ["step", { map: 21 }],
        ["step", { truth: true }],
        ["start", { truth: true }],
        ["key", { name: "~" }],
      ]
    ) await refused(s, op, args);
    const unknown = await s.call("eval", {});
    assert(unknown.ok === false && /unknown op/.test(unknown.error));

    // Options' Go to console, by menu and by the cursor and enter
    await s.ok("key", { name: "escape" });
    await s.ok("menu", { label: "options" });
    await refused(s, "menu", { label: "console" });
    await refused(s, "menu", { label: "options.console" });
    let ui = "";
    for (let i = 0; i < 32 && !/>\s*Go to console/.test(ui); i++) {
      ui = (await s.ok("key", { name: "down" })).text;
    }
    assert(/>\s*Go to console/.test(ui), "the cursor: " + ui);
    await refused(s, "key", { name: "enter" });
    const after = await s.ok("observe", { ents: 0 });
    assert(after.text.includes("ui=menu:"), "left the menu: " + after.text);

    // The game runs on, by raw input
    await s.ok("key", { name: "escape" });
    await s.ok("key", { name: "escape" });
    const game = (await s.ok("observe", { ents: 0 })).text;
    assert(game.includes("ui=") === false, "not in the game: " + game);
    await s.ok("step", { buttons: "forward", tics: 10 });
  } finally {
    await s.end();
  }
});

Deno.test("session_child: a benchmark observation has nothing only the server knows, and nothing out of sight", async () => {
  const play = spawn();
  const bench = spawn("benchmark");
  try {
    await Promise.all([play.ok("open", CONTENT), bench.ok("open", CONTENT)]);
    // lq_e1m2's start: an item in sight, grunts behind a wall
    const run = async (s, args = {}) => {
      await s.ok("start", { seed: 7, map: GD_MAPS.next });
      return (await s.ok("observe", { ents: 64, ...args })).text;
    };
    const [told, blind, seen] = await Promise.all([
      run(play, { truth: true }),
      run(play),
      run(bench),
    ]);
    // The same game: what play is told with truth, and sees out of sight
    assert(TRUTH_ONLY.test(told), "play with truth told none:\n" + told);
    assert(
      entities(blind).some((l) => / hidden( |$)/.test(l)),
      "nothing out of sight to hide here:\n" + blind,
    );
    assert(!TRUTH_ONLY.test(seen), "benchmark told truth:\n" + seen);
    const lines = entities(seen);
    assert(lines.length > 0, "benchmark sees nothing:\n" + seen);
    for (const l of lines) {
      assert(/ hidden( |$)/.test(l) === false, "out of sight: " + l);
      assert(blind.includes(l), "not in play's view: " + l);
    }
    // Play's entities in sight are benchmark's, but those past a closed door
    const visible = entities(blind).filter((l) => !/ hidden( |$)/.test(l));
    assert(
      visible.length >= lines.length,
      "benchmark:\n" + seen + "\n---\nplay:\n" + blind,
    );
  } finally {
    await Promise.all([play.end(), bench.end()]);
  }
});

// The status line's ammo and keys: "[sh25 nl0 rk0 ce0] keys=-"
const STOCK = /\[sh[0-9]+ nl[0-9]+ rk([0-9]+) ce[0-9]+\] keys=(\S+)/;

Deno.test("session_child: benchmark sends only the game's fair impulses, loads no save, and records both", async () => {
  const s = spawn("benchmark");
  try {
    await s.ok("open", CONTENT);
    const started = await s.ok("start", { seed: 1 });
    assert(
      Array.isArray(started.record) && started.record.length === 0,
      "start's record: " + JSON.stringify(started.record),
    );
    // id's cheats: every weapon, ammo and key; the runes; the quad
    const list =
      /impulse (9|11|255) is not in the benchmark profile \(the game's fair impulses: 1-8, 10, 12\)/;
    for (const impulse of [9, 11, 255]) {
      await refused(s, "step", { impulse, tics: 2 }, list);
    }
    const stepped = await s.ok("step", { impulse: 2, tics: 10 });
    const stock = STOCK.exec(stepped.text);
    assert(
      stock !== null && stock[1] === "0" && stock[2] === "-",
      stepped.text,
    );
    // the refusals came with the next result, at the tic they were sent at;
    // impulse 2 at the step's first tic
    const t = started.tic;
    assert(
      JSON.stringify(stepped.record) === JSON.stringify([
        { tic: t, impulse: [9], refused: true },
        { tic: t, impulse: [11], refused: true },
        { tic: t, impulse: [255], refused: true },
        { tic: t + 1, impulse: [2], refused: false },
      ]),
      "record: " + JSON.stringify(stepped.record),
    );
    // A key bound to a weapon (default.cfg's 3) runs its binding
    await s.ok("key", { name: "3" });
    const bound = await s.ok("step", { tics: 2 });
    assert(
      bound.record.length === 1 && bound.record[0].impulse[0] === 3 &&
        bound.record[0].refused === false,
      "key 3: " + JSON.stringify(bound.record),
    );

    // Saving stays; the Load menu's slots, by menu and by enter, are refused
    const load = /loading a save is not in the benchmark profile/;
    await s.ok("key", { name: "escape" });
    await s.ok("menu", { label: "single player" });
    await s.ok("menu", { label: "save" });
    await s.ok("menu", { label: "save.s0" });
    await s.ok("key", { name: "escape" });
    await s.ok("menu", { label: "single player" });
    await s.ok("menu", { label: "load" });
    await refused(s, "menu", { label: "Slot 1" }, load);
    await refused(s, "key", { name: "enter" }, load);
    const left = await s.ok("observe", { ents: 0 });
    assert(
      left.text.includes("ui=menu:load"),
      "left the Load menu: " + left.text,
    );
    assert(
      JSON.stringify(left.record.map((r) => [r.load, r.refused])) ===
        JSON.stringify([["s0", true], ["s0", true]]),
      "record: " + JSON.stringify(left.record),
    );
  } finally {
    await s.end();
  }
});

Deno.test("session_child: play still sends a QuakeC cheat impulse, and has no record", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { seed: 1 });
    const r = await s.ok("step", { impulse: 9, tics: 2 });
    const stock = STOCK.exec(r.text);
    assert(stock !== null && stock[1] !== "0" && stock[2] !== "-", r.text);
    assert(r.record === undefined, "play's record: " + JSON.stringify(r));
    for (const impulse of [11, 255]) await s.ok("step", { impulse, tics: 2 });
  } finally {
    await s.end();
  }
});

// In this process: the commands every route ends in, reached by an alias
// that no check before knows, and sv_autoload. This file's only engine.
Deno.test("session_child: benchmark's impulse and load commands refuse an alias's, and sv_autoload stays 0", async () => {
  const e = await session_child_open({
    content: CONTENT,
    profile: "benchmark",
  });
  const run = (op, args) => session_child_run(e, op, args);
  const exec = (text) => e.cmd.cmdExecuteString(text, e.cmdState.srcCommand);
  await run("start", { seed: 1 });
  exec('alias cheat "impulse 9"');
  exec("bind k cheat");
  exec('alias reload "load s0"');
  exec("bind l reload");
  await run("key", { name: "k" });
  const cheat = await run("step", { tics: 2 });
  const stock = STOCK.exec(cheat.text);
  assert(stock !== null && stock[1] === "0" && stock[2] === "-", cheat.text);
  await run("key", { name: "l" });
  const reload = await run("step", { tics: 2 });
  const record = [...cheat.record, ...reload.record];
  assert(
    record.length === 2 &&
      record[0].impulse?.[0] === 9 && record[0].refused === true &&
      record[1].load === "s0" && record[1].refused === true,
    "record: " + JSON.stringify(record),
  );

  e.cvar.cvarSet("sv_autoload", "2");
  await run("observe", { ents: 0 });
  assert(e.serverCvars.sv_autoload.value === 0, "sv_autoload came back");
});

// exec's program calls the child's own ops, with its gate and its hash
const EXEC_CODE = `
  const first = await start({ map: "${GD_MAPS.level}", skill: 1, seed: 77 });
  await step({ buttons: "forward", tics: 72 });
  await step({ yaw: 90, buttons: "forward,attack", tics: 60 });
  await cmd({ text: "give h 10" });
  const o = await step({ buttons: "jump", tics: 36 });
  return { hp: o.status.hp, tic: o.tic, entities: o.entities.length, first: first.tic };`;

Deno.test("session_child: an exec run ends in the hash its calls give one by one, and uses the gate", async () => {
  const a = spawn();
  const b = spawn();
  try {
    await Promise.all([a, b].map((s) => s.ok("open", CONTENT)));
    const ran = await a.ok("exec", { code: EXEC_CODE });
    const result = JSON.parse(ran.text);
    assert(result.ended === "returned", ran.text);
    assert(
      result.value.tic === ran.tic && result.value.hp > 0 &&
        result.value.entities > 0,
      JSON.stringify(result.value),
    );
    assert(
      result.calls.map((c) => c.op).join() === "start,step,step,cmd,step",
      JSON.stringify(result.calls.map((c) => c.op)),
    );
    assert(result.tics > 168, "tics " + result.tics);

    // The same calls, one at a time in another process: the same state
    let end = null;
    for (const c of result.calls) end = await b.ok(c.op, JSON.parse(c.args));
    assert(
      end.tic === ran.tic && end.hash === ran.hash &&
        /^[0-9a-f]{8}$/.test(ran.hash),
      "exec: " + ran.tic + " " + ran.hash + ", calls: " + end.tic + " " +
        end.hash,
    );
    assert(result.calls.at(-1).hash === ran.hash, "the last call's hash");
    // and run again in the first process, from its start
    const again = await a.ok("exec", { code: EXEC_CODE });
    assert(again.hash === ran.hash && again.tic === ran.tic, "a second run");
    assert(ran.data === undefined, "exec has no observation's data");

    // the fair-play gate: without a local server the tiers are refused, and the
    // program is told, as a tool is
    await a.ok("cmd", { text: "disconnect" });
    const gated = JSON.parse(
      (await a.ok("exec", {
        code: `
        const out = [];
        for (const args of [{ map: 21 }, { truth: true }]) {
          try { await observe(args); out.push("ran"); }
          catch (e) { out.push(e.message); }
        }
        return out;`,
      })).text,
    );
    assert(gated.ended === "returned", JSON.stringify(gated));
    assert(
      gated.value.length === 2 &&
        gated.value.every((m) => /needs a local server/.test(m)),
      JSON.stringify(gated.value),
    );

    // not exec itself, nor an op off the list
    const nested = JSON.parse(
      (await a.ok("exec", {
        code: "return [typeof exec, typeof dev_write, typeof step]",
      })).text,
    );
    assert(nested.value.join() === "undefined,undefined,function");
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
});

Deno.test("session_child: a cancel ends an exec run and its process, and the child answers on", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { seed: 1 });
    const id = 100;
    await s.send({
      id,
      op: "exec",
      args: [{ code: "for (;;) await step({ tics: 72 })", max_tics: 43200 }],
    });
    await new Promise((r) => setTimeout(r, 400));
    const t0 = performance.now();
    await s.send({ op: "cancel", args: [id] });
    const reply = await s.read();
    assert(
      reply.id === id && reply.ok === false && reply.error === "cancelled",
      JSON.stringify(reply),
    );
    assert(performance.now() - t0 < 2000, "took " + (performance.now() - t0));
    await s.ok("observe", {});
  } finally {
    await s.end();
  }
});

Deno.test("session_child: an exec run that reaches max_ms leaves the game where it is, and the next call runs", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { seed: 1 });
    const t0 = performance.now();
    const ran = await s.ok("exec", {
      code: "for (;;) await step({ tics: 600 })",
      max_tics: 43200,
      max_ms: 1000,
    });
    const took = performance.now() - t0;
    const result = JSON.parse(ran.text);
    assert(result.ended === "time", ran.text.slice(0, 300));
    assert(took < 5000, "took " + Math.round(took) + " ms");
    assert(result.calls_total > 0 && result.tics > 0, ran.text.slice(0, 300));
    // the hash is the game's, as far as it got; a step then runs, uncancelled
    const after = await s.ok("step", { tics: 5 });
    assert(after.tic === ran.tic + 5, "tics " + ran.tic + " then " + after.tic);
  } finally {
    await s.end();
  }
});
