/**
 * A session: the engine in a child process of its own, driven by one JSON
 * object per line on the child's pipes. The developer tools' sessions start a
 * DEV_BACKENDS child, apps/headless/agent_mcp.ts's a PLAY_BACKENDS child
 * (mcp/session_child.ts). The only thing that listens on the network is the
 * browser dev backend's Vite server, on 127.0.0.1. Web-only: no C counterpart.
 *
 * The protocol, which every backend's child speaks:
 *
 *   parent: {"id": 1, "op": "open", "args": [options]}
 *   child:  {"id": 1, "ok": true, "result": {"protocol": 2, ...}}
 *   parent: {"id": 2, "op": "step", "args": [{"tics": 10}]}
 *   child:  {"id": 2, "ok": true, "result": {"text": "...", "tic": 10, "hash": "..."}}
 *           {"id": 3, "ok": false, "error": "message"}
 *
 * open comes first, once, and answers SESSION_PROTOCOL. Then each op takes
 * one object and answers a DevResult. A dev child's ops are the play child's
 * (session_child.ts SESSION_OPS), the session's methods here (map, dev,
 * eval, serverEval, log, and in a browser shot and stats) and agent-mcp's dev
 * tools (dev_read, dev_write, screenshot: mcp/dev_tools.ts); a browser child
 * runs the ones the page can. A dev child's open also answers the log's
 * cursor and the content's start map (DevOpened). close comes last, after whose reply the child
 * exits. The child also exits when its stdin ends. Only replies go to its
 * stdout.
 *
 * This module imports nothing from src/ or apps/: a backend is a command to
 * spawn (DEV_BACKENDS, PLAY_BACKENDS).
 */

import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A request line */
export type DevRequest = { id: number; op: string; args: unknown[] };

/**
 * A reply line, or a progress line: a long op's, unasked, about once a second
 * while it runs (session_child.ts SessionProgress)
 */
export type DevReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; ran?: number } // the tics it ran
  | { progress: unknown };

/**
 * A line of a session's log. kind: "console" (the engine's console and
 * console.log), "warn", "error" (console.error, trace, assert and uncaught
 * errors). The browser backend adds "gpu" (WebGPU errors and warnings) and
 * "http" (failed requests, but for the expected 404s).
 */
export type DevLogEntry = { seq: number; kind: string; text: string };

/** The log op's result: the entries from since on, and the cursor after them */
export type DevLog = { next: number; entries: DevLogEntry[] };

/**
 * An op's result, from every child: its text (JSON for a value), the tics
 * since the game's start, the state hash ("" with no server to hash), and
 * whether a write has changed the game since its start
 * (session_child.ts SessionResult)
 */
export type DevResult = {
  text: string;
  data?: Record<string, unknown>; // session_child.ts SessionResult.data
  tic: number;
  hash: string;
  written?: boolean;
};

/** step's arguments: the play step tool's (session_child.ts), and format */
export type DevStep = {
  tics?: number; // default 1
  buttons?: string | string[] | null; // "", [] or null releases them
  yaw?: number;
  pitch?: number;
  face?: number;
  impulse?: number;
  hold?: boolean;
  format?: "text" | "json"; // "text" (default) or "json", an object
  ents?: number; // entities listed (default 10)
  // an ASCII map this many cells across, or true for its default size
  // (default 0 or false, none)
  map?: boolean | number;
};

/** What every child's open answers: a parent refuses another protocol */
export const SESSION_PROTOCOL = 2;

/** open's options. A backend refuses one it doesn't know. */
export type DevOpenOptions = {
  backend?: string; // "headless" (default) or "browser"
  base?: string; // "id1", "rerelease", "librequake" (default) or "icaro"
  game?: string | string[]; // game directories, as -game
  args?: string[]; // further engine arguments (comArgv); headless only
  // browser only:
  renderer?: "webgpu" | "webgl"; // default: the engine's choice
  size?: [number, number]; // viewport, default [1280, 720]
  headed?: boolean; // show the window (default false, unless HEADED=1)
  ref?: string; // serve this commit instead of the working tree
  checkout?: string; // serve the checkout in this folder (absolute path)
  root?: string; // run the session from this worktree of this repository
  timeout?: number; // ms a request may take (default 120000); not sent on
  signal?: AbortSignal; // ends the process while it opens; not sent on
};

