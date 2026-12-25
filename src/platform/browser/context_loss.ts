// Origin: Icaro
// Web-only (WinQuake/GLQuake never lost its GPU context).
//
// WebGL context loss/restore and WebGPU device loss handling. The browser may
// drop the GPU context/device at any time (GPU reset, a phone backgrounding the
// tab, too many contexts). While lost, scrUpdateScreen asks glContextLost()
// and skips drawing so the engine keeps running (network, sound, game) without
// calling the renderer on a dead context/device.
//
// three can't restore either: a renderer stops drawing for good once told of
// the loss, and holds objects of the old context or device. So it is disposed
// and a new one is made, which uploads everything again from the CPU copies.
// WebGL2 disposes on loss, while the GL calls are still silent no-ops, and
// makes the new one on webglcontextrestored. A WebGPU device has no restore
// event, so both happen at once. If no new device can be had, or losses keep
// coming, this page can't draw again (a canvas that held a WebGPU context
// gives no WebGL2 one), so the page saves what it can, marks what to carry on
// with (LossResume) and reloads into WebGL2, which the browser then remembers
// (vid_state.ts vidRendererSetting). A loss on WebGL2 that can't be repaired
// asks for a reload, so this never goes round.
//
// Safari can lose its GPU process while a page loads, and then that page gets
// no adapter again, though the next page does (iPhone 11, iOS 27). So a device
// lost in the first seconds reloads the page instead of asking, once: the page
// it loads asks, should its own device go too.
//
// Then glContextRestored resets raw GL state on the new renderer and notifies
// the registered renderer modules to rebuild their render targets and upload
// state.
//
// glContextLossInit is called from scrInit.

import {
  type ContextLossDriver,
  type RendererContextLike,
  type RendererDeviceLostInfo,
  type RendererLike,
  vidNotifyContextRestored,
  vidSetRendererSetting,
  vidState,
} from "../vid_state.ts";
import { isFiniteNumber, isJsonObject, parseJson } from "../json.ts";
import { sysErrorDisplayHook } from "../sys.ts";
import { glUseFirstVertexConvention } from "./provoking_vertex.ts";
import { vidGeneration, vidRecreateRenderer } from "./video.ts";
import { vidHoldFrameLoop, vidResumeFrameLoop } from "./vsync.ts";
import { xrEndSession, xrRendererReplaced } from "./webxr.ts";

/** How a lost renderer is replaced; tests pass their own. */
export interface RendererRebuild {
  /** Frees the renderer of the context or device just lost. */
  release(r: RendererLike): Promise<void> | void;
  /** A renderer on the same canvas, of the lost one's backend. */
  recreate(webgl: boolean): Promise<RendererLike>;
}

/** The page, for the reload after a loss while it loads; tests pass their own. */
export interface LossPage {
  /** sessionStorage; reading it may throw. */
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  reload(): void;
  /** Makes the next load draw with WebGL2; false if that can't be kept. */
  fallBack(): boolean;
  /** The page's path and query, which a reload keeps. */
  address(): string;
}

const browserPage: LossPage = {
  get storage() {
    return sessionStorage;
  },
  reload() {
    location.reload();
  },
  fallBack() {
    if (!vidSetRendererSetting("webgl")) return false;
    // ?renderer= would beat the setting on the reload
    const url = new URL(location.href);
    if (url.searchParams.has("renderer")) {
      url.searchParams.delete("renderer");
      history.replaceState(history.state, "", url);
    }
    return true;
  },
  address() {
    return location.pathname + location.search;
  },
};

/** What the page reloaded into WebGL2 carries on with. */
export type LossResume =
  /** the page's address says it all: a room's guest, or no game */
  | { kind: "none" }
  /** slot: the save that holds the game, null when it couldn't be saved */
  | { kind: "single"; map: string; skill: number; slot: string | null }
  /** a browser-hosted room, taken back with its ticket (rtc_lobby.ts) */
  | {
    kind: "host";
    code: string;
    ticket: string;
    map: string;
    maxPlayers: number;
    hostName: unknown;
    public: boolean;
    options: unknown;
    cvars: Record<string, string>;
  };

const RESUME_KEY = "icaro_gpu_resume"; // set over the fallback's reload only
// a mark left by a page that never started: not worth reviving a game later
const RESUME_MAX_AGE_MS = 10 * 60 * 1000;
// saving and marking take this long at most: the reload matters more
const LEAVE_MS = 5_000;

let leave: (() => Promise<LossResume>) | null = null;

/** What saves the game and says what to carry on with, before the reload. */
export function glContextLossOnLeave(
  fn: (() => Promise<LossResume>) | null,
): void {
  leave = fn;
}

