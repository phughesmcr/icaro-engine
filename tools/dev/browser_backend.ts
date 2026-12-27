/// <reference lib="dom" />
/**
 * The browser backend's child (apps/headless/mcp/sessions.ts): the game in a Playwright Chromium
 * with a fresh profile, served by a Vite dev server on 127.0.0.1, in lockstep,
 * answering the session protocol on its pipes. Engine modules are imported
 * from that server (/src/...), which gives the running game's own instances.
 * Runs under Deno. Web-only: no C counterpart.
 *
 *   browser_backend.ts <the session's temporary folder>
 *
 * Importing it runs nothing and needs no Playwright: tools/browser/lib.ts is
 * loaded only by open.
 */

import { Buffer } from "node:buffer";
import { Console } from "node:console";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  CDPSession,
  Page,
} from "playwright";

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { comGameDirIsValid } from "../../src/platform/sys.ts";
import { Dev_Checkout } from "./checkout.ts";
import { Dev_DecodePng } from "./diff.ts";
import { Dev_SessionOps } from "./session_ops.ts";
import type { RendererName, StopServer } from "../browser/lib.ts";
import type { AgentAction } from "../../apps/headless/agent/types.ts";
import {
  type DevLogEntry,
  type DevOpened,
  type DevRequest,
  type DevResult,
  type DevStep,
  SESSION_PROTOCOL,
} from "../../apps/headless/mcp/sessions.ts";
import { dev_call_check } from "../../apps/headless/mcp/dev_calls.ts";
import {
  agent_mcp_content_names,
  MISSION_PACK_FLAGS,
} from "../../apps/headless/mcp/content.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SHOT_DIR = join(ROOT, "tools", "dev", "out");

const OPEN_TIMEOUT = 90_000;
const CLOSE_TIMEOUT = 3_000;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const BASES = ["id1", "rerelease", "librequake", "icaro"] as const;
const RENDERERS = ["webgpu", "webgl"] as const satisfies RendererName[];
// marks a console.debug line as one of the engine console's
const CONSOLE_MARK = "\u0001icaro-console ";

// OPTIONS

/**
 * The origin of an ICARO_URL, which must name this machine: the dev tools
 * write engine state, and only ever on the developer's own server.
 */
export function Dev_LoopbackOrigin(url: string): string {
  const parsed = new URL(url);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    LOOPBACK_HOSTS.includes(parsed.hostname) === false
  ) {
    throw new Error(
      "ICARO_URL: the browser backend only opens a server on this machine (" +
        LOOPBACK_HOSTS.join(", ") + "), not " + parsed.origin,
    );
  }
  return parsed.origin;
}

/** What the page plays */
export interface DevContent {
  base: typeof BASES[number];
  /** the game directory, or null for none */
  game: string | null;
}

/**
 * A base and game directory as the page's URL takes them: one of BASES, and at
 * most one directory (a name or a list), null for none. Errors start with who.
 */
export function Dev_ContentOptions(
  base: unknown = "librequake",
  game?: unknown,
  who = "open",
): DevContent {
  const known = BASES.find((name) => name === base);
  if (known === undefined) {
    throw new Error(
      who + ": base is one of " + BASES.join(", ") + ", not " +
        JSON.stringify(base),
    );
  }
  const games: unknown[] = game === undefined ?
    [] :
    Array.isArray(game) ?
    game :
    [game];
  if (games.length > 1) {
    throw new Error(who + ": the browser takes one game directory (?game=)");
  }
  if (games.length === 0) return { base: known, game: null };
  const [name] = games;
  if (comGameDirIsValid(name) === false) {
    throw new Error(who + ": bad game directory " + JSON.stringify(name));
  }
  return { base: known, game: name };
}

/** Whether n is a viewport's width or height */
function is_side(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 8192;
}

/** DevOpenOptions checked for the browser, null where not asked for */
export interface DevBrowserOptions extends DevContent {
  renderer: RendererName | null;
  size: [width: number, height: number];
  ref: string | null;
  checkout: string | null;
  headed: boolean;
}