/** What a dev child's open answers */
export type DevOpened = {
  protocol: number;
  profile: "dev";
  next: number; // the log's cursor after start-up
  level: string; // the content's start map
};

const REPO_ROOT = new URL("../../../", import.meta.url);
const DEFAULT_TIMEOUT = 120_000;
// A play call may walk 8640 tics (GOTO_MAX_TICS), about 13 s here and far
// longer on a slow machine
export const PLAY_TIMEOUT = 600_000;
const CLOSE_TIMEOUT = 5_000;
const KILL_TIMEOUT = 3_000; // from SIGTERM to SIGKILL
const STDERR_LINES = 40;

/** A child to start: a command and its arguments */
export type Spawn = { command: string; args: string[] };
type Backend = (dir: string, root: URL) => Spawn;

/**
 * How each backend's child is started. dir is a temporary folder of the
 * session's own, removed on close. Each command is deno by name, as the
 * servers' --allow-run=deno grants it: a version manager's shim on PATH is
 * then what both name, where Deno.execPath() is the binary behind it, which
 * the grant doesn't cover.
 */
const DEV_BACKENDS: Record<string, Backend> = {
  // No --allow-net: nothing in it can listen or connect. It writes only in dir.
  headless: (dir, root) => ({
    command: "deno",
    args: [
      "run",
      "--no-prompt",
      "--allow-read",
      "--allow-write=" + dir,
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      "--config=" + fileURLToPath(new URL("deno.json", root)),
      fileURLToPath(new URL("tools/dev/headless_child.ts", root)),
      dir,
    ],
  }),
  // Deno: startServer spawns process.execPath as `run -A` for Vite.
  browser: (dir, root) => ({
    command: "deno",
    args: [
      "run",
      "-A",
      fileURLToPath(new URL("tools/dev/browser_backend.ts", root)),
      dir,
    ],
  }),
};

/** The agent MCP server's profiles that start play children */
export type PlayProfile = "play" | "benchmark";

// The play child, headless: read and env, no network and no write
const play_headless = (root: URL): Spawn => ({
  command: "deno",
  args: [
    "run",
    "--no-prompt",
    "--allow-read",
    "--allow-env=ICARO_DATA,HOME,USERPROFILE",
    "--config=" + fileURLToPath(new URL("deno.json", root)),
    fileURLToPath(new URL("apps/headless/mcp/session_child.ts", root)),
  ],
});

/**
 * How each profile's play children are started, by backend. The flags are
 * fixed here and take no client string; the content goes in the child's open
 * request, which the child checks. A benchmark child has a play child's flags
 * and session_child.ts's BENCHMARK_FLAG, which puts it in benchmark mode for
 * its life. A child also ends when its stdin does, so it can't outlive the
 * server that started it.
 */
const PLAY_BACKENDS: Record<PlayProfile, Record<string, (root: URL) => Spawn>> =
  {
    play: { headless: play_headless },
    benchmark: {
      headless: (root) => {
        const { command, args } = play_headless(root);
        return { command, args: [...args, "--benchmark"] };
      },
    },
  };

/** How a session of a profile starts this backend's child. */
export function play_backend(
  name: string,
  root = REPO_ROOT,
  profile: PlayProfile = "play",
): Spawn {
  const backends = PLAY_BACKENDS[profile];
  if (Object.hasOwn(backends, name) === false) {
    throw new Error("open: no play backend " + JSON.stringify(name));
  }
  return backends[name](root);
}

/** The starter for this backend, or an error naming the ones there are. */
function require_backend(name: string): Backend {
  if (Object.hasOwn(DEV_BACKENDS, name) === false) {
    throw new Error(
      "open: no backend " + JSON.stringify(name) + " (there is " +
        Object.keys(DEV_BACKENDS).join(", ") + ")",
    );
  }
  return DEV_BACKENDS[name];
}

/** How a session starts this backend's child. */
export function dev_backend(
  name: string,
  dir: string,
  root: URL,
): { command: string; args: string[] } {
  return require_backend(name)(dir, root);
}

