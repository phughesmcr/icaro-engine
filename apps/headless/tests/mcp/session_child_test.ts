// apps/headless/mcp/session_child.ts as a process, with the flags sessions.ts
// gives each profile's child (read and env; benchmark's adds --benchmark): its
// protocol, a seeded run that gives the same state hash twice, in one process
// and in two, the fair-play refusal of the map tier and truth without a local
// server, truth off unless asked for, the benchmark child's refusals and
// observation, its fair impulses, its refused loads and their record, and play's
// cheat impulses. One test runs a benchmark engine in this process, to reach the
// impulse and load commands by an alias.

import { assert, assertExists } from "../../../../tests/support/assert.ts";
import { TextLineStream } from "@std/streams/text-line-stream";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import { play_backend } from "../../mcp/sessions.ts";
import {
  session_child_open,
  session_child_run,
  type SessionProfile,
  type SessionProgress,
  type SessionResult,
} from "../../mcp/session_child.ts";

const ROOT = new URL("../../../../", import.meta.url);
const CONTENT = { base: null, argv: [], gamedirs: [] };

type Args = Record<string, unknown>;

/** An op and its arguments */
type OpCall = [op: string, args: Args];

/**
 * A child's reply line, unchecked: result is there when ok is true, error when
 * it is false. R is the parts of the result that are read.
 */
interface Reply<R = SessionResult> {
  id: number;
  ok: boolean;
  result: R;
  error: string;
  ran?: number;
}

/** What a play child's open answers */
interface Opened {
  protocol: number;
  profile: SessionProfile;
}

/** A SessionRecord of either kind, by the fields the tests read */
interface RecordEntry {
  impulse?: number[];
  load?: string;
  refused: boolean;
}

type Child = ReturnType<typeof spawn>;

// A child of the profile, with sessions.ts's flags, and its pipes; call sends
// an op and resolves with its reply
function spawn(profile: SessionProfile = "play") {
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
    // the progress lines a long op sent, unasked, since the last call
    progress: new Array<SessionProgress>(),
    // One line to the child, and the next line from it
    async send(message: unknown) {
      await writer.write(encoder.encode(JSON.stringify(message) + "\n"));
    },
    async read(): Promise<Reply> {
      const { value, done } = await lines.next();
      assert(done !== true, "the child ended");
      return JSON.parse(value);
    },
    async call<R = SessionResult>(
      op: string,
      ...args: unknown[]
    ): Promise<Reply<R>> {
      const id = next++;
      this.progress = [];
      await writer.write(
        encoder.encode(JSON.stringify({ id, op, args }) + "\n"),
      );
      for (;;) {
        const { value, done } = await lines.next();
        assert(done !== true, op + ": the child ended");
        const reply: Reply<R> & { progress?: SessionProgress } = JSON.parse(
          value,
        );
        if (reply.progress !== undefined) {
          this.progress.push(reply.progress);
          continue;
        }
        assert(reply.id === id, op + ": reply " + value);
        return reply;
      }
    },
    // The text of an op that must succeed, with its tic and hash
    async ok<R = SessionResult>(op: string, args: Args = {}): Promise<R> {
      const r = await this.call<R>(op, args);
      assert(r.ok === true, op + " " + JSON.stringify(args) + ": " + r.error);
      return r.result;
    },
    async end() {
      await writer.close().catch(() => {});
      return await child.status;
    },
  };
}

const LOG: OpCall[] = [
  ["step", { buttons: "forward", tics: 72 }],
  ["step", { yaw: 90, buttons: "forward,attack", tics: 90 }],
  ["cmd", { text: "give h 10" }],
  ["step", { buttons: "jump", tics: 36 }],
  ["step", { tics: 144 }],
];

async function play(s: Child, seed: number) {
  const start = await s.ok("start", { map: GD_MAPS.level, skill: 1, seed });
  let end = start;
  for (const [op, args] of LOG) end = await s.ok(op, args);
  return { start, end };
}

const same = (a: SessionResult, b: SessionResult) =>
  a.tic === b.tic && a.hash === b.hash;

