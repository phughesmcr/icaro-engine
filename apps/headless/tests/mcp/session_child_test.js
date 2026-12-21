// apps/headless/mcp/session_child.ts as a process, with only the grants the
// play profile gives it (read and env): its protocol, a seeded run that gives
// the same state hash twice, in one process and in two, and the fair-play
// refusal of the map tier and truth without a local server.

import { assert } from "../../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { TextLineStream } from "@std/streams/text-line-stream";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";

const ROOT = new URL("../../../../", import.meta.url);
const CONTENT = { base: null, argv: [], gamedirs: [] };

// A child and its pipes; call sends an op and resolves with its reply
function spawn() {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--no-prompt",
      "--allow-read",
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      "--config=" + fileURLToPath(new URL("deno.json", ROOT)),
      fileURLToPath(new URL("apps/headless/mcp/session_child.ts", ROOT)),
    ],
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
    assert(opened.protocol === 1, "open: " + JSON.stringify(opened));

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

    const closed = await s.call("close");
    assert(closed.ok === true && closed.result === null, "close");
    const status = await s.end();
    assert(status.code === 0, "exit code " + status.code);
  } finally {
    await s.end();
  }
});