// The folder a checkout's git data is shared from: its .git folder, or for a
// worktree the one its .git file's gitdir names through commondir. For this
// server's own checkout, which it trusts.
async function common_dir(root: string): Promise<string> {
  const dotgit = join(root, ".git");
  const info = await Deno.stat(dotgit);
  if (info.isDirectory === true) return await Deno.realPath(dotgit);
  const gitdir = resolve(root, gitdir_of(await Deno.readTextFile(dotgit)));
  try {
    const common = (await Deno.readTextFile(join(gitdir, "commondir"))).trim();
    return await Deno.realPath(resolve(gitdir, common));
  } catch {
    return await Deno.realPath(gitdir);
  }
}

function gitdir_of(text: string): string {
  const named = /^gitdir: *(.+)$/m.exec(text);
  if (named === null) throw new Error("no gitdir");
  return named[1].trim();
}

async function real_or_null(path: string): Promise<string | null> {
  return await Deno.realPath(path).catch(() => null);
}

// Whether real (a real path) is a checkout of the repository whose git data
// is common: the main checkout, whose .git is that folder, or a worktree that
// git made, whose .git file names common/worktrees/<id> and whose entry there
// names this folder's .git back. A .git that is a link, or a .git file naming
// anything else, is refused: either could be copied into any folder.
async function checkout_of(real: string, common: string): Promise<boolean> {
  const dotgit = join(real, ".git");
  const info = await Deno.lstat(dotgit).catch(() => null);
  if (info === null || info.isSymlink === true) return false;
  if (info.isDirectory === true) {
    return await real_or_null(dotgit) === common;
  }
  if (info.isFile !== true) return false;
  let named: string;
  try {
    named = gitdir_of(await Deno.readTextFile(dotgit));
  } catch {
    return false;
  }
  const gitdir = await real_or_null(resolve(real, named));
  if (gitdir === null || dirname(gitdir) !== join(common, "worktrees")) {
    return false;
  }
  const back = await Deno.readTextFile(join(gitdir, "gitdir")).catch(() =>
    null
  );
  if (back === null) return false;
  return await real_or_null(resolve(gitdir, back.trim())) === dotgit;
}

/**
 * The checkout a session runs from, as a folder URL: this one, or the absolute
 * path of another worktree of the same repository (`git worktree add`). Any
 * other folder is refused, since its scripts would run here (a browser
 * session's with -A).
 */
export async function dev_root(
  root: string | undefined,
  here = fileURLToPath(REPO_ROOT),
): Promise<URL> {
  if (root === undefined) return REPO_ROOT;
  if (isAbsolute(root) === false) {
    throw new Error("open: root is an absolute path");
  }
  const real = await Deno.realPath(root).catch(() => {
    throw new Error("open: no folder " + JSON.stringify(root));
  });
  // The errors name only what the caller passed, not this server's folders
  if (await checkout_of(real, await common_dir(here)) === false) {
    throw new Error(
      "open: " + JSON.stringify(root) +
        " is not a checkout of this repository (one that git worktree add made)",
    );
  }
  const url = pathToFileURL(real + sep);
  try {
    await Deno.stat(new URL("tools/dev/headless_child.ts", url));
  } catch {
    throw new Error(
      "open: " + JSON.stringify(root) + " has no tools/dev/headless_child.ts",
    );
  }
  return url;
}

/** The lines of a byte stream, without their newlines */
export async function* dev_lines(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending: string[] = [];

  for await (const chunk of stream) {
    const parts = decoder.decode(chunk, { stream: true }).split("\n");
    for (let i = 0; i < parts.length - 1; i++) {
      pending.push(parts[i]);
      yield pending.join("");
      pending = [];
    }
    pending.push(parts[parts.length - 1]);
  }

  const last = pending.join("");
  if (last !== "") yield last;
}