Deno.test("session_child: a seeded run gives the same hash twice, in one process and in two", async () => {
  const one = spawn();
  const two = spawn();
  try {
    const [opened] = await Promise.all(
      [one, two].map((s) => s.ok<Opened>("open", CONTENT)),
    );
    assert(opened.protocol === 2, "open: " + JSON.stringify(opened));

    // The process's first game against a second process's, then a restart
    const [a, b] = await Promise.all([play(one, 1234), play(two, 1234)]);
    const c = await play(one, 1234);
    for (
      const [name, r] of [
        ["a second process", b],
        ["a restart", c],
      ] satisfies [string, typeof a][]
    ) {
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

Deno.test("session_child: a long op past its budget stops at a tic and answers where it is; one under it is untouched; it reports progress meanwhile", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { map: GD_MAPS.level, skill: 1, seed: 3 });
    const before = await s.ok("observe", { ents: 0 });

    // the budget's own arguments are checked
    for (const bad of [{ budget_ms: 0 }, { budget_ms: "9" }, { x: 1 }]) {
      const r = await s.call("step", { tics: 1 }, bad);
      assert(
        r.ok === false && /second argument is \{budget_ms\}/.test(r.error),
        JSON.stringify(bad) + ": " + JSON.stringify(r),
      );
    }

    // under its budget: no pause, but it is a call that reports progress
    const quick = await s.ok("step", { tics: 10, ents: 0 });
    assert(quick.paused === undefined && quick.tic === before.tic + 10);

    // over it: the observation as the game stands, and the call that goes on
    const args = { tics: 4320, buttons: "forward", yaw: 5, ents: 0 };
    const r = await s.call("step", args, { budget_ms: 2500 });
    assert(r.ok === true, JSON.stringify(r));
    const progress = s.progress;
    const { paused, tic, text } = r.result;
    assert(paused !== undefined, "no pause in " + text);
    assertExists(paused);
    assert(tic === before.tic + 10 + paused.done, "the game stopped at " + tic);
    assert(paused.done > 0 && paused.done < 4320, "done " + paused.done);
    assert(paused.resume.length === 36, "a handle: " + paused.resume);
    assert(/^lq_e1m1 t=/.test(text), "the observation: " + text);
    assert(/^[0-9a-f]{8}$/.test(r.result.hash), "a hash");

    // another call drops the parked step, which lets go its buttons, and the
    // session runs on from there
    const after = await s.ok("step", { tics: 1, ents: 0 });
    assert(after.dropped === "step", "dropped " + after.dropped);
    assert(after.tic === tic + 1, "runs on: " + after.tic);

    // progress: about one line a second, each the status of an observation
    assert(progress.length >= 1, "no progress lines");
    const status = (await s.ok("observe", { ents: 0 })).data?.status;
    assertExists(status);
    for (const p of progress) {
      assert(p.tic > before.tic && p.tic <= tic, "progress tic " + p.tic);
      assertExists(p.status);
      assert(
        Object.keys(p.status).sort().join() ===
          Object.keys(status).sort().join(),
        "progress status: " + Object.keys(p.status),
      );
    }
  } finally {
    await s.end();
  }
});

Deno.test("session_child: sampling the progress of a long op changes nothing the game or the events show", async () => {
  // One long step, which samples about once a second, against the same tics in
  // calls of 60 that sample never (a call under a second sends no progress)
  const run = async (chunk: number) => {
    const s = spawn();
    try {
      await s.ok("open", CONTENT);
      await s.ok("start", { map: GD_MAPS.level, skill: 1, seed: 11 });
      let sampled = 0;
      const total = 4320;
      for (let done = 0; done < total; done += chunk) {
        await s.ok("step", {
          tics: chunk,
          buttons: "forward",
          yaw: done === 0 ? 7 : 0,
          hold: true,
          ents: 0,
        });
        sampled += s.progress.length;
      }
      const end = await s.ok("observe", { ents: 0, since: 0 });
      return { sampled, text: end.text, hash: end.hash, tic: end.tic };
    } finally {
      await s.end();
    }
  };
  const long = await run(4320);
  const short = await run(60);
  assert(long.sampled >= 1, "the long step sent no progress");
  assert(short.sampled < long.sampled, "the short ones sent " + short.sampled);
  assert(
    long.tic === short.tic && long.hash === short.hash,
    "the game differs",
  );
  assert(
    long.text === short.text,
    "the events differ:\n" + long.text + "\n" + short.text,
  );
});

// Each long op, as one call and as the same call parked and resumed: the same
// game, the same way to end and the same events. A pause parks the op between
// two tics with all of its own state (steering, replans, what it has seen).
const LONG_CASES: [op: string, before: OpCall[], args: Args, god?: boolean][] =
  [
    ["step", [], {
      tics: 400,
      buttons: "forward,attack",
      yaw: 30,
      impulse: 2,
      ents: 3,
    }],
    ["goto", [], { pos: [688, 480, 80], max_tics: 400, stop_on_enemy: false }],
    ["use", [], { id: 146, max_tics: 900 }],
    ["attack", [["goto", { id: 157, max_tics: 720, stop_on_enemy: false }]], {
      id: 157,
      max_tics: 400,
    }],
    // without god: the macros' own stops (a monster sighted, damage taken) are
    // crossed by pauses
    ["goto", [], { id: 158, max_tics: 1500 }, false],
    ["goto", [["goto", { id: 158, max_tics: 1500 }]], {
      id: 158,
      max_tics: 900,
    }, false],
    ["use", [], { id: 146, max_tics: 900 }, false],
  ];

// The case played with a first budget and then the rest's: how many times the
// op paused, and what it ended as
async function long_case(
  op: string,
  before: OpCall[],
  args: Args,
  first: number,
  rest: number,
  god = true,
) {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { map: GD_MAPS.level, skill: 1, seed: 3 });
    if (god) await s.ok("cmd", { text: "god" });
    for (const [name, a] of before) await s.ok(name, a);
    const tic0 = (await s.ok("observe", { ents: 0 })).tic;
    let call = args;
    let pauses = 0;
    let r: SessionResult;
    for (;;) {
      const reply = await s.call(op, call, {
        budget_ms: pauses === 0 ? first : rest,
      });
      assert(reply.ok === true, op + ": " + JSON.stringify(reply));
      r = reply.result;
      if (r.paused === undefined) break;
      pauses++;
      assert(pauses < 500, op + " never ends");
      assert(r.paused.resume.length === 36, r.paused.resume);
      call = { resume: r.paused.resume };
    }
    // every event of the game, which the pauses' observations read in parts
    const log = await s.ok("observe", { ents: 0, since: 0 });
    return {
      pauses,
      ran: r.tic - tic0,
      tic: r.tic,
      hash: r.hash,
      reason: r.text.split("\n")[0],
      log: log.text.split("\n").slice(1).join("\n"),
    };
  } finally {
    await s.end();
  }
}