/** Checks open's options (sessions.ts DevOpenOptions) for the browser. */
export function Dev_BrowserOptions(
  options: Record<string, unknown>,
): DevBrowserOptions {
  const {
    backend: _backend,
    base = "librequake",
    game,
    args = [],
    renderer = null,
    size = [1280, 720],
    ref = null,
    checkout = null,
    headed = false,
    ...unknown
  } = options;
  if (Object.keys(unknown).length > 0) {
    throw new Error(
      "open: the browser backend has no option " +
        Object.keys(unknown).join(", "),
    );
  }
  const content = Dev_ContentOptions(base, game);
  // the page takes its command line from the URL, which has no room for any
  // more (and gets none for these tools)
  if (Array.isArray(args) === false || args.length > 0) {
    throw new Error("open: the browser backend takes no engine args");
  }
  const drawn = RENDERERS.find((name) => name === renderer) ?? null;
  if (renderer !== null && drawn === null) {
    throw new Error(
      "open: renderer is one of " + RENDERERS.join(", ") + ", not " +
        JSON.stringify(renderer),
    );
  }
  const sides: unknown[] = Array.isArray(size) ? size : [];
  const [width, height] = sides;
  if (
    sides.length !== 2 || is_side(width) === false || is_side(height) === false
  ) {
    throw new Error("open: size is [width, height] in pixels");
  }
  if (ref !== null && typeof ref !== "string") {
    throw new Error("bad ref " + JSON.stringify(ref));
  }
  if (ref !== null && checkout !== null) {
    throw new Error("open: give ref or checkout, not both");
  }
  if (
    checkout !== null &&
    (typeof checkout !== "string" || isAbsolute(checkout) === false)
  ) {
    throw new Error("open: checkout is an absolute path");
  }
  if (typeof headed !== "boolean") {
    throw new Error("open: headed is true or false");
  }
  return {
    ...content,
    renderer: drawn,
    size: [width, height],
    ref,
    checkout,
    headed,
  };
}

/**
 * What the server must have for a base and game directory: of each list, one
 * file. A game directory needs no pak0.pak (virtual_fs.ts gameDirPathExists).
 */
export function Dev_ContentFiles(
  base: DevContent["base"],
  game: string | null,
): string[][] {
  // url_config.ts urlCfgBaseDirs: id's data is static/ itself, and Icaro's
  // base is its own game directory, static/icaro/icaro
  const basedir = base === "id1" ? "static" : "static/" + base;
  const id1dir = base === "id1" ?
    "static" :
    basedir + (base === "icaro" ? "/icaro" : "/id1");
  const needed = [[id1dir + "/pak0.pak"]];
  if (game !== null) {
    const dir = basedir + "/" + game + "/";
    needed.push([
      dir + "pak0.pak",
      dir + "icaro-files.json",
      dir + "progs.dat",
    ]);
  }
  return needed;
}

/** Throws unless the page's search path has the base's pak and the game. */
export function Dev_CheckMounted(
  mounted: string[],
  base: DevContent["base"],
  game: string | null,
): void {
  // any case: url_config.ts matches the mission packs' names so
  const paths = mounted.map((path) => path.toLowerCase());
  for (const files of Dev_ContentFiles(base, game)) {
    const file = files[0].toLowerCase();
    const dir = file.slice(0, file.lastIndexOf("/"));
    // the game directory mounts with or without a pak
    const found = files.length === 1 ?
      paths.includes(file) :
      paths.some((path) => path === dir || path.startsWith(dir + "/"));
    if (found === false) {
      throw new Error(
        "open: the page did not mount " + (files.length === 1 ? file : dir) +
          " (it has " + mounted.join(", ") + ")",
      );
    }
  }
}

/**
 * Throws unless the server at origin has the content. Looked for before the
 * page opens, so that the launcher never offers to download a pak.
 */
export async function Dev_RequirePaks(
  origin: string,
  base: DevContent["base"],
  game: string | null,
  who = "open",
): Promise<void> {
  for (const files of Dev_ContentFiles(base, game)) {
    let found = false;
    for (let i = 0; i < files.length && found === false; i++) {
      const url = origin + "/" + files[i];
      found = (await fetch(url, { method: "HEAD" })).ok;
    }
    if (found === false) {
      throw new Error(
        who + ": the server has no " + files.join(" or ") + " (data folder " +
          DataDir_Get() + ")",
      );
    }
  }
}

/**
 * Whether a page's request or WebSocket would leave this machine: an http,
 * https, ws or wss URL whose host isn't a loopback name. Other schemes (data:,
 * blob:) fetch nothing from the network.
 */
export function Dev_OffLoopback(url: string | URL): boolean {
  const parsed = url instanceof URL ? url : new URL(url);
  return ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol) &&
    LOOPBACK_HOSTS.includes(parsed.hostname) === false;
}

/**
 * Refuses a context's HTTP and WebSocket traffic off this machine: the engine
 * a dev session drives may write its state, so it never meets a public room
 * (its lobby and signalling are WebSockets, and WebRTC needs them to open a
 * room). Playwright's routes catch the pages' requests and WebSockets and
 * their Workers' requests, not a Worker's WebSocket, so the context also
 * goes through Dev_OffLoopbackProxy. A refused request fails as blocked by
 * the client, and the log says so (watch's requestfailed).
 */
