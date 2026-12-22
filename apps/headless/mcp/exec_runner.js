// Origin: Icaro
//
// What exec's JS runs in (apps/headless/mcp/exec.ts starts it): a Deno process
// with no permissions, whose only way out is its stdout, answered on its stdin.
// Plain JavaScript with no imports, so that it loads with the import map and
// flags exec.ts gives it. Web-only addition: no C counterpart.
//
// Lines, one JSON object each:
//
//   exec:   {"code": "...", "seed": 1, "api": ["step", ...]}      (first, once)
//   runner: {"id": 1, "call": "step", "args": {...}}   a play function's call
//   exec:   {"id": 1, "ok": true, "result": {...}}  or  {"id": 1, "ok": false, "error": "..."}
//   runner: {"log": "text"}                            a console line
//   runner: {"dropped": 3}                            console lines over the cap, before done or fail
//   runner: {"done": "<JSON text>" | null}             the code returned
//   runner: {"fail": "TypeError: message"}             the code threw
//
// The code is the body of an async function whose parameters are the play
// functions (each takes one object and resolves with the observation as its
// fields and text, tic and hash), so it ends with `return` of what it wants
// to see. exec.ts checks every call against its own allowlist: nothing here is
// trusted, and the process has no file, network, environment, run, ffi or
// system access to abuse. Math.random is seeded; console.* is collected.

const MAX_LOGS = 50;
const MAX_LOG_CHARS = 300;
// The prefix of a permission error: they name local paths, which a result
// must not
const DENIED = /^Requires (?:\w+) access/;

const encoder = new TextEncoder();
const send = (message) => {
  const bytes = encoder.encode(JSON.stringify(message) + "\n");
  for (let n = 0; n < bytes.length;) {
    n += Deno.stdout.writeSync(bytes.subarray(n));
  }
};

// Lines of stdin, as they come
const reader = Deno.stdin.readable.pipeThrough(new TextDecoderStream())
  .getReader();
let buffered = "";
async function next_line() {
  for (;;) {
    const end = buffered.indexOf("\n");
    if (end >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      return line;
    }
    const { value, done } = await reader.read();
    if (done === true) return null;
    buffered += value;
  }
}

// Nothing the code can read says where this runs: no stack frames, and not
// the module's path (cwd is exec.ts's, a root)
Error.stackTraceLimit = 0;
try {
  Object.defineProperty(Deno, "mainModule", { value: "file:///exec" });
} catch {
  // a Deno that won't: the path is the only thing it gives away
}

const first = await next_line();
if (first === null) Deno.exit(2);
const { code, seed, api } = JSON.parse(first);

// mulberry32: the same seed gives the same Math.random() sequence
let state = seed >>> 0;
Math.random = () => {
  state = (state + 0x6D2B79F5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Replies come in order, one call at a time, but a program may start several
const waiting = new Map();
let last_id = 0;
(async () => {
  for (;;) {
    const line = await next_line();
    if (line === null) Deno.exit(2);
    const reply = JSON.parse(line);
    const entry = waiting.get(reply.id);
    if (entry === undefined) continue;
    waiting.delete(reply.id);
    if (reply.ok === true) entry.resolve(reply.result);
    else entry.reject(new Error(reply.error));
  }
})();

const functions = api.map((name) => (args = {}) =>
  new Promise((resolve, reject) => {
    const id = ++last_id;
    waiting.set(id, { resolve, reject });
    send({ id, call: name, args });
  })
);

let logged = 0;
const log = (...parts) => {
  if (++logged > MAX_LOGS) return;
  let line = parts.map((p) => {
    if (typeof p === "string") return p;
    try {
      return JSON.stringify(p) ?? String(p);
    } catch {
      return String(p);
    }
  }).join(" ");
  if (line.length > MAX_LOG_CHARS) line = line.slice(0, MAX_LOG_CHARS) + "…";
  send({ log: line });
};
for (const name of ["log", "info", "warn", "error", "debug"]) {
  console[name] = log;
}

// What an error says, without a permission error's path
function describe(err) {
  const name = err instanceof Error ? err.name : "Error";
  const message = err instanceof Error ? err.message : String(err);
  if (DENIED.test(message) || name === "NotCapable") {
    return "this code has no access to files, the network, the environment or other processes: use the play functions (" +
      api.join(", ") + ")";
  }
  return name + ": " + message.split("\n")[0];
}

// A promise the code dropped and that failed ends the run, as a throw does
globalThis.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  finish({ fail: describe(event.reason) });
  Deno.exit(0);
});

// What ends the run: the lines the console dropped, then the outcome
const finish = (message) => {
  if (logged > MAX_LOGS) send({ dropped: logged - MAX_LOGS });
  send(message);
};

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
try {
  const run = new AsyncFunction(...api, code);
  const value = await run(...functions);
  let text = null;
  if (value !== undefined) {
    text = JSON.stringify(value);
    if (text === undefined) text = null; // a function or symbol
  }
  finish({ done: text });
} catch (err) {
  finish({ fail: describe(err) });
}
Deno.exit(0);
