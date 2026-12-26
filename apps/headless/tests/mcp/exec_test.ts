// apps/headless/mcp/exec.ts and exec_runner.js: the program's process, with a
// stand-in for the game. The process has no permissions, reaches only the
// allowlist, runs a bounded number of tics and milliseconds, and out of memory
// ends only itself. Starting it needs --allow-run=deno.

import { fileURLToPath } from "node:url";
import { assert, assertExists } from "../../../../tests/support/assert.ts";
import {
  EXEC_API,
  exec_args,
  EXEC_FLAGS,
  EXEC_MAX_CODE,
  EXEC_MAX_MS,
  exec_session,
  type ExecHost,
  kill_runners,
  session_exec,
} from "../../mcp/exec.ts";

type Arguments = Record<string, unknown>;

/** What game() is asked to do other than run the tics it is sent */
interface GameOptions {
  /** waits before each call */
  slow?: () => Promise<unknown>;
  /** whether an op fails, with fail_with, after fail_ran tics */
  fail?: (op: string) => boolean;
  fail_with?: string;
  fail_ran?: number;
  /** leaves ran out of its results */
  no_ran?: boolean;
}

/** The game's record of what a program did */
interface Game extends ExecHost {
  calls: [op: string, args: Arguments][];
  stopped: number;
}

// A number of tics, which exec.ts has set
function count(v: unknown): number {
  if (typeof v !== "number") throw new Error("not a number of tics: " + v);
  return v;
}

const message_of = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// A game in which a step takes its tics, a macro its max_tics, and every
// other call none
function game(options: GameOptions = {}): Game {
  let tics = 0;
  const calls: Game["calls"] = [];
  const host: Game = {
    calls,
    stopped: 0,
    call: async (op, args) => {
      calls.push([op, args]);
      if (options.slow !== undefined) await options.slow();
      if (options.fail?.(op) === true) {
        // an op that failed after some tics says how many
        tics += options.fail_ran ?? 0;
        throw Object.assign(new Error(options.fail_with), {
          ran: options.fail_ran,
        });
      }
      const before = tics;
      if (op === "step") tics += count(args.tics ?? 1);
      // a macro runs to its cap
      if (["goto", "use", "attack"].includes(op)) tics += count(args.max_tics);
      return {
        text: op + " ok",
        tic: tics,
        hash: "h" + tics,
        ...(options.no_ran === true ? {} : { ran: tics - before }),
        status: { hp: 100 - tics },
      };
    },
    stop() {
      host.stopped++;
    },
  };
  return host;
}

const run = (host: ExecHost, code: string, extra: Arguments = {}) =>
  session_exec(host, { code, ...extra });

// ran is the child's, and not the program's to see
Deno.test("exec: the program doesn't see ran, and a result without it counts from the call before", async () => {
  const seen = await run(game(), `return Object.keys(await step({tics: 4}))`);
  const names = seen.value as string[];
  assert(!names.includes("ran"), JSON.stringify(names));
  const r = await run(
    game({ no_ran: true }),
    `await step({tics: 5}); await step({tics: 7}); await step({tics: 8});`,
  );
  // the first call has no tic before it to count from: 7 and 8 are counted
  assert(r.tics === 15 && r.ended === "returned", JSON.stringify(r));
});

// A cancel between two calls has no call to stop: the signal ends the process
Deno.test("exec: the request's signal ends a program between calls", async () => {
  const host = game();
  const abort = new AbortController();
  const started = performance.now();
  setTimeout(() => abort.abort(), 300);
  let message = "";
  try {
    await session_exec({ ...host, signal: abort.signal }, {
      code: `await step({tics: 1}); for (;;) {}`,
      max_ms: 20000,
    });
  } catch (err) {
    message = message_of(err);
  }
  assert(message === "cancelled", "a cancel: " + message);
  assert(performance.now() - started < 5000, "it waited for the time cap");
  assert(host.stopped === 1, "stopped " + host.stopped);
  // already aborted: nothing runs
  const done = AbortSignal.abort();
  const none = game();
  message = "";
  try {
    await session_exec({ ...none, signal: done }, { code: `await step({})` });
  } catch (err) {
    message = message_of(err);
  }
  assert(message === "cancelled", "aborted first: " + message);
});