export async function Dev_BlockOffLoopback(
  context: BrowserContext,
): Promise<void> {
  await context.route(
    (url) => Dev_OffLoopback(url),
    (route) => route.abort("blockedbyclient"),
  );
  await context.routeWebSocket(
    (url) => Dev_OffLoopback(url),
    (ws) => ws.close({ code: 1008, reason: "off this machine" }),
  );
}

// A proxy on this machine that closes every connection it takes, started by
// the first Dev_OffLoopbackProxy
let refuser: Deno.TcpListener | null = null;

/**
 * newContext's proxy for a dev session: everything but the loopback names
 * goes to a proxy that closes the connection, so a request or WebSocket that
 * the routes don't see (a Worker's WebSocket) fails too, and so does one to an
 * address that no name resolves. <-loopback> first drops Chromium's own
 * bypass rules, which also let link-local addresses past the proxy.
 */
export function Dev_OffLoopbackProxy(): NonNullable<
  BrowserContextOptions["proxy"]
> {
  if (refuser === null) {
    const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    refuser = listener;
    (async () => {
      for await (const conn of listener) conn.close();
    })().catch(() => {}); // ends when the listener closes
  }
  return {
    server: "http://127.0.0.1:" + refuser.addr.port,
    bypass: ["<-loopback>", ...LOOPBACK_HOSTS].join(","),
  };
}

/**
 * Where shot writes: a relative name goes under tools/dev/out/, which git
 * ignores (a picture of registered content must never be committed), and may
 * not leave it. An absolute path is the script's own choice.
 */
export function Dev_ShotPath(file: unknown): string {
  if (typeof file !== "string" || /\.png$/i.test(file) === false) {
    throw new Error("shot: a .png file name, not " + JSON.stringify(file));
  }
  if (isAbsolute(file) === true) return resolve(file);
  const path = resolve(SHOT_DIR, file);
  if (path.startsWith(SHOT_DIR + sep) === false) {
    throw new Error("shot: " + file + " leaves tools/dev/out/");
  }
  return path;
}

// THE SESSION

// Playwright, which only open needs, comes with it
type BrowserLib = typeof import("../browser/lib.ts");

const log: DevLogEntry[] = [];
let browser: Browser | null = null;
let page: Page | null = null;
let stop_server: StopServer | null = null;
// whether the tree being served has apps/headless/dev/view.ts: a ref from before it
// still gets shot, with no freeze
let has_view = false;
let closing = false;
let level = ""; // the content's start map, start's default

// The session's page, for the ops: run() refuses them before open
function session_page(): Page {
  if (page === null) throw new Error("open the session first");
  return page;
}

function record(kind: string, text: string): void {
  for (const line of text.split("\n")) {
    const trimmed = line.trimEnd();
    if (trimmed !== "") log.push({ seq: log.length, kind, text: trimmed });
  }
}

function watch(target: Page, lib: BrowserLib): void {
  target.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (text.startsWith(CONSOLE_MARK) === true) {
      record("console", text.slice(CONSOLE_MARK.length));
    } else if (type === "error" || type === "assert" || type === "trace") {
      // the response listener below judges a failed load, by its status
      if (/^Failed to load resource/.test(text) === false) {
        record("error", text);
      }
    } else if (type === "warning") {
      record(lib.isGpuWarning(text) === true ? "gpu" : "warn", text);
    } else {
      record("console", text);
    }
  });
  target.on("pageerror", (err) => {
    record("error", "uncaught: " + (err.stack ?? err.message));
  });
  target.on("crash", () => record("error", "the page crashed"));
  target.on("response", (response) => {
    const status = response.status();
    if (
      status >= 400 &&
      (status === 404 && lib.allowed404(response.url())) === false
    ) {
      record("http", "HTTP " + status + ": " + response.url());
    }
  });
  target.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    // a media element cancels and reissues its own loads as it buffers
    if (
      closing === true ||
      (failure === "net::ERR_ABORTED" && request.resourceType() === "media")
    ) return;
    record("http", "request failed: " + request.url() + " " + failure);
  });
}

// Brings the log up to date: a round trip, so that the console events sent
// before it have arrived, and the WebGPU errors the in-page probe holds
async function flush(): Promise<void> {
  const errors = await session_page().evaluate(() => {
    const list = window.__smokeGpuErrors ?? [];
    window.__smokeGpuErrors = [];
    return list;
  });
  for (const error of errors) record("gpu", error);
}