/** One engine in its child process. Requests run one at a time, in order. */
export class DevSession implements AsyncDisposable {
  #child: Deno.ChildProcess;
  #stdin: WritableStreamDefaultWriter<Uint8Array>;
  #dir: string | null; // a dev session's folder; a play session has none
  #timeout: number;
  #next_id = 1;
  #waiting = new Map<number, PromiseWithResolvers<unknown>>();
  #queue: Promise<unknown> = Promise.resolve();
  #stderr: string[] = [];
  #ended: string | null = null; // why no more requests can run
  #done: Promise<void>; // the child exited and its pipes are drained
  #closing: Promise<void> | null = null;
  #inflight: number | null = null; // the request sent and not yet answered

  /** Called with each progress line the child sends, while a long op runs */
  onprogress: ((progress: unknown) => void) | null = null;

  constructor(child: Deno.ChildProcess, dir: string | null, timeout: number) {
    this.#child = child;
    this.#dir = dir;
    this.#timeout = timeout;
    this.#stdin = child.stdin.getWriter();
    this.#done = Promise.all([this.#readReplies(), this.#readStderr()]).then(
      async () => {
        const status = await child.status;
        this.#end(
          "the session's process ended (code " + status.code + ")\n" +
            this.#stderr.join("\n"),
        );
      },
    );
  }

  async #readReplies() {
    for await (const line of dev_lines(this.#child.stdout)) {
      let reply: DevReply;
      try {
        reply = JSON.parse(line);
      } catch {
        this.#keep(line); // something wrote to stdout past the protocol
        continue;
      }
      if (reply !== null && typeof reply === "object" && "progress" in reply) {
        try {
          this.onprogress?.(reply.progress);
        } catch {
          // a listener's failure is not the child's
        }
        continue;
      }
      const waiting = this.#waiting.get(reply?.id);
      if (waiting === undefined) continue;
      this.#waiting.delete(reply.id);
      if (reply.ok === true) waiting.resolve(reply.result);
      else {
        // an error says the tics the op ran before it, for exec's cap
        const err: Error & { ran?: number } = new Error(reply.error);
        if (typeof reply.ran === "number") err.ran = reply.ran;
        waiting.reject(err);
      }
    }
  }

  async #readStderr() {
    for await (const line of dev_lines(this.#child.stderr)) this.#keep(line);
  }

  #keep(line: string) {
    this.#stderr.push(line);
    if (this.#stderr.length > STDERR_LINES) this.#stderr.shift();
  }

  #end(why: string) {
    if (this.#ended === null) this.#ended = why;
    for (const waiting of this.#waiting.values()) {
      waiting.reject(new Error(this.#ended));
    }
    this.#waiting.clear();
  }

  /**
   * Why no more requests can run: the child ended or a request timed out, or
   * null while it runs. The first line names no local path; the lines after
   * it are the child's last stderr.
   */
  get ended(): string | null {
    return this.#ended;
  }

  /**
   * Ends the child now, as a crash would. The waiting requests then fail
   * with why it ended: why, if given, else the child's exit. SIGTERM first,
   * then SIGKILL: a browser child stops its Vite and Chromium on SIGTERM.
   */
  kill(why?: string): void {
    if (why !== undefined) this.#end(why);
    this.#kill();
  }

  /**
   * Asks the child to stop the request it is running, outside the queue. A
   * play child stops step, goto and attack at their next tic, and the request
   * fails; one that has already answered is left alone.
   */
  cancel(): void {
    if (this.#inflight === null || this.#ended !== null) return;
    this.#send({ id: 0, op: "cancel", args: [this.#inflight] }).catch(() => {});
  }

  // SIGTERM first: the browser child has a server of its own to stop
  #kill() {
    this.#signal("SIGTERM");
    const timer = setTimeout(() => this.#signal("SIGKILL"), KILL_TIMEOUT);
    this.#child.status.finally(() => clearTimeout(timer));
  }

  #signal(signal: Deno.Signal) {
    try {
      this.#child.kill(signal);
    } catch {
      // already gone
    }
  }

  async #send(request: DevRequest) {
    await this.#stdin.write(
      new TextEncoder().encode(JSON.stringify(request) + "\n"),
    );
  }

  /** Sends one op and resolves with its result */
  request(op: string, ...args: unknown[]): Promise<unknown> {
    const run = this.#queue.then(async () => {
      if (this.#ended !== null) throw new Error(this.#ended);

      const id = this.#next_id++;
      const reply = Promise.withResolvers<unknown>();
      this.#waiting.set(id, reply);
      reply.promise.catch(() => {}); // awaited below, after the write
      const timer = setTimeout(() => {
        this.#end(op + ": no reply after " + this.#timeout + " ms");
        this.#kill();
      }, this.#timeout);
      try {
        // a write to a child that died fails; reply then says why it died
        this.#inflight = id;
        await this.#send({ id, op, args }).catch(() => {});
        return await reply.promise;
      } finally {
        this.#inflight = null;
        clearTimeout(timer);
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  // An op's result (every child answers one)
  async #run(op: string, args: Record<string, unknown>): Promise<DevResult> {
    return await this.request(op, args) as DevResult;
  }

  /** Starts a new game on a map and resolves once the client has signed on */
  async map(name: string): Promise<void> {
    await this.#run("map", { name });
  }

  /** Runs console text and resolves with what it printed, or "(no output)" */
  async cmd(text: string): Promise<string> {
    return (await this.#run("cmd", { text })).text;
  }

  /**
   * Runs lockstep tics (1/72 s each) with agentStep's action held, and
   * resolves with the observation: its text, or with format "json" its object
   */
  step(args?: DevStep & { format?: "text" }): Promise<string>;
  step(args: DevStep & { format: "json" }): Promise<Record<string, unknown>>;
  step(args?: DevStep): Promise<string | Record<string, unknown>>;
  async step(args: DevStep = {}): Promise<string | Record<string, unknown>> {
    const { text } = await this.#run("step", args);
    return args.format === "json" ? JSON.parse(text) : text;
  }

  /** Calls an export of apps/headless/dev/<module>.ts in the engine */
  // deno-lint-ignore no-explicit-any -- each dev function's own JSON result
  async dev(module: string, fn: string, ...args: unknown[]): Promise<any> {
    return JSON.parse((await this.#run("dev", { module, fn, args })).text);
  }

  /**
   * Runs fn(load, arg) in the engine. fn is sent as its source, so it can't
   * close over the script's variables; arg and the result are JSON.
   * load(path) imports an engine module by its path from the repository root.
   * A write by the guard's rule, whatever fn does (apps/headless/dev/guard.ts).
   */
  eval(
    // deno-lint-ignore no-explicit-any -- the engine's own modules and values
    fn: (load: (path: string) => Promise<any>, arg: any) => unknown,
    arg?: unknown,
    // deno-lint-ignore no-explicit-any
  ): Promise<any> {
    return this.#eval("eval", fn, arg);
  }

  /**
   * eval where the server runs. With the server in a Worker, eval's page holds
   * no server state (src/server/), and this runs fn in the Worker.
   */
  serverEval(
    // deno-lint-ignore no-explicit-any -- the engine's own modules and values
    fn: (load: (path: string) => Promise<any>, arg: any) => unknown,
    arg?: unknown,
    // deno-lint-ignore no-explicit-any
  ): Promise<any> {
    return this.#eval("serverEval", fn, arg);
  }

  // deno-lint-ignore no-explicit-any
  async #eval(op: string, fn: unknown, arg: unknown): Promise<any> {
    // left out, not null, so that a default parameter of fn's applies
    const sent = arg === undefined ?
      { source: String(fn) } :
      { source: String(fn), arg };
    return JSON.parse((await this.#run(op, sent)).text);
  }

  /**
   * Browser only: writes a PNG of the view and overlay and resolves with its
   * path. A relative name goes under tools/dev/out/.
   */
  async shot(file: string): Promise<string> {
    return (await this.#run("shot", { file })).text;
  }

  /** Browser only: the size and mean luminance (0 to 255) of a shot */
  async stats(
    file: string,
  ): Promise<{ width: number; height: number; luminance: number }> {
    return JSON.parse((await this.#run("stats", { file })).text);
  }

  /** The log's position now, for log(since) */
  async mark(): Promise<number> {
    return (await this.#log(Number.MAX_SAFE_INTEGER)).next;
  }

  /** The log from a mark on (all of it by default) */
  async log(since = 0): Promise<DevLogEntry[]> {
    return (await this.#log(since)).entries;
  }

  async #log(since: number): Promise<DevLog> {
    return JSON.parse((await this.#run("log", { since })).text);
  }

  /** Ends the child and removes its folder. Safe to call twice. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      // not queued: a request that hangs must not keep the child alive
      if (this.#ended === null) {
        await this.#send({ id: this.#next_id++, op: "close", args: [] })
          .catch(() => {});
      }
      await this.#stdin.close().catch(() => {});
      const timer = setTimeout(() => this.#kill(), CLOSE_TIMEOUT);
      try {
        await this.#done;
      } finally {
        clearTimeout(timer);
        if (this.#dir !== null) {
          await Deno.remove(this.#dir, { recursive: true });
        }
      }
    })();
    return this.#closing;
  }

  /** close, for `await using` */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

/** Starts a session: its process, then the engine on the chosen content */
export async function dev_open(
  options: DevOpenOptions = {},
): Promise<DevSession> {
  return (await dev_open_with(options)).session;
}

/** dev_open, with what open answered */
export async function dev_open_with(
  options: DevOpenOptions = {},
): Promise<{ session: DevSession; opened: DevOpened }> {
  const { timeout = DEFAULT_TIMEOUT, root: asked, signal, ...sent } = options;
  signal?.throwIfAborted();
  const name = sent.backend ?? "headless";
  // Before the folder exists: an unknown backend must not leave one behind.
  const backend = require_backend(name);
  const root = await dev_root(asked);
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-" });
  let session: DevSession;
  try {
    session = spawn(backend(dir, root), root, dir, timeout);
  } catch (err) {
    await Deno.remove(dir, { recursive: true });
    throw err;
  }

  const kill = () => session.kill();
  signal?.addEventListener("abort", kill);
  try {
    const opened = await session.request("open", sent) as {
      protocol?: unknown;
    } | null;
    // a checkout from before the dev children spoke this one
    if (opened?.protocol !== SESSION_PROTOCOL) {
      throw new Error(
        "open: the session's checkout speaks an older protocol: merge " +
          "origin/dev into it",
      );
    }
    return { session, opened: opened as DevOpened };
  } catch (err) {
    await session.close();
    throw err;
  } finally {
    signal?.removeEventListener("abort", kill);
  }
}

/**
 * Starts a play session: a PLAY_BACKENDS child, then open with the content,
 * and resolves with the session and open's result, for the caller to check.
 */
export function play_open(
  content: unknown,
  options: {
    backend?: string;
    profile?: PlayProfile;
    timeout?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ session: DevSession; opened: unknown }> {
  const { backend = "headless", profile = "play", ...rest } = options;
  return play_spawn(play_backend(backend, REPO_ROOT, profile), content, rest);
}

/**
 * play_open on a command of the caller's (a test's stand-in child). An abort
 * kills the child, and open then fails.
 */
export async function play_spawn(
  command: Spawn,
  content: unknown,
  options: { timeout?: number; signal?: AbortSignal } = {},
): Promise<{ session: DevSession; opened: unknown }> {
  const { timeout = PLAY_TIMEOUT, signal } = options;
  signal?.throwIfAborted();
  const session = spawn(command, REPO_ROOT, null, timeout);
  const kill = () => session.kill();
  signal?.addEventListener("abort", kill);
  try {
    return { session, opened: await session.request("open", content) };
  } catch (err) {
    // A child that died: the first line, without its stderr's stack traces
    const ended = session.ended;
    await session.close();
    throw ended !== null ? new Error(ended.split("\n")[0]) : err;
  } finally {
    signal?.removeEventListener("abort", kill);
  }
}

// Starts a backend's child, run from root
function spawn(
  { command, args }: Spawn,
  root: URL,
  dir: string | null,
  timeout: number,
): DevSession {
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(command, {
      args,
      cwd: fileURLToPath(root),
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (err) {
    if (
      err instanceof Deno.errors.PermissionDenied ||
      err instanceof Deno.errors.NotCapable
    ) {
      throw new Error(
        "open: this server may not start " + command +
          ": it needs --allow-run=" + command + ", and " + command +
          " on PATH",
        { cause: err },
      );
    }
    throw err;
  }
  return new DevSession(child, dir, timeout);
}