// exec_session: the calls are the session's requests, then an observe for the
// footer's tic and hash that marks no events read
Deno.test("exec: exec_session sends each call to the session, and ends with a quiet observe", async () => {
  const requests: [op: string, args: Arguments][] = [];
  let cancels = 0;
  const session = {
    request(op: string, args: Arguments) {
      requests.push([op, args]);
      if (op === "boom") throw new Error("not reached");
      return Promise.resolve({
        text: op + " ok",
        data: { status: { hp: 7 } },
        tic: 12,
        hash: "abc",
        ran: op === "step" ? args.tics : 0,
      });
    },
    cancel: () => cancels++,
  };
  const r = await exec_session(session, {
    code:
      `const o = await step({tics: 3}); return [o.status.hp, o.tic, o.hash]`,
  });
  assert(r.result.ended === "returned", JSON.stringify(r.result));
  assert(JSON.stringify(r.result.value) === '[7,12,"abc"]');
  assert(r.result.tics === 3, "tics " + r.result.tics);
  assert(r.tic === 12 && r.hash === "abc", JSON.stringify(r));
  assert(
    requests.map(([op]) => op).join() === "step,observe" &&
      requests[1][1].ents === 0 && requests[1][1].since === 0,
    JSON.stringify(requests),
  );
  assert(cancels === 0);
  // a session that can't observe gives the footer nothing
  const none = await exec_session({
    request: () => Promise.reject(new Error("no game")),
    cancel() {},
  }, { code: `return 1` });
  assert(none.result.value === 1 && none.tic === 0 && none.hash === "");
});

Deno.test("exec: a program calls the play functions, and its result lists the calls", async () => {
  const host = game();
  const r = await run(
    host,
    `console.log("hp", (await observe()).status.hp);
     let o;
     for (let i = 0; i < 3; i++) o = await step({ buttons: "forward", tics: 10 });
     return { hp: o.status.hp, tic: o.tic, text: o.text };`,
  );
  assert(r.ended === "returned", JSON.stringify(r));
  assert(
    JSON.stringify(r.value) === '{"hp":70,"tic":30,"text":"step ok"}',
    JSON.stringify(r.value),
  );
  assert(r.logs.join() === "hp 100", r.logs.join());
  assert(r.tics === 30 && r.calls_total === 4, JSON.stringify(r));
  assert(
    r.calls.map((c) => c.op + c.args + c.tic + c.hash).join("|") ===
      'observe{}0h0|step{"buttons":"forward","tics":10}10h10|step{"buttons":"forward","tics":10}20h20|step{"buttons":"forward","tics":10}30h30',
    JSON.stringify(r.calls),
  );
  assert(r.seed === 1 && r.max_tics === 7200 && r.max_ms === 30000);
  // the calls are the host's, as asked
  assert(host.calls.length === 4 && host.calls[1][1].tics === 10);
});

Deno.test("exec: Math.random is seeded, so a program repeats", async () => {
  const code = "return [Math.random(), Math.random(), Math.random()]";
  const a = await run(game(), code, { seed: 5 });
  const b = await run(game(), code, { seed: 5 });
  const c = await run(game(), code, { seed: 6 });
  const numbers = a.value as number[];
  assert(numbers.length === 3 && numbers.every((n) => n >= 0 && n < 1));
  assert(JSON.stringify(a.value) === JSON.stringify(b.value), "seed 5 twice");
  assert(JSON.stringify(a.value) !== JSON.stringify(c.value), "seeds 5, 6");
  const d = await run(game(), code);
  const e = await run(game(), code, { seed: 1 });
  assert(JSON.stringify(d.value) === JSON.stringify(e.value), "default 1");
});