function glParseStringRecord(value: unknown): Record<string, string> | null {
  if (!isJsonObject(value)) return null;
  const out: Record<string, string> = {};
  for (const [name, text] of Object.entries(value)) {
    if (typeof text !== "string") return null;
    out[name] = text;
  }
  return out;
}

/** What a stored mark says to carry on with, or null when part of it is bad. */
function glParseResume(value: unknown): LossResume | null {
  if (!isJsonObject(value)) return null;
  const { kind, map } = value;
  if (kind === "none") return { kind };
  if (typeof map !== "string") return null;
  if (kind === "single") {
    const { skill, slot } = value;
    if (
      !isFiniteNumber(skill) || (slot !== null && typeof slot !== "string")
    ) return null;
    return { kind, map, skill, slot };
  }
  if (kind !== "host") return null;
  const { code, ticket, maxPlayers, hostName, options } = value;
  const cvars = glParseStringRecord(value.cvars);
  if (
    typeof code !== "string" || typeof ticket !== "string" ||
    !isFiniteNumber(maxPlayers) || typeof value.public !== "boolean" ||
    cvars === null
  ) return null;
  return {
    kind,
    code,
    ticket,
    map,
    maxPlayers,
    hostName,
    public: value.public,
    options,
    cvars,
  };
}

/**
 * The mark of the page the fallback loaded, null in any other. It stays until
 * glDropLossResume, so a reload by hand before then still has it. One left for
 * another address, or too long ago, or that can't be read, is removed.
 */
export function glReadLossResume(
  lossPage: LossPage = browserPage,
): LossResume | null {
  try {
    const text = lossPage.storage.getItem(RESUME_KEY);
    if (text === null) return null;
    const mark = parseJson(text);
    if (
      isJsonObject(mark) && mark.address === lossPage.address() &&
      isFiniteNumber(mark.at) && Date.now() - mark.at < RESUME_MAX_AGE_MS
    ) {
      const resume = glParseResume(mark.resume);
      if (resume !== null) return resume;
    }
    lossPage.storage.removeItem(RESUME_KEY);
    return null;
  } catch {
    return null;
  }
}

/** The engine is up and carrying on: the mark is spent. */
export function glDropLossResume(lossPage: LossPage = browserPage): void {
  try {
    lossPage.storage.removeItem(RESUME_KEY);
  } catch {
    // none could have been written either
  }
}

// Chromium refuses an origin WebGL2 and WebGPU for about two minutes after its
// GPU process has crashed, through the page's own reloads (and a click that
// calls location.reload(); only the browser's reload button or a new tab lifts
// it sooner)
const WEBGL2_POLL_MS = 5_000;
const WEBGL2_WAIT_MS = 180_000;

/**
 * Waits until a canvas gives a WebGL2 context, calling waiting once if that
 * takes a while. false if it never does.
 */
export async function glAwaitWebGL2(
  waiting: () => void,
  probe = () => document.createElement("canvas").getContext("webgl2") !== null,
  pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
): Promise<boolean> {
  for (let waited = 0; !probe(); waited += WEBGL2_POLL_MS) {
    if (waited >= WEBGL2_WAIT_MS) return false;
    if (waited === 0) waiting();
    await pause(WEBGL2_POLL_MS);
  }
  return true;
}

