// Origin: Icaro
//
// The exec tool's runner, in the agent-mcp server (agent_mcp.ts): model-
// written JS that calls the play functions in a loop, without a model round
// trip for each call. The code runs in a Deno process with no permissions
// (mcp/exec_runner.js) that the server starts, and reaches the game only
// through the allowlist EXEC_API, over the process's pipes. The server sends
// each call to the session's child as the tool would, so the child's gate
// (session_child_run) is the fair-play check. The child never starts the
// process: Deno gives a subprocess no less than the permissions it asks for,
// so a child with --allow-run=deno could run `deno -A`, and a child loads
// maps and mods from anyone.
// Web-only addition: no C counterpart. docs/wiki/agent.md describes it.
//
// Limits: the game's tics and the wall time are capped (a run that reaches
// one ends, and its result says which), the process's heap is capped (running
// out of memory ends only that process) and the typed arrays and buffers it
// may hold outside the heap (exec_runner.js), and Math.random is seeded. What
// an earlier run could leave, or the machine could tell a run, is closed: no
// storage globals (and an environment with no folder to keep them in), frozen
// clocks, seeded random bytes, no path in a result. Runners are killed when the
// server closes its sessions or is signalled, and end themselves when it dies. The
// result carries the calls, the tics and the state hash the last result ends
// with, so a run can be repeated: the same seed, map, skill and calls give the
// same state. The child clamps nothing: the server limits each call's tics to
// those left before it sends the call, and counts the tics each result says
// the call ran.
//
// This module imports no engine: the server hands it the session.

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACK_DEFAULT_TICS, GOTO_DEFAULT_TICS } from "../agent/limits.ts";

/** The play functions a program may call: the tools, and no others */
export const EXEC_API = [
  "start",
  "step",
  "goto",
  "use",
  "turn_to",
  "attack",
  "observe",
  "cmd",
  "key",
  "menu",
] as const;

/** The calls that advance no tic, so the tic cap doesn't refuse them */
const FREE = ["observe", "turn_to"];

export const EXEC_MAX_CODE = 20_000; // characters of code
export const EXEC_DEFAULT_TICS = 72 * 100;
export const EXEC_MAX_TICS = 72 * 600;
export const EXEC_DEFAULT_MS = 30_000;
// A call stays under 60 s, Codex's default timeout (design doc, Long actions)
export const EXEC_MAX_MS = 55_000;
export const EXEC_VALUE_CHARS = 8000; // of the returned value's JSON
export const EXEC_MAX_CALLS = 200; // calls listed in a result
const ARGS_CHARS = 200; // of a listed call's arguments
const TEXT_CHARS = 20_000; // of one call's text, as the program sees it
const LINE_BYTES = 1 << 20; // of one line from the process
const HEAP_MB = 64;
const STDERR_BYTES = 4096;

// Deno keeps localStorage and caches on disk, under its cache folder: a folder
// that can't exist leaves them nowhere to be written, as the runner has no
// grant to write anywhere else (and no storage globals: exec_runner.js)
const NO_DENO_DIR = Deno.build.os === "windows" ?
  "NUL\\deno" :
  "/dev/null/deno";

const RUNNER = new URL("./exec_runner.js", import.meta.url);
const IMPORT_MAP = new URL("./exec_import_map.json", import.meta.url);

/**
 * The process's flags, which take nothing from a client. No --allow-*: no file,
 * network, environment, run, ffi or system access. Its code can still import()
 * a file URL, which Deno loads without a read grant, so the import map sends
 * file, https and http specifiers to a host that is refused; --no-remote and
 * --no-npm close jsr: and npm:. data: and node: builtins stay, and a builtin
 * still needs the grants it hasn't.
 */
export const EXEC_FLAGS = [
  "run",
  "--no-prompt",
  "--no-config",
  "--no-lock",
  "--no-remote",
  "--no-npm",
  "--v8-flags=--max-old-space-size=" + HEAP_MB,
  "--import-map=" + fileURLToPath(IMPORT_MAP),
];

/** How a run ended */
export type ExecEnded =
  | "returned" // the code ran to its end
  | "error" // it threw, or returned too much
  | "tics" // it reached max_tics
  | "time" // it reached max_ms
  | "memory" // its process ran out of memory
  | "crashed"; // its process ended some other way

/** One call a program made, as a result lists it */
export type ExecCall = {
  op: string;
  args: string; // JSON, cut at ARGS_CHARS
  tic: number; // tics since start, after the call
  hash: string; // the state hash after it
  error?: string;
};

export type ExecResult = {
  ended: ExecEnded;
  value?: unknown; // what the code returned, from its JSON
  error?: string;
  logs: string[]; // console lines
  logs_dropped?: number;
  calls: ExecCall[]; // the first EXEC_MAX_CALLS
  calls_total: number;
  // false when the list is cut or an argument is: the calls don't repeat it
  replayable: boolean;
  tics: number; // the game's tics the calls ran
  ms: number;
  seed: number;
  max_tics: number;
  max_ms: number;
};