// Once the game is up: the session's operations, in the page (session_ops.ts),
// and lockstep. The console's lines come back as console.debug lines the
// backend knows.
async function setup(target: Page): Promise<void> {
  await target.evaluate(
    `(async (mark) => {
      const src = new URL(globalThis.__icaroDevSrc, location.origin).href;
      await (${Dev_SessionOps})(
        src,
        src.slice(0, -"src/".length),
        (line) => console.debug(mark + line),
      );
      globalThis.__icaroDev.attach();
    })(${JSON.stringify(CONSOLE_MARK)})`,
  );
}

/** Starts Vite on ref (exported into dir), checkout or else this tree, with
 * data as its game data folder (null: LibreQuake alone). Returns the served
 * tree's path, and the library that serves it. */
async function serve(
  { ref, checkout }: Pick<DevBrowserOptions, "ref" | "checkout">,
  dir: string,
  data: string | null,
): Promise<{ root: string; lib: BrowserLib }> {
  let root = ROOT;
  if (ref !== null) {
    root = join(dir, "checkout");
    await Dev_Checkout(ref, root);
  } else if (checkout !== null) {
    root = checkout;
  }
  // Vite compares real paths (macOS's temporary folder is behind a link)
  root = realpathSync(root) + sep;

  const lib = await import("../browser/lib.ts");
  await lib.startServer({
    root,
    data,
    started: (stop) => stop_server = stop,
  });
  return { root, lib };
}

async function open(
  options: Record<string, unknown>,
  dir: string,
): Promise<void> {
  if (browser !== null) throw new Error("open: the engine is already running");
  const opts = Dev_BrowserOptions(options);
  const external = process.env.ICARO_URL;
  if (external !== undefined) {
    Dev_LoopbackOrigin(external); // before anything is fetched
    if (opts.ref !== null || opts.checkout !== null) {
      throw new Error("open: ref and checkout can't be used with ICARO_URL");
    }
  }

  const { root, lib } = await serve(opts, dir, DataDir_Get());
  has_view = existsSync(join(root, "apps/headless/dev/view.ts"));

  await Dev_RequirePaks(lib.ORIGIN, opts.base, opts.game);

  browser = await lib.launchBrowser({
    headless: opts.headed === false && process.env.HEADED !== "1",
    extraArgs: ["--mute-audio"],
  });
  const [width, height] = opts.size;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    proxy: Dev_OffLoopbackProxy(),
  });
  await Dev_BlockOffLoopback(context);
  await context.addInitScript(lib.gpuErrorProbe);
  await context.addInitScript(lib.devSrcProbe, lib.devSrcUrl(root));
  const game_page = await context.newPage();
  page = game_page;
  watch(game_page, lib);

  // The server runs in the agent's Worker with the dev functions added: the
  // page asks for the agent's entry, which this swaps for the dev one. An
  // older checkout (ref) has no dev entry and keeps its server on the page,
  // where its dev functions read it.
  const worker = existsSync(
    join(root, "apps/headless/dev/server_worker_entry.ts"),
  );
  if (worker === true) {
    await context.addInitScript(() => {
      const Native = window.Worker;
      window.Worker = class extends Native {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(
            String(url).replace(
              "headless/agent/server_worker_entry",
              "headless/dev/server_worker_entry",
            ),
            options,
          );
        }
      };
    });
  }
  const query = new URLSearchParams({
    base: opts.base,
    sw: "off",
    ...(worker === true ?
      { serverworker: "1", agent: "realtime" } :
      { serverworker: "0" }),
  });
  if (opts.game !== null) query.set("game", opts.game);
  if (opts.renderer !== null) query.set("renderer", opts.renderer);

  const fatal = Promise.withResolvers<never>();
  fatal.promise.catch(() => {});
  game_page.on("console", (msg) => {
    if (msg.text().startsWith("Icaro Engine Fatal Error") === true) {
      fatal.reject(new Error("open: " + msg.text()));
    }
  });
  const ready = (async () => {
    await lib.openGame(game_page, String(query), OPEN_TIMEOUT);
    if (new URL(game_page.url()).origin !== lib.ORIGIN) {
      throw new Error("open: the server sent the page to " + game_page.url());
    }
    await lib.waitForEngine(game_page, OPEN_TIMEOUT);
  })();
  await Promise.race([ready, fatal.promise]);

  // a silent fallback would make a two-renderer check mean nothing
  const renderer = await lib.backendOf(game_page);
  if (opts.renderer !== null && renderer !== opts.renderer) {
    throw new Error(
      "open: asked for " + opts.renderer + ", the page renders with " +
        renderer,
    );
  }
  const mounted = await game_page.evaluate(async () => {
    const pak: typeof import("../../src/fs/game_files.ts") = await import(
      window.__icaroDevSrc + "fs/game_files.ts"
    );
    return pak.comMounts().searchpath.map((p) =>
      p.path ?? p.pack?.filename ?? ""
    );
  });
  Dev_CheckMounted(mounted, opts.base, opts.game);
  const game = opts.game === null ?
    [] :
    MISSION_PACK_FLAGS.includes("-" + opts.game) ?
    ["-" + opts.game] :
    ["-game", opts.game];
  level = agent_mcp_content_names({ base: opts.base, argv: game, gamedirs: [] })
    .level;

  await setup(game_page);
}