for (const [op, before, args, god = true] of LONG_CASES) {
  Deno.test(
    "session_child: a " + op + (god ? "" : " without god " + args.id) +
      " parked and resumed is the same run as one call",
    async () => {
      const whole = await long_case(op, before, args, 600000, 600000, god);
      assert(whole.pauses === 0, "the unbroken call paused");
      assert(whole.ran >= 60, op + " ran only " + whole.ran + " tics");
      // parked once, at its first tic or so, then run to the end
      const once = await long_case(op, before, args, 1, 600000, god);
      // parked every few tics
      const many = await long_case(op, before, args, 15, 15, god);
      assert(once.pauses === 1, "paused " + once.pauses + " times");
      assert(many.pauses >= 2, "paused " + many.pauses + " times");
      for (const cut of [once, many]) {
        assert(
          cut.tic === whole.tic,
          op + ": tic " + cut.tic + " != " + whole.tic,
        );
        assert(
          cut.hash === whole.hash,
          op + ": hash " + cut.hash + " != " + whole.hash,
        );
        assert(
          cut.reason === whole.reason,
          op + ": " + cut.reason + " != " + whole.reason,
        );
        assert(
          cut.log === whole.log,
          op + ": the events differ:\n" + cut.log + "\n---\n" + whole.log,
        );
      }
    },
  );
}

Deno.test("session_child: any other call drops a parked op and says so; a resume needs its own handle", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { map: GD_MAPS.level, skill: 1, seed: 3 });
    await s.ok("cmd", { text: "god" });
    const args = { pos: [688, 480, 80], max_tics: 400, stop_on_enemy: false };
    const pause = async (op = "goto", a: Args = args) => {
      const r = await s.call(op, a, { budget_ms: 1 });
      assert(r.ok === true && r.result.paused !== undefined, JSON.stringify(r));
      const { paused, tic } = r.result;
      assertExists(paused);
      return { paused, tic };
    };
    const first = await pause();
    // the game stands where the parked op is, whatever is asked in between
    const tic = first.tic;

    // another op first drops it, and the answer says so
    const seen = await s.call("observe", { ents: 0 });
    assert(
      seen.ok === true && seen.result.dropped === "goto",
      JSON.stringify(seen),
    );
    assert(seen.result.tic === tic, "a drop runs no tic");
    // its handle is now stale, and says what to do
    const stale = await s.call("goto", { resume: first.paused.resume });
    assert(
      stale.ok === false && /nothing is paused/.test(stale.error) &&
        /Send the call again/.test(stale.error),
      JSON.stringify(stale),
    );

    // a resume of another op, another handle, or with more is refused, and drops it
    for (
      const [op, a] of [
        ["step", (h) => ({ resume: h })],
        ["goto", () => ({ resume: "00000000" })],
        ["goto", (h) => ({ resume: h, max_tics: 5 })],
      ] satisfies [string, (h: string) => Args][]
    ) {
      const parked = await pause();
      const r = await s.call(op, a(parked.paused.resume));
      assert(
        r.ok === false && /nothing is paused/.test(r.error),
        op + ": " + JSON.stringify(r),
      );
    }

    // start, a call that does not run tics, drops one too; the game goes on
    const parked = await pause();
    const again = await s.ok("start", {
      map: GD_MAPS.level,
      skill: 1,
      seed: 3,
    });
    assert(
      again.dropped === "goto" && parked.paused.done >= 0,
      JSON.stringify(again),
    );
    const done = await s.ok("goto", args);
    assert(done.paused === undefined && done.dropped === undefined, done.text);
  } finally {
    await s.end();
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
      ] satisfies OpCall[]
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
const entities = (text: string) =>
  text.split("\n").filter((l) => l.startsWith("#"));