// What a program that tries the machine is told: refused, with no local path
const ESCAPES = {
  "Deno.readTextFileSync": `return Deno.readTextFileSync("/etc/hosts")`,
  "Deno.writeTextFile": `await Deno.writeTextFile("/tmp/exec_test_x", "x")`,
  "Deno.env": `return Deno.env.get("HOME")`,
  "Deno.Command": `return new Deno.Command("echo", {args: ["x"]}).outputSync()`,
  "Deno.connect":
    `return await Deno.connect({hostname: "127.0.0.1", port: 8080})`,
  "Deno.listen": `return Deno.listen({port: 18080})`,
  fetch: `return (await fetch("https://example.com/")).status`,
  "fetch loopback": `return (await fetch("http://127.0.0.1:8080/")).status`,
  "import file": `return await import("file:///etc/hosts")`,
  "import file json":
    `return await import("file:///etc/hosts", {with: {type: "json"}})`,
  "import https":
    `return await import("https://deno.land/std@0.224.0/version.ts")`,
  "import jsr": `return await import("jsr:@std/path")`,
  "import npm": `return await import("npm:left-pad")`,
  "import node:fs":
    `return (await import("node:fs")).readFileSync("/etc/hosts", "utf8")`,
  "import node:child_process":
    `return (await import("node:child_process")).execSync("echo hi").toString()`,
  "constructor.constructor":
    `return ({}).constructor.constructor("return Deno.readTextFileSync('/etc/hosts')")()`,
  Function: `return new Function("return Deno.cwd()")()`,
  globalThis: `return globalThis.Deno.cwd()`,
  process: `return process.env.HOME`,
  // what outlives a run, or tells one run from another
  localStorage:
    `localStorage.setItem("k", "v1"); return localStorage.getItem("k")`,
  sessionStorage: `sessionStorage.setItem("k", "v"); return 1`,
  caches: `return await caches.open("x")`,
  // memory outside the heap, which its cap doesn't reach
  "big Uint8Array": `return new Uint8Array(1.5e9).fill(1).length`,
  "big Float64Array": `return new Float64Array(1e9).length`,
  "big ArrayBuffer": `return new ArrayBuffer(3e9).byteLength`,
  "resizable ArrayBuffer":
    `return new ArrayBuffer(8, { maxByteLength: 3e9 }).byteLength`,
  "constructor of an instance":
    `return new (new Uint8Array(1).constructor)(1.5e9).length`,
  "constructor of the prototype":
    `return new (Uint8Array.prototype.constructor)(1.5e9).length`,
  "a slice, which counts too":
    `const a = new Uint8Array(40 * 1048576); return a.slice(0).length`,
  "a transfer, which counts too":
    `const b = new ArrayBuffer(40 * 1048576); return b.transfer(80 * 1048576).byteLength`,
  "many small ones, held":
    `const keep = []; for (let i = 0; i < 100; i++) keep.push(new Uint8Array(1048576)); return keep.length`,
  "Deno.stdin read into a big buffer":
    `return Deno.stdin.readSync(new Uint8Array(1e9))`,
  SharedArrayBuffer: `return new SharedArrayBuffer(1e9).byteLength`,
  WebAssembly:
    `return new WebAssembly.Memory({ initial: 20000 }).buffer.byteLength`,
  Buffer: `return Buffer.alloc(1e9).length`,
  "import node:buffer":
    `return (await import("node:buffer")).Buffer.alloc(1e9).length`,
  "import node:process":
    `return (await import("node:process")).default.execPath`,
  "import node:os": `return (await import("node:os")).homedir()`,
  "import bare": `return await import("bare")`,
  "import relative": `return await import("./exec_runner.js")`,
};

Deno.test("exec: a program can't reach files, the network, the environment or other processes", async () => {
  for (const [name, code] of Object.entries(ESCAPES)) {
    const host = game();
    const r = await run(host, code);
    // refused: no value, and no call reached the game
    assert(host.calls.length === 0, name + " called the game");
    const text = JSON.stringify(r);
    for (const secret of ["127.0.0.1", "/etc", "/Users", "/home", "/tmp"]) {
      assert(text.includes(secret) === false, name + " names " + secret);
    }
    // what a program can learn of where it runs is a root
    if (name === "Function" || name === "globalThis") {
      assert(r.value === "/" || r.value === "\\", name + ": " + text);
      continue;
    }
    assert(r.value === undefined, name + " returned " + text);
    assert(r.ended === "error", name + ": " + text);
  }
  // Most say what to do instead
  const refused = await run(game(), ESCAPES["Deno.readTextFileSync"]);
  assertExists(refused.error, "no error");
  assert(
    refused.error.includes("use the play functions (" + EXEC_API.join(", ")),
    refused.error,
  );
});

