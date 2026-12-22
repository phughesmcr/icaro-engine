// apps/headless/mcp/exec.ts and exec_runner.js: the program's process, with a
// stand-in for the game. The process has no permissions, reaches only the
// allowlist, runs a bounded number of tics and milliseconds, and out of memory
// ends only itself. Starting it needs --allow-run=deno.

import { assert } from "../../../../tests/support/assert.ts";
import {
  EXEC_API,
  exec_args,
  EXEC_FLAGS,
  EXEC_MAX_CODE,
  EXEC_MAX_MS,
  exec_session,
  session_exec,
} from "../../mcp/exec.ts";

// A game in which a step takes its tics, a macro its max_tics, and every
// other call none
function game(options = {}) {
  let tics = 0;
  const calls = [];
  const host = {
    calls,
    stopped: 0,
    async call(op, args) {
      calls.push([op, args]);
      if (options.slow !== undefined) await options.slow(host);
      if (options.fail?.(op) === true) throw new Error(options.fail_with);
      const before = tics;
      if (op === "step") tics += args.tics ?? 1;
      // a macro runs to its cap
      if (["goto", "use", "attack"].includes(op)) tics += args.max_tics;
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

const run = (host, code, extra = {}) => session_exec(host, { code, ...extra });

// ran is the child's, and not the program's to see
Deno.test("exec: the program doesn't see ran, and a result without it counts from the call before", async () => {
  const seen = await run(game(), `return Object.keys(await step({tics: 4}))`);
  assert(!seen.value.includes("ran"), JSON.stringify(seen.value));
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
    message = err.message;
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
    message = err.message;
  }
  assert(message === "cancelled", "aborted first: " + message);
});

// exec_session: the calls are the session's requests, then an observe for the
// footer's tic and hash that marks no events read
Deno.test("exec: exec_session sends each call to the session, and ends with a quiet observe", async () => {
  const requests = [];
  let cancels = 0;
  const session = {
    request(op, args) {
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
  assert(a.value.length === 3 && a.value.every((n) => n >= 0 && n < 1));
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
    "../fixtures/exec_runner_stand_in.js",
    import.meta.url,
  );
  const forged = await session_exec(
    host,
    { code: "return 1" },
    forger,
  );
  assert(forged.ended === "returned", JSON.stringify(forged));
  const replies = forged.value;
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
  assert(/max_tics \(250\)/.test(r.error), r.error);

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
  assert(a.ended === "time" && /max_ms/.test(a.error), JSON.stringify(a));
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
      message = err.message;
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
    /out of memory/.test(r.error) && /game is where it stopped/.test(r.error),
  );
  // this process, and the next program, are fine
  const after = await run(host, "return 2 + 2");
  assert(after.value === 4, JSON.stringify(after));
});

Deno.test("exec: errors, big returns and console lines are bounded and say what happened", async () => {
  const thrown = await run(game(), `throw new RangeError("too far")`);
  assert(thrown.ended === "error" && thrown.error === "RangeError: too far");
  const syntax = await run(game(), "let = = 1");
  assert(syntax.ended === "error" && /^SyntaxError/.test(syntax.error));
  const dropped = await run(game(), `return await nope()`);
  assert(/ReferenceError: nope is not defined/.test(dropped.error));
  // a promise the program dropped, which failed
  const lost = await run(
    game(),
    `Promise.reject(new Error("lost")); await new Promise((r) => setTimeout(r, 200)); return 1`,
  );
  assert(
    lost.ended === "error" && /lost/.test(lost.error),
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
  assert(big.ended === "error" && /return less/.test(big.error), big.error);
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
    message = err.message;
  }
  assert(message === "cancelled", "a cancel: " + message);

  for (
    const [args, want] of [
      [{}, /code is the body/],
      [{ code: "  " }, /code is the body/],
      [{ code: "x".repeat(EXEC_MAX_CODE + 1) }, /at most/],
      [{ code: "1", seed: -1 }, /seed/],
      [{ code: "1", seed: 1.5 }, /seed/],
      [{ code: "1", max_tics: 0 }, /max_tics/],
      [{ code: "1", extra: 1 }, /no argument extra/],
    ]
  ) {
    let got = "";
    try {
      exec_args(args);
    } catch (err) {
      got = err.message;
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