// A name that goes into a quoted console argument
function glResumeName(name: string): string {
  if (/["\n\r;]/.test(name)) throw new Error("bad name: " + name);
  return `"${name}"`;
}

/** The console commands that bring resume's game back. */
export function glResumeCommands(resume: LossResume): string {
  if (resume.kind === "none") return "";
  if (resume.kind === "single") {
    return resume.slot !== null ?
      `load ${glResumeName(resume.slot)}\n` :
      `skill ${Number(resume.skill)}\nmap ${glResumeName(resume.map)}\n`;
  }
  let text = `maxplayers ${Number(resume.maxPlayers)}\nlisten 1\n`;
  for (const [name, value] of Object.entries(resume.cvars)) {
    text += `${name} ${glResumeName(value)}\n`;
  }
  return text + `map ${glResumeName(resume.map)}\n`;
}

function glDispose(r: RendererLike): Promise<void> {
  vidHoldFrameLoop(); // disposing stops the renderer's own loop
  return r.dispose().catch((err: unknown) => console.warn(err));
}

const browserRebuild: RendererRebuild = {
  release(r) {
    // a live XR session ends first: three's XR manager restarts its
    // renderer's loop as a session ends, which a disposed one mustn't
    const ended = xrEndSession();
    return ended === null ? glDispose(r) : ended.then(() => glDispose(r));
  },
  async recreate(webgl) {
    const r = await vidRecreateRenderer(webgl);
    vidResumeFrameLoop(r);
    xrRendererReplaced();
    return r;
  },
};

// A new WebGPU device lost this soon after it started drawing is a loop; this
// many in a row and the engine gives up
const DEVICE_LOOP_MS = 5_000;
const MAX_QUICK_LOSSES = 3;

// A device lost this soon after the engine started was lost to the page's
// load: no game has run for long, and a single-player one is autosaved as the
// page goes
const LOAD_MS = 10_000;
const RELOAD_KEY = "icaro_gpu_reload"; // set over the reload only

let contextLost = false;
let hookedCanvas: NonNullable<RendererLike["domElement"]> | null = null;
let hookedRenderer: RendererLike | null = null;
let current: RendererLike | null = null; // the renderer now drawing
let released = false; // current is disposed and waits to be replaced
let releasing: Promise<void> | void; // current's disposal
let generation = 0; // vidGeneration() when the drawing renderer was hooked

// vidShutdown ran since: nothing is replaced or reported any more
function glShutDown(): boolean {
  return generation !== vidGeneration();
}
let losses = 0; // to spot a loss while a renderer is being made
let quickLosses = 0; // WebGPU devices in a row lost soon after restore
let restoredAt = -Infinity; // performance.now() of the last restore
let startedAt = -Infinity; // performance.now() of glContextLossInit
let page = browserPage;
let reloaded = false; // a loss reloaded the page into this one

// True while the WebGL context or WebGPU device is lost.
export function glContextLost(): boolean {
  return contextLost;
}

// Marks the context/device lost (used by both WebGL events and WebGPU onDeviceLost).
export function glDeviceLost(info?: RendererDeviceLostInfo | null): void {
  if (info != null && info.reason === "destroyed") {
    return; // explicit dispose(), not an unexpected loss
  }
  contextLost = true;
  const api = info != null && info.api != null ? info.api : "WebGPU";
  const msg = info != null && info.message != null ? `: ${info.message}` : "";
  console.warn(
    `${api} device lost${msg}; drawing paused until restored`,
  );
}

// Everything to redo after the context/device is back. Exported so tests can run it.
export function glContextRestored(r: RendererLike | null | undefined): void {
  contextLost = false;

  // depthRange is raw GL state on a WebGL backend; a new context starts at
  // 0..1, so this ensures nothing leaked into the first frame.
  const gl =
    r !== null && r !== undefined && typeof r.getContext === "function" ?
      r.getContext() as RendererContextLike | null :
      null;
  if (gl !== null && typeof gl.depthRange === "function") {
    gl.depthRange(0, 1);
  }
  // so is the provoking-vertex convention
  glUseFirstVertexConvention(r?.backend);

  vidNotifyContextRestored();
}

// WebGPU / WebGPURenderer device-lost hooks (chaining any existing handler)
function glHookDeviceLost(r: RendererLike, rebuild: RendererRebuild): void {
  if (hookedRenderer === r || !("onDeviceLost" in r)) return;
  hookedRenderer = r;
  const prevHandler = typeof r.onDeviceLost === "function" ?
    r.onDeviceLost :
    null;
  r.onDeviceLost = function (info: RendererDeviceLostInfo) {
    if (r === current) glDeviceLost(info);
    if (prevHandler !== null) {
      prevHandler.call(r, info);
    }
  };
  // three doesn't report a device that was destroy()ed, so watch it directly
  if (r.backend?.isWebGPUBackend === true) {
    r.backend.device?.lost.then((info) => glReplaceDevice(r, rebuild, info))
      .catch((err: unknown) => console.error(err));
  }
}

async function glReplaceDevice(
  r: RendererLike,
  rebuild: RendererRebuild,
  info: { readonly reason: string; readonly message: string },
): Promise<void> {
  // not a device the engine destroyed itself: of a renderer it released, or
  // of the one vidShutdown disposed
  if (r !== current || released || vidState.renderer !== r) return;
  if (!contextLost) {
    console.warn(
      `WebGPU device lost: ${info.message || info.reason}; drawing paused`,
    );
  }
  contextLost = true;
  released = true;
  const now = performance.now();
  const loading = now - startedAt < LOAD_MS;
  const quick = now - restoredAt < DEVICE_LOOP_MS;
  quickLosses = quick ? quickLosses + 1 : 0;
  await rebuild.release(r);
  if (glShutDown()) return;
  if (quickLosses >= MAX_QUICK_LOSSES) {
    glGiveUp("The GPU keeps being lost.");
    return;
  }
  glRebuildRenderer(rebuild, loading);
}

// Was this page loaded by glReloadOnce? Takes its mark, so a later reload by
// the player counts as a fresh start
function glTakeReloadMark(): boolean {
  try {
    const marked = page.storage.getItem(RELOAD_KEY) !== null;
    if (marked) page.storage.removeItem(RELOAD_KEY);
    return marked;
  } catch {
    return false; // then glReloadOnce can't write it either
  }
}

// Reloads the page unless that is how it was loaded; false if it didn't.
// Without storage for the mark it never does: that could go round for ever.
function glReloadOnce(): boolean {
  if (reloaded) return false;
  try {
    page.storage.setItem(RELOAD_KEY, "1");
  } catch {
    return false;
  }
  reloaded = true;
  page.reload();
  return true;
}

async function glLeaveAndReload(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (leave !== null) {
      const resume = await Promise.race([
        leave(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(reject, LEAVE_MS, new Error("save timed out"));
        }),
      ]);
      const mark = JSON.stringify({
        at: Date.now(),
        address: page.address(),
        resume,
      });
      page.storage.setItem(RESUME_KEY, mark);
    }
  } catch (err) {
    console.warn(err);
  }
  clearTimeout(timer);
  page.reload();
}