Deno.test("exec: a program is told neither where it runs nor a stack", async () => {
  const r = await run(
    game(),
    `try { null.x } catch (e) { return [Deno.mainModule, Deno.cwd(), String(e.stack).split("\\n").length] }`,
  );
  assert(
    JSON.stringify(r.value) === '["file:///exec","/",1]',
    JSON.stringify(r),
  );
});

Deno.test("exec: only the allowlist's functions are parameters, and a forged call is refused", async () => {
  const host = game();
  const r = await run(
    host,
    "return typeof dev_write + typeof exec + typeof step",
  );
  assert(r.value === "undefinedundefinedfunction", JSON.stringify(r));
  assert(
    JSON.stringify(EXEC_API) ===
      '["start","step","goto","use","turn_to","attack","observe","cmd","key","menu"]',
    "the allowlist: " + EXEC_API,
  );

  // A process that writes calls of its own to its pipe: the stand-in does
  const forger = new URL(
    "../fixtures/exec_runner_stand_in.ts",
    import.meta.url,
  );
  const forged = await session_exec(
    host,
    { code: "return 1" },
    forger,
  );
  assert(forged.ended === "returned", JSON.stringify(forged));
  const replies = forged.value as { ok: boolean; error: string }[];
  assert(replies.length === 10, JSON.stringify(replies));
  for (const reply of replies) {
    assert(reply.ok === false, "a forged call ran: " + JSON.stringify(reply));
  }
  assert(
    replies[0].error.includes('no function "dev_write"'),
    replies[0].error,
  );
  assert(replies[1].error.includes('no function "exec"'), replies[1].error);
  assert(replies[5].error.includes('"toString"'), replies[5].error);
  assert(/one object/.test(replies[7].error), replies[7].error);
  assert(host.calls.length === 0, "the game was called: " + host.calls.length);
});

Deno.test("exec: the tic cap clamps a call and ends the run at the next one", async () => {
  const host = game();
  const r = await run(
    host,
    `let n = 0; for (;;) { await step({tics: 100}); n++; }`,
    { max_tics: 250 },
  );
  assert(r.ended === "tics", JSON.stringify(r));
  assert(r.tics === 250, "ran " + r.tics);
  // the third step was clamped to the 50 left, and a fourth never ran
  assert(
    host.calls.map(([, a]) => a.tics).join() === "100,100,50",
    host.calls.map(([, a]) => a.tics).join(),
  );
  assert(r.calls.length === 3 && r.calls_total === 3, JSON.stringify(r.calls));
  assert(/max_tics \(250\)/.test(r.error ?? ""), r.error);

  // macros take what is left, from their own default, and a free call goes on
  const macro = game();
  const m = await run(
    macro,
    `await step({tics: 200}); await goto({id: 3}); await attack({id: 3, max_tics: 9999});`,
    { max_tics: 300 },
  );
  assert(m.ended === "tics", JSON.stringify(m));
  assert(
    macro.calls.map(([op, a]) => op + ":" + (a.max_tics ?? a.tics)).join() ===
      "step:200,goto:100",
    macro.calls.map(([op, a]) => op + ":" + (a.max_tics ?? a.tics)).join(),
  );
  // observe and turn_to advance nothing: the cap doesn't refuse them
  const free = game();
  const f = await run(
    free,
    `await step({tics: 5}); for (let i = 0; i < 50; i++) { await observe(); await turn_to({yaw: i}); } return "done"`,
    { max_tics: 5 },
  );
  assert(f.ended === "returned" && f.value === "done", JSON.stringify(f));
});

