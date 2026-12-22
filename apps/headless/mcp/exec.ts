// Origin: Icaro
//
// The exec tool's runner, in the session child (mcp/session_child.ts): model-
// written JS that calls the play functions in a loop, without a model round
// trip for each call. The code runs in a Deno process with no permissions
// (mcp/exec_runner.js) that the child starts, and reaches the game only through
// the allowlist EXEC_API, over the process's pipes. Each call goes through the
// child's own gate (session_child_run), so the fair-play check is the tools'.
// Web-only addition: no C counterpart. docs/design/agent-mcp.md has the plan.
//
// Limits: the game's tics and the wall time are capped (a run that reaches
// one ends, and its result says which), the process's heap is capped (running
// out of memory ends only that process), and Math.random is seeded. The
// result carries the calls, the tics and the state hash the child's result
// ends with, so a run can be repeated: the same seed, map, skill and calls
// give the same state.
//
// This module imports no engine: the child hands it the calls to make.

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
  tics: number; // the game's tics the calls ran
  ms: number;
  seed: number;
  max_tics: number;
  max_ms: number;
};

/** What the child gives a run: the calls, and the game's tics and stop */
export type ExecHost = {
  // One of EXEC_API, through the child's gate: the observation's fields, and
  // the text, tic and hash; or an error
  call(op: string, args: Record<string, unknown>): Promise<ExecReply>;
  // The game's tics since the process began (not since start)
  tics(): number;
  // Asks the call in flight to stop at its next tic (agentCancel)
  stop(): void;
};

export type ExecReply = Record<string, unknown> & {
  text: string;
  tic: number;
  hash: string;
};

export type ExecArgs = {
  code: string;
  seed?: number;
  max_tics?: number;
  max_ms?: number;
};

// A run ending early
class Stop extends Error {
  constructor(readonly ended: ExecEnded, message: string) {
    super(message);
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
  const used0 = host.tics();
  const result: ExecResult = {
    ended: "returned",
    logs: [],
    calls: [],
    calls_total: 0,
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
        "exec: this session can't start deno: exec needs deno on PATH and a server started with --allow-run=deno",
      );
    }
    throw err;
  }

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

  let timed_out = false;
  const timer = setTimeout(() => {
    timed_out = true;
    host.stop();
    try {
      proc.kill("SIGKILL");
    } catch {
      // already ended
    }
  }, max_ms);

  const used = () => host.tics() - used0;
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
    const entry: ExecCall | null = result.calls.length < EXEC_MAX_CALLS ?
      { op, args: cut(JSON.stringify(run), ARGS_CHARS), tic: 0, hash: "" } :
      null;
    if (entry !== null) result.calls.push(entry);
    try {
      const r = await host.call(op, run);
      if (entry !== null) {
        entry.tic = r.tic;
        entry.hash = r.hash;
      }
      return { ...r, text: cut(r.text, TEXT_CHARS) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (entry !== null) entry.error = message;
      // our own stop at max_ms ends the run; a client's cancel ends the request
      if (timed_out) throw new Stop("time", "the program reached max_ms");
      throw err;
    }
  };

  let finished = false;
  try {
    await write({ code, seed, api: EXEC_API });
    for await (const line of lines(proc.stdout)) {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // not the runner's: ignore
      }
      if (typeof m !== "object" || m === null) continue;
      if (typeof m.log === "string") {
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
      try {
        proc.kill("SIGKILL");
      } catch {
        // already ended
      }
      await proc.status.catch(() => {});
      throw err;
    }
  }

  clearTimeout(timer);
  if (finished === false && result.ended === "returned") {
    // stdout ended with no done or fail: the process died
    result.ended = timed_out ? "time" : "crashed";
    if (timed_out) result.error = "the program reached max_ms";
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    // already ended
  }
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
  return result;
}
