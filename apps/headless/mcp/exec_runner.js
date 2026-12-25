// Origin: Icaro
//
// What exec's JS runs in (apps/headless/mcp/exec.ts starts it): a Deno process
// with no permissions, whose only way out is its stdout, answered on its stdin.
// No imports, so that it loads with the import map and flags exec.ts gives it.
// JavaScript, as each call starts a new process with no cache folder
// (exec.ts NO_DENO_DIR): Deno would compile TypeScript every time, which takes
// 0.17 s where the whole start takes 0.03 s. Web-only addition: no C
// counterpart.
//
// Lines, one JSON object each:
//
//   runner: {"ready": true}                            it watches its parent (first, once)
//   exec:   {"code": "...", "seed": 1, "api": ["step", ...]}      (the answer, once)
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
// system access to abuse. What the code could still use to leave a mark or to
// differ between runs is closed here before it runs: the storage that Deno
// keeps on disk, the clocks, the random bytes, and memory outside the heap.
// Math.random is seeded; console.* is collected.

const MAX_LOGS = 50;
const MAX_LOG_CHARS = 300;
// The prefix of a permission error: they name local paths, which a result
// must not
const DENIED = /^Requires (?:\w+) access/;
// A file URL in an error's text names where the runner is
const FILE_URL = /file:\/\/[^\s"'<>)]*/g;
// Typed arrays and buffers may hold this much in all (the heap has its own cap)
const MAX_BYTES = 64 * 1024 * 1024;
// Date.now(), new Date() and performance.now() say this: 2000-01-01
const EPOCH = 946684800000;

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

// If the process that started this one dies, so does this: a loop that never
// reads stdin would not see it end. A Worker's timer runs while the main
// thread loops, and a process may kill itself with no grant. Its parent is 1
// (or another process) once the first is gone. The code comes only after
// "ready", so a parent that died before its pid was read here sent none: stdin
// ends instead.
try {
  const watch = "const first = " + Deno.ppid +
    "; setInterval(() => { if (Deno.ppid !== first) Deno.kill(Deno.pid, 'SIGKILL'); }, 500);";
  new Worker(
    URL.createObjectURL(new Blob([watch], { type: "text/javascript" })),
    { type: "module" },
  );
} catch {
  console.error("exec_runner: no watchdog");
  Deno.exit(2);
}
send({ ready: true });
const first = await next_line();
if (first === null) Deno.exit(2);
const { code, seed, api } = JSON.parse(first);

// What the code can't have, because it outlives the run, reaches memory the
// heap cap doesn't count, or is the machine's: a global missing is a
// ReferenceError, and one that stays is a failed start
for (
  const name of [
    "localStorage", // Deno keeps these on disk, which no grant is needed for
    "sessionStorage",
    "caches",
    "SharedArrayBuffer", // off the heap, and shared (Atomics, which Deno's own
    // timers need, can do nothing without one)
    "WebAssembly",
    "process", // Node's: execPath, argv, and Buffer below
    "Buffer",
  ]
) {
  delete globalThis[name];
  if (name in globalThis) {
    console.error("exec_runner: " + name + " stays");
    Deno.exit(2);
  }
}
// no grant is needed for the binary's path either
Object.defineProperty(Deno, "execPath", { value: () => "deno" });

// mulberry32: the same seed gives the same Math.random() sequence
let state = seed >>> 0;
const random = () => {
  state = (state + 0x6D2B79F5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
Math.random = random;

// The clocks and the random bytes are the same in every run of the same code:
// a program that branches on them would not repeat
const RealDate = Date;
RealDate.now = () => EPOCH;
const FrozenDate = new Proxy(RealDate, {
  construct: (target, args, newTarget) =>
    Reflect.construct(target, args.length === 0 ? [EPOCH] : args, newTarget),
  apply: () => new RealDate(EPOCH).toString(),
});
Object.defineProperty(RealDate.prototype, "constructor", {
  value: FrozenDate,
  writable: true,
  configurable: true,
});
Object.defineProperty(globalThis, "Date", {
  value: FrozenDate,
  writable: true,
  configurable: true,
});
Object.defineProperty(globalThis, "performance", {
  value: Object.freeze({ now: () => 0, timeOrigin: EPOCH }),
  writable: true,
  configurable: true,
});
const byte = () => Math.floor(random() * 256);
Object.defineProperty(globalThis, "crypto", {
  value: Object.freeze({
    getRandomValues(array) {
      if (
        ArrayBuffer.isView(array) === false || array instanceof Float32Array ||
        array instanceof Float64Array || array instanceof DataView
      ) {
        throw new TypeError("crypto.getRandomValues: an integer typed array");
      }
      if (array.byteLength > 65536) {
        throw new RangeError("crypto.getRandomValues: at most 65536 bytes");
      }
      const bytes = new Uint8Array(
        array.buffer,
        array.byteOffset,
        array.byteLength,
      );
      for (let i = 0; i < bytes.length; i++) bytes[i] = byte();
      return array;
    },
    randomUUID() {
      const b = Array.from({ length: 16 }, byte);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
      return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) +
        "-" + h.slice(16, 20) + "-" + h.slice(20);
    },
  }),
  writable: true,
  configurable: true,
});

// ArrayBuffer and the typed arrays allocate outside the heap, where its cap
// doesn't reach: a budget on what they hold in all. A constructor is wrapped
// where the code finds it (the global, and the prototype's constructor, which
// is what species and `x.constructor` read), so the original is out of reach.
// What a garbage collection frees is given back.
let held = 0;
const freed = new FinalizationRegistry((n) => {
  held -= n;
});
function reserve(n) {
  if (held + n > MAX_BYTES) {
    throw new RangeError(
      "exec: typed arrays and buffers may hold " + MAX_BYTES / 1048576 +
        " MB in all (" + Math.ceil(held / 1048576) +
        " MB are held): keep less in them",
    );
  }
  held += n;
}
const index = (v) => {
  const n = Math.trunc(Number(v));
  return n > 0 ? n : 0; // a NaN or a negative throws in the constructor
};
function guard(name, bytes_of) {
  const Original = globalThis[name];
  const proxy = new Proxy(Original, {
    construct(target, args, newTarget) {
      // a length is charged before the memory is asked for; anything else (an
      // array, an iterable) exists already, so its copy is charged after
      const before = bytes_of(args);
      if (before !== null) reserve(before);
      let made;
      try {
        made = Reflect.construct(target, args, newTarget);
      } catch (err) {
        if (before !== null) held -= before;
        throw err;
      }
      const owned = before ?? (ArrayBuffer.isView(made) ? made.byteLength : 0);
      if (before === null && owned > 0) reserve(owned);
      if (owned > 0) freed.register(made, owned);
      return made;
    },
  });
  Object.defineProperty(Original.prototype, "constructor", {
    value: proxy,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, name, {
    value: proxy,
    writable: true,
    configurable: true,
  });
}
const isBuffer = (v) =>
  Object.prototype.toString.call(v) === "[object ArrayBuffer]";
guard("ArrayBuffer", ([length, options]) =>
  Math.max(
    index(length),
    typeof options === "object" && options !== null ?
      index(options.maxByteLength) :
      0,
  ));
for (
  const name of [
    "Int8Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "Float16Array",
    "Float32Array",
    "Float64Array",
    "BigInt64Array",
    "BigUint64Array",
  ]
) {
  if (typeof globalThis[name] !== "function") continue;
  const size = globalThis[name].BYTES_PER_ELEMENT;
  guard(
    name,
    ([first]) =>
      first === undefined ?
        0 :
        typeof first === "object" || typeof first === "function" ?
        (isBuffer(first) ? 0 : null) : // a view of a buffer holds nothing more
        index(first) * size,
  );
}
for (const method of ["transfer", "transferToFixedLength"]) {
  const original = ArrayBuffer.prototype[method];
  if (typeof original !== "function") continue;
  Object.defineProperty(ArrayBuffer.prototype, method, {
    value: function (length) {
      const n = length === undefined ? this.byteLength : index(length);
      reserve(n);
      try {
        const made = original.call(this, length);
        freed.register(made, n);
        return made;
      } catch (err) {
        held -= n;
        throw err;
      }
    },
    writable: true,
    configurable: true,
  });
}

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
  return name + ": " +
    message.split("\n")[0].replace(FILE_URL, "<a local file>");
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