// OPS

/** An op's one argument, as it came down the pipe */
type OpArgs = Record<string, unknown>;

// A field that is a number, or left out: null counts as left out, as it does
// in the headless child. JSON sends NaN and Infinity as null, so they are left
// out too, without a word.
function number_arg(op: string, a: OpArgs, name: string): number | undefined {
  const value = a[name] ?? undefined;
  if (value === undefined || typeof value === "number") return value;
  throw new Error(op + ": " + name + " is a number");
}

function view_args(op: string, a: OpArgs): Pick<DevStep, "ents" | "map"> {
  return {
    ents: number_arg(op, a, "ents"),
    map: typeof a.map === "boolean" ? a.map : number_arg(op, a, "map"),
  };
}

/**
 * step's arguments, with each field's type checked: the agent API leaves out a
 * look or an impulse of another type without a word. The range of tics is
 * session_ops.ts's to check, and the buttons' names the agent API's.
 */
export function Dev_StepArgs(a: OpArgs): DevStep {
  const { buttons, format } = a;
  const hold = a.hold ?? undefined;
  const named = Array.isArray(buttons) &&
      buttons.every((name): name is string => typeof name === "string") ?
    buttons :
    null;
  if (
    buttons !== undefined && buttons !== null && typeof buttons !== "string" &&
    named === null
  ) {
    throw new Error("step: buttons is a string or a list of them");
  }
  if (hold !== undefined && typeof hold !== "boolean") {
    throw new Error("step: hold is true or false");
  }
  if (format !== undefined && format !== "text" && format !== "json") {
    throw new Error("step: format is text or json");
  }
  if (a.tics === null) throw new Error("step: tics is a number");
  return {
    tics: number_arg("step", a, "tics"),
    buttons: typeof buttons === "string" || buttons === undefined ?
      buttons :
      named,
    yaw: number_arg("step", a, "yaw"),
    pitch: number_arg("step", a, "pitch"),
    face: number_arg("step", a, "face"),
    impulse: number_arg("step", a, "impulse"),
    hold,
    format,
    ...view_args("step", a),
  };
}

/** observe's arguments, checked as Dev_StepArgs checks step's */
export function Dev_ObserveArgs(
  a: OpArgs,
): Pick<DevStep, "ents" | "map"> & { since?: number } {
  const { since } = a;
  if (
    since !== undefined &&
    (typeof since !== "number" || Number.isInteger(since) === false ||
      since < 0)
  ) {
    throw new Error("observe: since is a whole number from 0");
  }
  return { ...view_args("observe", a), since };
}

async function map(name: unknown): Promise<void> {
  await flush();
  const from = log.length;
  const state = await session_page().evaluate(
    (name) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops.map(name);
    },
    name,
  );
  if (state === "missing") throw new Error('map: no map "' + name + '"');
  if (state !== "ok") {
    await flush();
    throw new Error(
      'map: "' + name + '" did not start\n' +
        log.slice(from).map((entry) => entry.text).join("\n"),
    );
  }
}

// A dev or eval call's result, as the page made its JSON
async function dev(
  { module, fn, args = [] }: { module?: unknown; fn?: unknown; args?: unknown },
): Promise<string> {
  if (Array.isArray(args) === false) throw new Error("dev: args is a list");
  return await session_page().evaluate(
    ({ module, fn, rest }) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops.dev(module, fn, rest);
    },
    { module, fn, rest: args },
  );
}

async function evaluate(
  op: "eval" | "serverEval",
  a: OpArgs,
): Promise<string> {
  return await session_page().evaluate(
    ({ op, source, rest }) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops[op](source, rest);
    },
    { op, source: a.source, rest: "arg" in a ? [a.arg] : [] },
  );
}