// Drawing can't come back in this page
function glGiveUp(why: string): void {
  console.error(why);
  // only WebGPU has something to fall back to: a WebGL2 page never reloads
  if (current?.backend?.isWebGPUBackend === true && page.fallBack()) {
    console.warn("Reloading the page to draw with WebGL2");
    void glLeaveAndReload();
    return;
  }
  sysErrorDisplayHook()?.(`${why} Reload the page to carry on.`);
}

// Replaces the released renderer, then redoes the rest. loading: the loss came
// while the page loaded, so if that fails the page may reload
function glRebuildRenderer(rebuild: RendererRebuild, loading = false): void {
  const lossesBefore = losses;
  const webgl = current?.backend?.isWebGPUBackend !== true;
  const what = webgl ? "WebGL context" : "WebGPU device";
  if (glShutDown()) return;
  const made = releasing instanceof Promise ?
    releasing.then(() => {
      if (glShutDown()) throw new Error("video was shut down");
      return rebuild.recreate(webgl);
    }) :
    rebuild.recreate(webgl);
  made.then(
    (next) => {
      if (glShutDown()) return; // vidShutdown disposes it
      current = next;
      glHookDeviceLost(next, rebuild);
      if (losses !== lossesBefore) {
        releasing = rebuild.release(next); // lost again: wait for the restore
        return;
      }
      released = false;
      restoredAt = performance.now();
      glContextRestored(next);
      console.warn(`${what} restored`);
    },
  ).catch((err: unknown) => {
    if (glShutDown()) return;
    console.error(err);
    if (loading && glReloadOnce()) {
      console.warn(`The ${what} was lost while loading; reloading the page`);
      return;
    }
    glGiveUp(`The ${what} was lost and drawing couldn't be restored.`);
  });
}

export function glContextLossInit(
  r: RendererLike | null | undefined,
  rebuild: RendererRebuild = browserRebuild,
  lossPage: LossPage = browserPage,
): void {
  if (r === null || r === undefined) {
    return; // dedicated server or headless: nothing to lose
  }

  current = r;
  generation = vidGeneration();
  page = lossPage;
  reloaded = glTakeReloadMark();
  startedAt = performance.now();
  glHookDeviceLost(r, rebuild);

  const canvas = r.domElement;
  if (
    canvas === null || canvas === undefined ||
    typeof canvas.addEventListener !== "function"
  ) {
    return;
  }
  if (hookedCanvas === canvas) {
    return;
  }
  hookedCanvas = canvas;

  canvas.addEventListener(
    "webglcontextlost",
    function (event: { preventDefault?: () => void }) {
      // Without preventDefault the browser never restores the context.
      if (event != null && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      contextLost = true;
      losses++;
      console.warn("WebGL context lost; drawing paused until it is restored");
      if (current?.backend?.isWebGLBackend === true && !released) {
        released = true;
        releasing = rebuild.release(current);
      }
    },
  );

  canvas.addEventListener("webglcontextrestored", function () {
    if (released) {
      glRebuildRenderer(rebuild);
      return;
    }
    glContextRestored(current);
    console.warn("WebGL context restored");
  });
}

// For tests: forget the hooked canvas/renderer and the lost flag
export function glContextLossReset(): void {
  contextLost = false;
  hookedCanvas = null;
  hookedRenderer = null;
  current = null;
  released = false;
  releasing = undefined;
  losses = 0;
  quickLosses = 0;
  restoredAt = -Infinity;
  startedAt = -Infinity;
  page = browserPage;
  reloaded = false;
  leave = null;
}

export const contextLossDriver: ContextLossDriver = {
  init: glContextLossInit,
  isLost: glContextLost,
};