/** What a run is given: the calls, a stop and the request's signal */
export type ExecHost = {
  // One of EXEC_API, through the child's gate: the observation's fields, and
  // the text, tic and hash; or an error
  call(op: string, args: Record<string, unknown>): Promise<ExecReply>;
  // Asks the call in flight to stop at its next tic (DevSession.cancel)
  stop(): void;
  // Aborts when the client cancels the request
  signal?: AbortSignal;
};

export type ExecReply = Record<string, unknown> & {
  text: string;
  tic: number;
  hash: string;
  // the game's tics the call ran (session_child.ts SessionResult.ran)
  ran?: number;
};

export type ExecArgs = {
  code: string;
  seed?: number;
  max_tics?: number;
  max_ms?: number;
};

// A run ending early
class Stop extends Error {
  readonly ended: ExecEnded;

  constructor(ended: ExecEnded, message: string) {
    super(message);
    this.ended = ended;
  }
}

function whole(name: string, v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || Number.isInteger(v) === false) {
    throw new Error("exec: " + name + " is a whole number");
  }
  if (v < min || v > max) {
    throw new Error("exec: " + name + " is " + min + " to " + max);
  }
  return v;
}

/** exec's arguments, checked, with their defaults */
export function exec_args(args: Record<string, unknown>) {
  const { code, seed, max_tics, max_ms, ...rest } = args;
  const extra = Object.keys(rest);
  if (extra.length > 0) {
    throw new Error(
      "exec: no argument " + extra.join(", ") +
        " (it takes code, seed, max_tics, max_ms)",
    );
  }
  if (typeof code !== "string" || code.trim() === "") {
    throw new Error("exec: code is the body of an async function: JS text");
  }
  if (code.length > EXEC_MAX_CODE) {
    throw new Error(
      "exec: code is " + code.length + " characters; at most " +
        EXEC_MAX_CODE + ": run less per call, or loop",
    );
  }
  return {
    code,
    seed: seed === undefined ? 1 : whole("seed", seed, 0, 0xffffffff),
    max_tics: max_tics === undefined ?
      EXEC_DEFAULT_TICS :
      whole("max_tics", max_tics, 1, EXEC_MAX_TICS),
    max_ms: max_ms === undefined ?
      EXEC_DEFAULT_MS :
      whole("max_ms", max_ms, 1000, EXEC_MAX_MS),
  };
}

function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "…" : text;
}

// The lines a stream holds, each at most LINE_BYTES long
async function* lines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n")) {
      yield rest.slice(0, end);
      rest = rest.slice(end + 1);
    }
    if (rest.length > LINE_BYTES) {
      throw new Stop("error", "a line from the code's process was too long");
    }
  }
}

// The end of a stream's text, which a crash's cause is in
async function tail(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const chunk of stream) {
      text = (text + decoder.decode(chunk, { stream: true })).slice(
        -STDERR_BYTES,
      );
    }
  } catch {
    // the process was killed
  }
  return text;
}

const MEMORY = /out of memory|heap limit|allocation failed|OOM/i;

// The runners alive now: a server that ends must not leave one looping
const runners = new Set<Deno.ChildProcess>();

/** Kills every runner at once (the server ending, or closing its sessions) */
export function kill_runners(): void {
  for (const proc of runners) {
    try {
      proc.kill("SIGKILL");
    } catch {
      // already ended
    }
  }
  runners.clear();
}

// What names this machine: where the server and the runner are, the binary and
// the user's folders. A result carries none of it, however the code got hold of
// it (an error's text, process.argv, a path it was handed): exec_runner.js
// closes the ways it knows, and this is what is left.
const FILE_URLS = /file:\/\/[^\s"'<>)]*/g;
function local_paths(): string[] {
  const paths = new Set<string>();
  const add = (p: string | undefined) => {
    if (p !== undefined && p.length > 3) paths.add(p.replace(/[\\/]+$/, ""));
  };
  const here = dirname(fileURLToPath(import.meta.url));
  add(here);
  add(fileURLToPath(new URL("../../../", import.meta.url))); // the checkout
  try {
    add(Deno.execPath());
  } catch {
    // no grant to ask
  }
  for (const name of ["HOME", "USERPROFILE", "TMPDIR"]) {
    try {
      add(Deno.env.get(name));
    } catch {
      // not a variable this server may read
    }
  }
  return [...paths].sort((a, b) => b.length - a.length);
}

function scrub_text(text: string, paths: string[]): string {
  // the runner's own mainModule says nothing
  let out = text.replace(
    FILE_URLS,
    (url) => url === "file:///exec" ? url : "<a local file>",
  );
  for (const p of paths) out = out.replaceAll(p, "<a local path>");
  return out;
}

// Every string of a result, however deep
function scrub<T>(value: T): T {
  const paths = local_paths();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrub_text(v, paths);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "object" && v !== null) {
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x)]),
      );
    }
    return v;
  };
  return walk(value) as T;
}