async function step(a: OpArgs): Promise<string> {
  const {
    tics = 1,
    format,
    ents,
    map,
    buttons,
    yaw,
    pitch,
    face,
    impulse,
    hold,
  } = Dev_StepArgs(a);
  // Playwright sends an undefined field as one that is there, so they go
  const action: AgentAction = {
    ...(buttons !== undefined ? { buttons } : {}),
    ...(yaw !== undefined ? { yaw } : {}),
    ...(pitch !== undefined ? { pitch } : {}),
    ...(face !== undefined ? { face } : {}),
    ...(impulse !== undefined ? { impulse } : {}),
    ...(hold !== undefined ? { hold } : {}),
  };
  const result = await session_page().evaluate(
    ({ action, tics, opts }) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops.step(action, tics, opts);
    },
    { action, tics, opts: { format, ents, map } },
  );
  report = { ...result.data };
  return result.text;
}

// The text's facts as fields, of the op running (session_child.ts
// SessionResult.data), or null
let report: DevResult["data"] | null = null;

// Draws the screen as it stands now, without a tic, through view.ts so that a
// freeze holds. Lockstep's tics run in one task, so a level's pipeline warm-up
// (warmup.ts), which holds the loading plaque over the view, may not have
// ended yet. A plaque left up without a warm-up (one that never started)
// still hides the view, and lockstep's clock never reaches the engine's minute
// that drops it, so that wait gives up after 5 s and shoots the plaque.
async function redraw(has_view: boolean): Promise<void> {
  const src = window.__icaroDevSrc;
  const warmup: typeof import("../../src/render/warmup.ts") = await import(
    src + "render/warmup.ts"
  );
  const { scrState }: typeof import("../../src/ui/screen_state.ts") =
    await import(src + "ui/screen_state.ts");
  const deadline = performance.now() + 5000;
  while (
    warmup.rWarmupPending() === true ||
    (scrState.scrDisabledForLoading === true &&
      performance.now() < deadline)
  ) {
    await new Promise((done) => setTimeout(done, 20));
  }
  await new Promise((done) => requestAnimationFrame(done));
  if (has_view === true) {
    const view: typeof import("../../apps/headless/dev/view.ts") = await import(
      src + "../apps/headless/dev/view.ts"
    );
    view.draw();
  } else {
    const screen: typeof import("../../src/ui/screen/screen.ts") = await import(
      src + "ui/screen/screen.ts"
    );
    screen.scrUpdateScreen();
  }
}

// Chromium's own capture, which scales the picture (Playwright's has no scale)
let cdp: CDPSession | null = null;

// PNG of the page: the game's view and its 2D overlay, scaled by scale (0 to 1)
async function capture(scale = 1): Promise<Buffer> {
  const page = session_page();
  await page.evaluate(redraw, has_view);
  if (scale === 1) return await page.screenshot({ type: "png" });
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("the page has no fixed size");
  const { width, height } = viewport;
  cdp ??= await page.context().newCDPSession(page);
  const { data } = await cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: { x: 0, y: 0, width, height, scale },
  });
  return Buffer.from(data, "base64");
}

// PNG of the page, written to file
async function shot(file: unknown): Promise<string> {
  const path = Dev_ShotPath(file);
  const png = await capture();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, png);
  return path;
}

// Size and mean luminance (0 to 255, Rec. 709 weights) of a PNG
async function png_stats(
  png: Uint8Array,
): Promise<{ width: number; height: number; luminance: number }> {
  const { width, height, rgb } = await Dev_DecodePng(png);
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    sum += 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
  }
  return { width, height, luminance: sum / (width * height) };
}

// stats of a picture shot wrote
async function stats(file: unknown): ReturnType<typeof png_stats> {
  return await png_stats(await readFile(Dev_ShotPath(file)));
}

// a write since the last map: the results' hash is then no replay's
let written = false;

// The play ops a browser session doesn't have: their macros run on the
// headless engine (session_child.ts)
const HEADLESS_ONLY = ["goto", "use", "turn_to", "attack", "key", "menu"];

// The headless child's truth needs its server's state; a browser session has
// only what the page shows
function no_truth(op: string, a: OpArgs): void {
  if (a.truth !== undefined && a.truth !== false) {
    throw new Error(op + ": truth needs a headless session");
  }
}

// play's observe: no tic, and the events stay unread
async function observe(a: OpArgs): Promise<string> {
  const { ents, map, since } = Dev_ObserveArgs(a);
  const result = await session_page().evaluate(
    (opts) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops.observe(opts);
    },
    { ents, map, since },
  );
  report = { ...result.data };
  return result.text;
}