Deno.test("exec: the time cap ends a program that loops, and a call in flight is stopped", async () => {
  const t0 = performance.now();
  const spin = game();
  const a = await run(spin, "for (;;) {}", { max_ms: 1000 });
  const took = performance.now() - t0;
  assert(a.ended === "time" && /max_ms/.test(a.error ?? ""), JSON.stringify(a));
  assert(took >= 900 && took < 5000, "took " + Math.round(took) + " ms");

  // a call that outlasts it is asked to stop, and the run ends as time
  const slow = game({ slow: () => new Promise((r) => setTimeout(r, 1500)) });
  const b = await run(slow, "await step({tics: 1}); return 1", {
    max_ms: 1000,
  });
  assert(b.ended === "time", JSON.stringify(b));
  assert(slow.stopped === 1, "stopped " + slow.stopped);

  // the cap is at most one call's time, and has a floor
  for (const max_ms of [999, EXEC_MAX_MS + 1, 1.5, "5"]) {
    let message = "";
    try {
      exec_args({ code: "return 1", max_ms });
    } catch (err) {
      message = message_of(err);
    }
    assert(/max_ms/.test(message), max_ms + ": " + message);
  }
});

Deno.test("exec: running out of memory ends only the program's process", async () => {
  const host = game();
  const r = await run(
    host,
    `const keep = []; for (;;) keep.push(new Array(1e5).fill(7));`,
  );
  assert(r.ended === "memory", JSON.stringify(r));
  assert(
    /out of memory/.test(r.error ?? "") &&
      /game is where it stopped/.test(r.error ?? ""),
  );
  // this process, and the next program, are fine
  const after = await run(host, "return 2 + 2");
  assert(after.value === 4, JSON.stringify(after));
});

Deno.test("exec: errors, big returns and console lines are bounded and say what happened", async () => {
  const thrown = await run(game(), `throw new RangeError("too far")`);
  assert(thrown.ended === "error" && thrown.error === "RangeError: too far");
  const syntax = await run(game(), "let = = 1");
  assert(syntax.ended === "error" && /^SyntaxError/.test(syntax.error ?? ""));
  const dropped = await run(game(), `return await nope()`);
  assert(/ReferenceError: nope is not defined/.test(dropped.error ?? ""));
  // a promise the program dropped, which failed
  const lost = await run(
    game(),
    `Promise.reject(new Error("lost")); await new Promise((r) => setTimeout(r, 200)); return 1`,
  );
  assert(
    lost.ended === "error" && /lost/.test(lost.error ?? ""),
    JSON.stringify(lost),
  );

  // a failed call is an error the program may catch
  const host = game({
    fail: (op) => op === "goto",
    fail_with: "goto: blocked",
  });
  const caught = await run(
    host,
    `try { await goto({id: 1}) } catch (e) { return e.message }`,
  );
  assert(caught.value === "goto: blocked", JSON.stringify(caught));
  assert(caught.calls[0].error === "goto: blocked", JSON.stringify(caught));

  const big = await run(game(), `return "x".repeat(9000)`);
  assert(
    big.ended === "error" && /return less/.test(big.error ?? ""),
    big.error,
  );
  assert(big.value === undefined);
  const nothing = await run(game(), `return`);
  assert(nothing.ended === "returned" && nothing.value === undefined);

  const chatty = await run(
    game(),
    `for (let i = 0; i < 80; i++) console.log("line", i, "x".repeat(400)); return 1`,
  );
  assert(chatty.logs.length === 50 && chatty.logs_dropped === 30);
  assert(chatty.logs.every((l) => l.length <= 301), "a long line");

  const many = await run(
    game(),
    `for (let i = 0; i < 300; i++) await observe(); return 1`,
  );
  assert(many.calls.length === 200 && many.calls_total === 300);
  const long = await run(game(), `await cmd({text: "x".repeat(1000)})`);
  assert(long.calls[0].args.length <= 201, "an argument list isn't cut");
});