Deno.test("session_child: truth is off unless asked for, on every op that observes", async () => {
  const s = spawn();
  try {
    const opened = await s.ok<Opened>("open", CONTENT);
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
      ] satisfies OpCall[]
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
async function refused(
  s: Child,
  op: string,
  args: Args,
  pattern = /not in the benchmark profile/,
) {
  const r = await s.call(op, args);
  assert(
    r.ok === false && pattern.test(r.error),
    op + " " + JSON.stringify(args) + " was not refused: " + JSON.stringify(r),
  );
}

Deno.test("session_child: benchmark refuses the macros, cmd, truth, the map tier and the console over its pipes", async () => {
  const s = spawn("benchmark");
  try {
    const opened = await s.ok<Opened>("open", CONTENT);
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
        ["observe", { truth: true }],
        ["observe", { map: 5 }],
        ["step", { map: 21 }],
        ["step", { truth: true }],
        ["start", { truth: true }],
        ["key", { name: "~" }],
      ] satisfies OpCall[]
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
    const run = async (s: Child, args: Args = {}) => {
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
    const bound: { record?: RecordEntry[] } = await s.ok("step", { tics: 2 });
    assertExists(bound.record);
    assert(
      bound.record.length === 1 && bound.record[0].impulse?.[0] === 3 &&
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
    const loads: RecordEntry[] | undefined = left.record;
    assertExists(loads);
    assert(
      JSON.stringify(loads.map((r) => [r.load, r.refused])) ===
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
  const run = (op: string, args: Args) => session_child_run(e, op, args);
  const exec = (text: string) =>
    e.cmd.cmdExecuteString(text, e.cmdState.srcCommand);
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
  assertExists(cheat.record);
  assertExists(reload.record);
  const record: RecordEntry[] = [...cheat.record, ...reload.record];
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

// exec runs in the agent-mcp server, which sends its calls as the tools'
// requests: the child has no op for it, in any profile, and says how many tics
// each op ran, which the server's tic cap counts
Deno.test("session_child: exec is no op here, and a result says the tics it ran", async () => {
  for (
    const profile of ["play", "benchmark"] satisfies SessionProfile[]
  ) {
    const s = spawn(profile);
    try {
      await s.ok("open", CONTENT);
      const r = await s.call("exec", { code: "return 1" });
      assert(
        r.ok === false && /unknown op "exec"/.test(r.error),
        profile + ": " + JSON.stringify(r),
      );
    } finally {
      await s.end();
    }
  }
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { map: GD_MAPS.level, skill: 1, seed: 3 });
    const stepped = await s.ok("step", { tics: 10 });
    assert(stepped.ran === 10, "step 10 ran " + stepped.ran);
    const seen = await s.ok("observe", { ents: 0 });
    assert(seen.ran === 0, "observe ran " + seen.ran);
  } finally {
    await s.end();
  }
});

// A cancelled step failed after it ran some tics, and its error says so, for
// exec's cap
Deno.test("session_child: a cancelled op's error says the tics it ran", async () => {
  const s = spawn();
  try {
    await s.ok("open", CONTENT);
    await s.ok("start", { seed: 1 });
    const id = 100;
    await s.send({ id, op: "step", args: [{ tics: 72 * 60 }] });
    await new Promise((r) => setTimeout(r, 300));
    await s.send({ op: "cancel", args: [id] });
    const reply = await s.read();
    assert(
      reply.id === id && reply.ok === false && reply.error === "cancelled",
      JSON.stringify(reply),
    );
    assertExists(reply.ran);
    assert(
      Number.isInteger(reply.ran) && reply.ran > 0 && reply.ran < 72 * 60,
      "ran " + reply.ran,
    );
    // an error before any op runs says none, and the child answers on
    const bad = await s.call("nope", {});
    assert(bad.ok === false && (bad.ran ?? 0) === 0, JSON.stringify(bad));
  } finally {
    await s.end();
  }
});