// play's start: a new game on a map, from the console, and its observation.
// A browser session runs no seeded game.
async function start(a: OpArgs): Promise<string> {
  no_truth("start", a);
  if (a.seed !== undefined) {
    throw new Error("start: seed needs a headless session");
  }
  const skill = a.skill ?? 1;
  if (
    typeof skill !== "number" || Number.isInteger(skill) === false ||
    skill < 0 || skill > 3
  ) {
    throw new Error("start: skill is 0, 1, 2 or 3");
  }
  await session_page().evaluate(
    (text) => {
      const ops = globalThis.__icaroDev;
      if (ops === undefined) throw new Error("the page has reloaded");
      return ops.cmd(text);
    },
    "skill " + skill,
  );
  await map(a.map ?? level);
  written = false;
  return await step({ tics: 0 });
}

// The scale a screenshot has when asked for none, and the most its PNG may
// weigh (the reply carries it in base64, a third larger)
const SCREENSHOT_SCALE = 0.5;
const SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;

// The image the last op made, base64, for run to send beside its text
let image: string | null = null;

// A PNG of the view at a scale (default 0.5), answered as an image beside its
// size and luminance. With a file name (a .png, no folders) it is also written
// new to tools/dev/out/, and the answer has its path in the checkout.
async function screenshot(a: OpArgs): Promise<string> {
  const { file, scale = SCREENSHOT_SCALE } = a;
  if (
    file !== undefined && (
      typeof file !== "string" ||
      /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.png$/.test(file) === false
    )
  ) {
    throw new Error("screenshot: file is a .png name, without folders");
  }
  if (typeof scale !== "number" || !(scale >= 0.1 && scale <= 1)) {
    throw new Error("screenshot: scale is a number from 0.1 to 1");
  }
  const png = await capture(scale);
  if (png.length > SCREENSHOT_MAX_BYTES) {
    throw new Error(
      "screenshot: the picture is " + png.length + " bytes, over " +
        SCREENSHOT_MAX_BYTES + ": lower scale",
    );
  }
  let path: string | undefined;
  if (file !== undefined) {
    path = Dev_ShotPath(file);
    await mkdir(dirname(path), { recursive: true });
    // wx: never over a file there, nor through a link there
    await writeFile(path, png, { flag: "wx" }).catch((err) => {
      if (err?.code !== "EEXIST") throw err;
      throw new Error(
        "screenshot: tools/dev/out/" + file + " is there: pick another name",
      );
    });
  }
  image = png.toString("base64");
  return JSON.stringify({
    ...(path !== undefined ?
      { path: relative(ROOT, path).replaceAll(sep, "/") } :
      {}),
    ...await png_stats(png),
  });
}

// The ops, each with one object, and the text each answers
async function op_text(op: string, a: OpArgs): Promise<string> {
  switch (op) {
    case "map":
      await map(a.name);
      written = false;
      return "ok";
    case "cmd":
      return await session_page().evaluate(
        (text) => {
          const ops = globalThis.__icaroDev;
          if (ops === undefined) throw new Error("the page has reloaded");
          return ops.cmd(text);
        },
        a.text,
      );
    case "start":
      return await start(a);
    case "step":
      no_truth("step", a);
      return await step(a);
    case "observe":
      no_truth("observe", a);
      return await observe(a);
    case "dev":
      written = true;
      return await dev(a);
    // agent-mcp's: only what the table lists (mcp/dev_calls.ts), and a
    // write asks devCheckWrite first, where the server runs
    case "dev_read":
      return await dev(dev_call_check("read", a));
    case "dev_write": {
      const call = dev_call_check("write", a);
      await dev({
        module: "guard",
        fn: "devCheckWrite",
        args: ["dev_write " + call.module + " " + call.fn],
      });
      written = true;
      return await dev(call);
    }
    case "screenshot":
      return await screenshot(a);
    case "eval":
    case "serverEval":
      written = true;
      return await evaluate(op, a);
    case "shot":
      return await shot(a.file);
    case "log": {
      await flush();
      const since = a.since ?? 0;
      if (
        typeof since !== "number" || Number.isInteger(since) === false ||
        since < 0
      ) {
        throw new Error("log: since is a whole number from 0");
      }
      return JSON.stringify({ next: log.length, entries: log.slice(since) });
    }
    default:
      if (HEADLESS_ONLY.includes(op) === true) {
        throw new Error(op + ": headless sessions only");
      }
      throw new Error("unknown op " + JSON.stringify(op));
  }
}

function is_object(value: unknown): value is OpArgs {
  return typeof value === "object" && value !== null &&
    Array.isArray(value) === false;
}