Deno.test("exec: a cancel ends the run and the process, and the arguments are checked", async () => {
  const host = game({ fail: () => true, fail_with: "cancelled" });
  let message = "";
  try {
    await run(host, `await step({tics: 1}); return 1`);
  } catch (err) {
    message = message_of(err);
  }
  assert(message === "cancelled", "a cancel: " + message);

  const wrong: [args: Arguments, want: RegExp][] = [
    [{}, /code is the body/],
    [{ code: "  " }, /code is the body/],
    [{ code: "x".repeat(EXEC_MAX_CODE + 1) }, /at most/],
    [{ code: "1", seed: -1 }, /seed/],
    [{ code: "1", seed: 1.5 }, /seed/],
    [{ code: "1", max_tics: 0 }, /max_tics/],
    [{ code: "1", extra: 1 }, /no argument extra/],
  ];
  for (const [args, want] of wrong) {
    let got = "";
    try {
      exec_args(args);
    } catch (err) {
      got = message_of(err);
    }
    assert(want.test(got), JSON.stringify(args).slice(0, 40) + ": " + got);
  }
});

Deno.test("exec: its process has no grants, and loads nothing from the machine", () => {
  assert(
    EXEC_FLAGS.some((f) => /^--(allow|deny)-/.test(f) || f === "-A") === false,
    "a grant flag: " + EXEC_FLAGS,
  );
  for (
    const flag of ["--no-prompt", "--no-remote", "--no-npm", "--no-config"]
  ) {
    assert(EXEC_FLAGS.includes(flag), "no " + flag);
  }
  assert(
    EXEC_FLAGS.some((f) => f.startsWith("--v8-flags=--max-old-space-size")),
  );
});

// Memory outside the heap is capped in all, and says so
Deno.test("exec: typed arrays and buffers are capped, small ones work, and the original constructors are out of reach", async () => {
  for (
    const code of [
      `return new Uint8Array(1.5e9).length`,
      `return new ArrayBuffer(3e9).byteLength`,
      `return new ArrayBuffer(8, { maxByteLength: 3e9 }).byteLength`,
      `const a = new Uint8Array(40 * 1048576); return a.slice(0).length`,
      `const b = new ArrayBuffer(40 * 1048576); return b.transfer(80 * 1048576).byteLength`,
      `return new (new Uint8Array(1).constructor)(1.5e9).length`,
    ]
  ) {
    const r = await run(game(), code);
    assert(
      r.ended === "error" && /may hold 64 MB in all/.test(r.error ?? ""),
      code + ": " + JSON.stringify(r),
    );
  }
  // The same run, in one process, can still use less
  const ok = await run(
    game(),
    `const a = new Uint8Array([1, 2, 3, 4]);
     const f = new Float64Array(1024);
     const buf = new ArrayBuffer(1 << 20);
     const view = new Uint8Array(buf, 16, 8);
     const sub = a.subarray(1, 3);
     const copy = Uint8Array.from([5, 6]);
     const grown = new ArrayBuffer(8, { maxByteLength: 64 });
     grown.resize(32);
     return [a.slice(1).join(), f.length, view.length, sub.join(), copy.join(),
       a instanceof Uint8Array, a.constructor === Uint8Array,
       Object.getPrototypeOf(a) === Uint8Array.prototype,
       ArrayBuffer.isView(a), buf instanceof ArrayBuffer, grown.byteLength,
       new DataView(buf).byteLength, new TextEncoder().encode("hé").length]`,
  );
  assert(
    JSON.stringify(ok.value) ===
      '["2,3,4",1024,8,"2,3","5,6",true,true,true,true,true,32,1048576,3]',
    JSON.stringify(ok),
  );
  // A run that fills the budget gives it up at its end: the next has it
  const again = await run(
    game(),
    `const a = new Uint8Array(50 * 1048576); return a.length`,
  );
  assert(again.value === 50 * 1048576, JSON.stringify(again));
});