/**
 * Runs code in a process of its own and returns how it went. Throws only for
 * a cancel (the error's message is "cancelled") and for arguments that fail
 * exec_args. runner is a test's stand-in for exec_runner.js.
 */
export async function session_exec(
  host: ExecHost,
  args: Record<string, unknown>,
  runner = RUNNER,
): Promise<ExecResult> {
  const { code, seed, max_tics, max_ms } = exec_args(args);
  const t0 = performance.now();
  const result: ExecResult = {
    ended: "returned",
    logs: [],
    calls: [],
    calls_total: 0,
    replayable: true,
    tics: 0,
    ms: 0,
    seed,
    max_tics,
    max_ms,
  };

  let proc: Deno.ChildProcess;
  try {
    proc = new Deno.Command("deno", {
      args: [...EXEC_FLAGS, fileURLToPath(runner)],
      // the program can read its working directory: a root says nothing
      cwd: fileURLToPath("file:///"),
      // and the environment's variables (HOME and the rest) reach nothing
      clearEnv: true,
      env: { DENO_DIR: NO_DENO_DIR },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (err) {
    if (
      err instanceof Deno.errors.PermissionDenied ||
      err instanceof Deno.errors.NotCapable ||
      err instanceof Deno.errors.NotFound
    ) {
      throw new Error(
        "exec can't start deno: it needs deno on PATH and a server started with --allow-run=deno",
        { cause: err },
      );
    }
    throw err;
  }

  runners.add(proc);
  proc.status.then(() => runners.delete(proc), () => runners.delete(proc));
  const stderr = tail(proc.stderr);
  const writer = proc.stdin.getWriter();
  const encoder = new TextEncoder();
  const write = async (message: unknown) => {
    try {
      await writer.write(encoder.encode(JSON.stringify(message) + "\n"));
    } catch {
      // the process has ended: its stdout says how
    }
  };

  const kill = () => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // already ended
    }
  };
  let timed_out = false;
  const timer = setTimeout(() => {
    timed_out = true;
    host.stop();
    kill();
  }, max_ms);
  // A cancel between two calls has no call to stop: the process goes
  let cancelled = false;
  const on_abort = () => {
    cancelled = true;
    host.stop();
    kill();
  };
  if (host.signal?.aborted === true) on_abort();
  host.signal?.addEventListener("abort", on_abort, { once: true });

  // The tics the calls ran. A result without ran (a browser session's) counts
  // from the tic of the call before, so its first call counts none.
  let ran = 0;
  let last_tic: number | null = null;
  const used = () => ran;
  // A call's arguments with the tic cap applied: a step or a macro runs at
  // most the tics left, and the cap ends the run at the next call that needs
  // more
  const capped = (op: string, a: Record<string, unknown>) => {
    if (FREE.includes(op)) return a;
    const left = max_tics - used();
    if (left <= 0) {
      throw new Stop(
        "tics",
        "the program reached max_tics (" + max_tics + ")",
      );
    }
    switch (op) {
      case "step":
        return { ...a, tics: Math.min(Number(a.tics ?? 1), left) };
      case "key":
        return { ...a, count: Math.min(Number(a.count ?? 1), left) };
      case "goto":
      case "use":
        return {
          ...a,
          max_tics: Math.min(Number(a.max_tics ?? GOTO_DEFAULT_TICS), left),
        };
      case "attack":
        return {
          ...a,
          max_tics: Math.min(Number(a.max_tics ?? ATTACK_DEFAULT_TICS), left),
        };
    }
    return a;
  };

  const call = async (op: unknown, a: unknown) => {
    if (
      typeof op !== "string" || (EXEC_API as readonly string[]).includes(op) ===
        false
    ) {
      throw new Error(
        "exec has no function " + JSON.stringify(op) + " (it has " +
          EXEC_API.join(", ") + ")",
      );
    }
    if (typeof a !== "object" || a === null || Array.isArray(a)) {
      throw new Error(op + ": the argument is one object");
    }
    const asked = a as Record<string, unknown>;
    const run = capped(op, asked); // ends the run first, listing nothing
    result.calls_total++;
    const listed = JSON.stringify(run);
    const entry: ExecCall | null = result.calls.length < EXEC_MAX_CALLS ?
      { op, args: cut(listed, ARGS_CHARS), tic: 0, hash: "" } :
      null;
    if (entry !== null) result.calls.push(entry);
    if (entry === null || listed.length > ARGS_CHARS) {
      result.replayable = false;
    }
    try {
      const { ran: n, ...r } = await host.call(op, run);
      ran += typeof n === "number" ?
        n :
        last_tic === null ?
        0 :
        Math.max(0, r.tic - last_tic);
      last_tic = r.tic;
      if (entry !== null) {
        entry.tic = r.tic;
        entry.hash = r.hash;
      }
      return { ...r, text: cut(r.text, TEXT_CHARS) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // a call that failed after some tics still ran them
      const n = (err as { ran?: unknown }).ran;
      if (typeof n === "number") ran += n;
      if (entry !== null) entry.error = message;
      // our own stop at max_ms ends the run; a client's cancel ends the request
      if (timed_out && cancelled === false) {
        throw new Stop("time", "the program reached max_ms");
      }
      throw err;
    }
  };

  let finished = false;
  let sent = false;
  try {
    for await (const line of lines(proc.stdout)) {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // not the runner's: ignore
      }
      if (typeof m !== "object" || m === null) continue;
      if (m.ready === true) {
        // the runner now ends itself if this process dies: it may have the code
        if (sent === false) {
          sent = true;
          await write({ code, seed, api: EXEC_API });
        }
      } else if (typeof m.log === "string") {
        if (result.logs.length < 50) result.logs.push(m.log);
      } else if (typeof m.dropped === "number") {
        result.logs_dropped = m.dropped;
      } else if ("call" in m) {
        try {
          const reply = await call(m.call, m.args);
          await write({ id: m.id, ok: true, result: reply });
        } catch (err) {
          if (err instanceof Stop) throw err;
          const message = err instanceof Error ? err.message : String(err);
          if (message === "cancelled") throw err;
          await write({ id: m.id, ok: false, error: message });
        }
      } else if ("done" in m) {
        finished = true;
        if (typeof m.done === "string") {
          if (m.done.length > EXEC_VALUE_CHARS) {
            throw new Stop(
              "error",
              "the returned value is " + m.done.length +
                " characters, over the cap of " + EXEC_VALUE_CHARS +
                ": return less (a count, a few fields, a list of ids)",
            );
          }
          result.value = JSON.parse(m.done);
        }
        break;
      } else if (typeof m.fail === "string") {
        finished = true;
        throw new Stop("error", m.fail);
      }
    }
  } catch (err) {
    if (err instanceof Stop) {
      result.ended = err.ended;
      result.error = err.message;
    } else {
      // a cancel, or a bug: the process goes with it
      clearTimeout(timer);
      host.signal?.removeEventListener("abort", on_abort);
      kill();
      await proc.status.catch(() => {});
      throw err;
    }
  }

  clearTimeout(timer);
  host.signal?.removeEventListener("abort", on_abort);
  if (cancelled) {
    kill();
    await proc.status.catch(() => {});
    throw new Error("cancelled");
  }
  if (finished === false && result.ended === "returned") {
    // stdout ended with no done or fail: the process died
    result.ended = timed_out ? "time" : "crashed";
    if (timed_out) result.error = "the program reached max_ms";
  }
  kill();
  await proc.status.catch(() => {});
  if (result.ended === "crashed") {
    if (MEMORY.test(await stderr)) {
      result.ended = "memory";
      result.error = "the program ran out of memory (" + HEAP_MB +
        " MB): keep less in variables; the game is where it stopped";
    } else {
      result.error = "the program's process ended without an answer";
    }
  }
  result.tics = used();
  result.ms = Math.round(performance.now() - t0);
  return scrub(result);
}

/** The part of a session exec uses (agent_mcp.ts AgentMcpSession) */
export type ExecSession = {
  request(op: string, ...args: unknown[]): Promise<unknown>;
  cancel(): void;
};

/** An op's result as the child sends it (session_child.ts SessionResult) */
type ChildResult = {
  text: string;
  data?: Record<string, unknown>;
  tic: number;
  hash: string;
  ran?: number;
};

/**
 * Runs code against a session: each call is a request to its child, as the
 * tool's would be, so the child's gate checks it. Resolves with how it went
 * and the game's tic and hash after it, from an observe that marks no events
 * read (the run's last call may have ended in an error that still ran tics, so
 * its reply isn't the end). Throws "cancelled" for a cancel.
 */
export async function exec_session(
  s: ExecSession,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ result: ExecResult; tic: number; hash: string }> {
  const result = await session_exec({
    call: async (op, a) => {
      const r = await s.request(op, a) as ChildResult;
      return { ...r.data, text: r.text, tic: r.tic, hash: r.hash, ran: r.ran };
    },
    stop: () => s.cancel(),
    signal,
  }, args);
  let tic = 0;
  let hash = "";
  try {
    const r = await s.request("observe", { ents: 0, since: 0 });
    ({ tic, hash } = r as ChildResult);
  } catch {
    // no game, or a session that has ended: the footer has no state to give
  }
  return { result, tic, hash };
}