// An op's result (sessions.ts DevResult), with the page's tics and hash
async function run(
  op: string,
  args: unknown[],
  dir: string,
): Promise<DevOpened | DevResult & { image?: string }> {
  if (op !== "open" && page === null) {
    throw new Error(op + ": open the session first");
  }
  const a = args[0] ?? {};
  if (is_object(a) === false) {
    throw new Error(op + ": the arguments are one object");
  }
  if (op === "open") {
    await open(a, dir);
    return {
      protocol: SESSION_PROTOCOL,
      profile: "dev",
      next: log.length,
      level,
    };
  }
  // reads the file, so it outlives a reloaded page
  if (op === "stats") {
    return { text: JSON.stringify(await stats(a.file)), tic: 0, hash: "" };
  }
  const alive = await session_page().evaluate(() => {
    const ops = globalThis.__icaroDev;
    if (ops === undefined) return false;
    ops.hook();
    ops.cancel(false);
    return true;
  });
  if (alive === false) {
    throw new Error(op + ": the page has reloaded; open a new session");
  }
  report = null;
  image = null;
  const text = await op_text(op, a);
  const stamp = await session_page().evaluate(() => {
    const ops = globalThis.__icaroDev;
    if (ops === undefined) throw new Error("the page has reloaded");
    return ops.stamp();
  });
  return {
    text,
    ...(report !== null ? { data: report } : {}),
    ...(image !== null ? { image } : {}),
    ...stamp,
    ...(written === true ? { written } : {}),
  };
}

// THE PROTOCOL

// Playwright's errors carry its call's name and the page's stack: keep what
// the engine said, as the headless child's replies do
function message(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.message
    .replace(/^page\.\w+: (Error: )?/, "")
    .replace(/\n\s+at [\s\S]*$/, "");
}

function reply(
  id: number,
  body: { ok: true; result: unknown } | { ok: false; error: string },
): Promise<void> {
  return new Promise((done) => {
    process.stdout.write(
      JSON.stringify({ id, ...body }) + "\n",
      () => done(),
    );
  });
}

// Ends Vite and Chromium, in less than the parent waits before killing this
// process, which would leave Vite running
async function shutdown(id?: number): Promise<void> {
  if (closing === true) return;
  closing = true;
  const ended = Promise.allSettled([browser?.close(), stop_server?.()]);
  await Promise.race([
    ended,
    new Promise((done) => setTimeout(done, CLOSE_TIMEOUT)),
  ]);
  if (id !== undefined) await reply(id, { ok: true, result: null });
  process.exit(0);
}

// The session tests pass --server [ref]: start Vite, report that it answers,
// and exit. A session never does; open() goes on to Chromium. A ref is served
// as open() serves it, with a game data folder under dir.
async function serveOnly(dir: string, ref: string | null): Promise<void> {
  delete process.env.ICARO_URL;
  let data: string | null = null;
  if (ref !== null) {
    data = join(dir, "data");
    mkdirSync(data);
  }
  const { lib } = await serve({ ref, checkout: null }, dir, data);
  let status = 0;
  let origin = "";
  try {
    origin = lib.ORIGIN;
    const response = await fetch(origin + "/src/main.ts");
    status = response.status;
    await response.body?.cancel();
  } finally {
    await stop_server?.();
  }
  await reply(1, { ok: true, result: { origin, status } });
  process.exit(0);
}

function main(): void {
  const dir = process.argv[2];
  // stdout carries only replies: whatever this process prints goes to stderr,
  // which the parent quotes if it dies
  globalThis.console = new Console({
    stdout: process.stderr,
    stderr: process.stderr,
  });
  if (process.argv[3] === "--server") {
    serveOnly(dir, process.argv[4] ?? null).catch((err) => {
      console.error(err);
      process.exit(1);
    });
    return;
  }
  process.on("SIGTERM", () => shutdown());
  process.on("SIGINT", () => shutdown());

  let queue = Promise.resolve();
  let running: number | null = null; // the id of the request running
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line === "") return;
    const { id, op, args = [] } = JSON.parse(line) as DevRequest;
    // not queued: a request that hangs must not keep this process alive
    if (op === "close") {
      void shutdown(id);
      return;
    }
    // not queued either, and no reply: stops a running step at its next tic
    if (op === "cancel") {
      if (page !== null && running !== null && args[0] === running) {
        page.evaluate(() => {
          globalThis.__icaroDev?.cancel();
        }).catch(() => {});
      }
      return;
    }
    queue = queue.then(async () => {
      running = id;
      try {
        const result = await run(op, args, dir);
        await reply(id, { ok: true, result });
      } catch (err) {
        await reply(id, { ok: false, error: message(err) });
      } finally {
        running = null;
      }
    });
  });
  lines.on("close", () => shutdown());
}

if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