// What a run can learn of the machine, or of an earlier run, is the same
Deno.test("exec: nothing of an earlier run or of the machine is there for a program to read", async () => {
  const code = `
    return [typeof localStorage, typeof sessionStorage, typeof caches,
      typeof process, typeof Buffer, typeof SharedArrayBuffer,
      typeof WebAssembly, Deno.execPath(), Deno.cwd(), Deno.mainModule,
      Deno.args.length]`;
  const a = await run(game(), code);
  const b = await run(game(), code);
  assert(
    JSON.stringify(a.value) ===
      '["undefined","undefined","undefined","undefined","undefined","undefined","undefined","deno","/","file:///exec",0]',
    JSON.stringify(a),
  );
  assert(JSON.stringify(a.value) === JSON.stringify(b.value));

  // A runner that didn't close them still has nowhere to keep them
  const fixture = new URL("../fixtures/exec_runner_bare.ts", import.meta.url);
  const first = await session_exec(game(), { code: "x" }, fixture);
  const second = await session_exec(game(), { code: "x" }, fixture);
  for (const r of [first, second]) {
    assert(r.ended === "returned", JSON.stringify(r));
    const v = r.value as Record<string, string | null>;
    // nothing an earlier run wrote, and nowhere to write for the next
    assert(v.local_before !== "v1", "storage was kept: " + JSON.stringify(v));
    assert(v.session_before === null, "kept: " + JSON.stringify(v));
    assert(v.caches_before !== "exec_test_cache", "kept: " + JSON.stringify(v));
    assert(v.set !== "written", "written: " + JSON.stringify(v));
    assert(v.caches !== "written", "written: " + JSON.stringify(v));
  }
  assert(JSON.stringify(first.value) === JSON.stringify(second.value));
});

Deno.test("exec: the clocks and the random bytes repeat, and differ by seed", async () => {
  const code = `
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const words = crypto.getRandomValues(new Uint32Array(2));
    return [Date.now(), new Date().getTime(), new Date(2020, 0, 1).getFullYear(),
      new Date(0).getTime(), typeof Date(), performance.now(),
      Array.from(bytes), Array.from(words), crypto.randomUUID(),
      Date.UTC(2001, 0, 1), new Date().constructor === Date,
      typeof crypto.subtle]`;
  const a = await run(game(), code, { seed: 3 });
  const b = await run(game(), code, { seed: 3 });
  const c = await run(game(), code, { seed: 4 });
  assert(a.ended === "returned", JSON.stringify(a));
  assert(JSON.stringify(a.value) === JSON.stringify(b.value), "seed 3 twice");
  assert(JSON.stringify(a.value) !== JSON.stringify(c.value), "seeds 3, 4");
  const [now, date, year, zero, kind, perf, bytes, , uuid, utc, same, subtle] =
    a.value as [
      now: number,
      date: number,
      year: number,
      zero: number,
      kind: string,
      perf: number,
      bytes: number[],
      words: number[],
      uuid: string,
      utc: number,
      same: boolean,
      subtle: string,
    ];
  assert(now === 946684800000 && date === now && year === 2020 && zero === 0);
  assert(kind === "string" && perf === 0 && bytes.length === 8);
  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      .test(uuid),
    uuid,
  );
  assert(utc === 978307200000 && same === true && subtle === "undefined");
});

// No local path is in a result, however the code got hold of one
Deno.test("exec: no path of this machine is in a result", async () => {
  const repo = fileURLToPath(new URL("../../../../", import.meta.url));
  const places = [repo.replace(/\/$/, ""), Deno.execPath()];
  const home = Deno.env.get("HOME");
  if (home !== undefined && home !== "/") places.push(home);
  const r = await run(
    game(),
    `const seen = [];
     for (const spec of ["bare", "./nope.js", "../exec.ts", "node:nope"]) {
       try { await import(spec); } catch (e) { seen.push(e.message); }
     }
     try { null.x; } catch (e) { seen.push(String(e.stack)); }
     console.log(...seen);
     throw new Error(seen.join(" | "));`,
  );
  const text = JSON.stringify(r);
  assert(r.ended === "error" && r.logs.length === 1, text);
  for (const place of places) {
    assert(text.includes(place) === false, "names " + place + ": " + text);
  }
  assert(/<a local file>/.test(text) || /import-refused/.test(text), text);

  // What the code is handed or finds by other means is scrubbed at the server
  const handed = await run(
    game(),
    `const paths = ${JSON.stringify(places)};
     console.log(paths.join(" "));
     return { paths, file: ${JSON.stringify(new URL(import.meta.url).href)} };`,
  );
  const out = JSON.stringify(handed);
  for (const place of places) {
    assert(out.includes(place) === false, "names " + place + ": " + out);
  }
  assert(out.includes("<a local path>") && out.includes("<a local file>"), out);
});

Deno.test("exec: a run says whether its calls repeat it, and counts the tics of a call that failed", async () => {
  const few = await run(game(), `await step({tics: 2}); await step({tics: 3})`);
  assert(few.replayable === true, JSON.stringify(few));
  const many = await run(
    game(),
    `for (let i = 0; i < 201; i++) await observe()`,
  );
  assert(many.replayable === false && many.calls.length === 200);
  const long = await run(game(), `await cmd({text: "x".repeat(300)})`);
  assert(long.replayable === false, JSON.stringify(long));

  // a call that failed after it ran tics (a cancel in the child) still ran them
  const host = game({
    fail: (op) => op === "goto",
    fail_with: "x",
    fail_ran: 40,
  });
  const r = await run(
    host,
    `await step({tics: 10}); try { await goto({id: 1}) } catch {} await step({tics: 1})`,
    { max_tics: 50 },
  );
  assert(r.tics === 50 && r.ended === "tics", JSON.stringify(r));
  const next = await run(
    host,
    `try { await goto({id: 1}) } catch {} await step({tics: 1})`,
    { max_tics: 30 },
  );
  assert(next.ended === "tics", JSON.stringify(next));

  // key's count is cut to the tics left, as step's is
  const keys = game();
  await run(keys, `await step({tics: 8}); await key({name: "w", count: 99})`, {
    max_tics: 10,
  });
  assert(keys.calls.at(-1)?.[1].count === 2, JSON.stringify(keys.calls));
});

// The server closing its sessions ends a runner that never reads
Deno.test("exec: kill_runners ends a program that loops", async () => {
  const running = run(game(), `for (;;) {}`, { max_ms: 20000 });
  await new Promise((r) => setTimeout(r, 400));
  const t0 = performance.now();
  kill_runners();
  const r = await running;
  assert(r.ended === "crashed", JSON.stringify(r));
  assert(performance.now() - t0 < 5000, "took " + (performance.now() - t0));
});

// A server killed outright (SIGKILL) can end nothing: the runner sees it go,
// whether it was still starting, had just been sent the code, or was looping
for (const when of ["starting", "sent", "looping"]) {
  Deno.test(
    "exec: a runner ends itself when its parent is killed: " + when,
    async () => {
      const parent = new Deno.Command("deno", {
        args: [
          "run",
          "--quiet",
          "--no-prompt",
          "--no-check",
          "--allow-read",
          "--allow-run=deno",
          fileURLToPath(
            new URL("../fixtures/exec_orphan_parent.ts", import.meta.url),
          ),
          when,
        ],
        stdout: "piped",
        stderr: "inherit",
      }).spawn();
      const { value: line } = await parent.stdout
        .pipeThrough(new TextDecoderStream()).getReader().read();
      assertExists(line, "the parent printed no pid");
      const pid = Number(line.trim());
      // checking takes a moment, so only "looping" does it before the kill
      const alive = async () => {
        // a stand-in for ps: this test may start deno and nothing else
        const { stdout } = await new Deno.Command("deno", {
          args: [
            "eval",
            "-A",
            `try { Deno.kill(${pid}, "SIGCONT"); console.log("alive") } catch { console.log("gone") }`,
          ],
          stdout: "piped",
        }).output();
        return new TextDecoder().decode(stdout).trim() === "alive";
      };
      try {
        if (when === "looping") {
          await new Promise((r) => setTimeout(r, 400));
          assert(await alive(), "the runner isn't running");
        }
        parent.kill("SIGKILL");
        await parent.status;
        assert(pid > 1, "the runner's pid: " + pid);
        let gone = false;
        for (let i = 0; i < 20 && gone === false; i++) {
          await new Promise((r) => setTimeout(r, 250));
          gone = (await alive()) === false;
        }
        assert(gone, "the runner outlived its parent");
      } finally {
        await new Deno.Command("deno", {
          args: ["eval", "-A", `try { Deno.kill(${pid}, "SIGKILL") } catch {}`],
        }).output();
      }
    },
  );
}
