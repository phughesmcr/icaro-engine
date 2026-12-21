// Origin: Icaro
// Headless single-player host for Deno: the whole engine (hostInit, a client
// and, with serverWorker, its local server in a Worker) with no browser, no
// WebGL and no audio, stepped as fast as the caller likes.
// Web-only. A dedicated server (game_server.ts) has no
// client; this keeps the client and turns only its output off.
//
//   import { headlessInit, headlessMap, headlessFrame } from './apps/headless/host.ts';
//   import { contentGame } from './src/games/client_registry.ts';
//   const menuPorts = joinMenuPorts;
//   // mounts the repository's data, runs hostInit
//   await headlessInit(contentGame, { menuPorts, serverWorker: true });
//   await headlessMap(GD_MAPS.level);    // resolves once the client has signed on
//   await headlessRun(10);               // the Worker answers between frames
//
// The repository's data is set in src/platform/deno/game_data.ts (GD_PAK, GD_MAPS). Other
// game data mounts before Host_Init, as common.c does, so a mission
// pack's gfx.wad is the one loaded:
//
//   await headlessInit(contentGame, { argv: ['-hipnotic'], pakSequence: true, menuPorts, serverWorker: true });
//   await headlessInit(contentGame, { base: '/home/me/.quake/rerelease', argv: ['-game', 'mg1'], menuPorts, serverWorker: true });
//   await headlessInit(contentGame, { gameDirs: ['/path/to/quoth'], menuPorts, serverWorker: true });
//
// The caller passes the game, so this file imports none and a test can pass a
// stub (tests/game-api/stub_client_game_test.ts). The join menu is the
// caller's too, so menuPorts is required: joinMenuPorts (src/ui/menu/join.ts)
// for a game that has the menu, so that a failed connect opens it, else null.
//
// Client state is then in src/client/session.ts (cl.time, cl.stats,
// clEntities) and
// server state in src/server/state.ts (sv, svs). Commands go in with
// cbufAddText (src/console/cmd.ts) and run on the next frame.
// With serverWorker, sv and svs here stay idle: the server's are in the
// Worker (apps/headless/agent/server_link.ts probes them).
//
// What is turned off, and how:
// - Video: vidInit runs in headless mode (no WebGLRenderer), and the client
//   is registered with no Renderer: scrUpdateScreen skips vRenderView (view refdef plus the 3D pass),
//   so rRefdef is not updated, and models load without GPU data or client
//   assets (modSetLoadClientAssets). The 2D pass (console, status bar,
//   menus) still runs, into a fake 2D context that ignores every call.
// - Sound: sInit finds no AudioContext, so sound stays off.
// - Input: the browser listeners go on fake elements and never fire.
// - Storage: localStorage is replaced with an in-memory one, so a run never
//   reads or writes the saved config of another (Deno's localStorage is
//   persistent).
//
// A remote server: with the websocket option the client also gets the
// WebSocket driver (websocket.ts), and headlessConnect joins a room.
// A room runs in real time, so such a client is stepped on the wall clock
// (headlessRun), not as fast as it can go:
//
//   await headlessInit(contentGame, { websocket: true, menuPorts });
//   await headlessConnect('ws://127.0.0.1:27500'); // sv.active stays false
//   await headlessRun(5);                          // 5 s of play
//
// The room needs the same map data as the client's paks.
//
// Waiting for a level: the map, changelevel, load and connect commands fetch
// a file that isn't mounted yet with comEnsureFile and re-issue themselves
// when the promise resolves (host/commands/, parse/message.ts). A file in the mounted
// pak is found at once, so such a map signs on within a few frames, but the
// caller must still yield to the event loop between frames while a level
// loads, or those promises never run. headlessMap and headlessWaitSignon
// do that (a macrotask between frames) and give up after maxFrames.
//
// Console output goes to console.log (sysPrintf), so stdout is not free for
// a protocol: a stdio server has to redirect console.log.
//
// The process holds one host: hostInit can't run twice. So `quit` here ends
// the game instead of shutting the host down (see headlessQuit).

import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../../src/console/args.ts";
import { comGameDirIsValid } from "../../src/platform/sys.ts";
import {
  comAddGameDirectory,
  comAddPack,
  comAddPakSequence,
  comFetchPak,
  comGameDirPathExists,
  comSetLooseFileBasePaths,
  comUserFiles,
  comUserPaks,
} from "../../src/fs/game_files.ts";
import {
  type ServerWorker,
  serverWorkerStart,
} from "../../src/host/server_worker_link.ts";
import type { SWMount } from "../../src/host/server_worker_protocol.ts";
import { hostFrame } from "../../src/host/frame.ts";
import { hostInit } from "../../src/host/startup.ts";
import type { GameChoice } from "../../src/game-api/game_module.ts";
import { cbufAddText, cbufInsertText } from "../../src/console/cmd.ts";
import { hostCmdDeps } from "../../src/host/commands/deps.ts";
import { localServerDropSpawn } from "../../src/host/local_server.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { cls } from "../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../src/host/client_port.ts";
import {
  GD_BASE_PAK,
  GD_BaseGameDirectory,
  GD_DATA_DIR,
  GD_GameBaseDirectory,
  GD_PAK_PATH,
  GD_PAK_SEQUENCE,
} from "../../src/platform/deno/game_data.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { composeHeadless, type MenuPorts } from "./compose.ts";
import { pageGame } from "../../src/host/page_server.ts";

// One host frame per 72 Hz game tick. The margin keeps a frame whose summed
// realtime came out a rounding error short of 1/72 from being skipped (with
// host_maxfps 72 or below) or from running no tick (above 72).
export const HEADLESS_FRAMETIME = 1 / 72 + 1e-9;

// The browser's static/ (id1's loose files) is the data folder's id1/ here
const STATIC_DIR = GD_DATA_DIR + "id1/";

let headlessInitialized = false;
let headlessWorker: ServerWorker | null = null;

/**
 * The server Worker headlessInit started (opts.serverWorker), or null.
 * A test stops it (stop()) when it is done, so its port and thread end.
 */
export function headlessServerWorker(): ServerWorker | null {
  return headlessWorker;
}

/**
 * The quit command's shutdown here. C's Host_Quit_f shuts the engine down, and
 * after that this process's host would never run again: hostInit can't run
 * twice, and the server Worker, no longer answered, stops as hung. A
 * deliberate deviation, as the quit menu's (src/ui/menu/quit.ts mQuitYes):
 * end the game (drop a server still starting, then disconnect) and keep the
 * host, so the next map or start begins a new one.
 */
function headlessQuit(): void {
  localServerDropSpawn();
  cbufInsertText("disconnect\n");
}

/** headlessSearchPaths' options, and headlessInit's (see headlessInit). */
interface HeadlessOptions {
  pak?: string;
  pakSequence?: boolean;
  base?: string;
  argv?: string[];
  gameDirs?: string[];
  websocket?: boolean;
  serverWorker?: boolean;
  /**
   * With serverWorker: the Worker's entry, one that imports server_worker.ts
   * and adds probes (agent/server_worker_entry.ts)
   */
  serverWorkerEntry?: URL;
}

/** headlessInit's options (see headlessInit). */
type HeadlessInitOptions = HeadlessOptions & {
  /** joinMenuPorts for a game that has the join menu, else null */
  menuPorts: MenuPorts | null;
};

/** A directory path without its trailing slash */
function _trimSlash(dir: string): string {
  return dir.length > 1 && dir.endsWith("/") ? dir.slice(0, -1) : dir;
}

function noop() {}

const _fakeRect = {
  left: 0,
  top: 0,
  right: 640,
  bottom: 480,
  width: 640,
  height: 480,
  x: 0,
  y: 0,
};

// A 2D canvas context that accepts every call and draws nothing
const _fake2D = new Proxy<Record<string | symbol, unknown>>({}, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (prop === "measureText") return () => ({ width: 0 });
    if (prop === "getImageData" || prop === "createImageData") {
      return (a: number, b: number, w?: number, h?: number) => {
        const width = w !== undefined ? w : a;
        const height = h !== undefined ? h : b;
        return {
          width,
          height,
          data: new Uint8ClampedArray(4 * width * height),
        };
      };
    }
    return noop;
  },
  set(target, prop, value) {
    target[prop] = value;
    return true;
  },
});

function fakeElement(tag: string) {
  return {
    tagName: String(tag).toUpperCase(),
    style: {},
    dataset: {},
    children: [] as unknown[],
    width: 640,
    height: 480,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: <T>(child: T) => child,
    removeChild: <T>(child: T) => child,
    insertBefore: <T>(child: T) => child,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    getBoundingClientRect: () => _fakeRect,
    getContext: () => _fake2D,
    // a download link (stop, screenshot) is clicked: nothing is saved
    click: noop,
    focus: noop,
    blur: noop,
  };
}

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: unknown) => items.get(String(key)) ?? null,
    setItem: (key: unknown, value: unknown) => {
      items.set(String(key), String(value));
    },
    removeItem: (key: unknown) => {
      items.delete(String(key));
    },
    clear: () => items.clear(),
    key: (index: number) =>
      index < items.size ? [...items.keys()][index] : null,
    get length() {
      return items.size;
    },
  };
}

/**
 * Installs the browser globals hostInit and the frame loop reach for: a
 * window and document with fake elements, and an in-memory localStorage.
 * An existing window or document is kept. localStorage is always replaced,
 * since Deno's own persists to disk.
 */
function headlessInstallGlobals(): void {
  Object.defineProperty(globalThis, "localStorage", {
    value: memoryStorage(),
    configurable: true,
    writable: true,
  });

  // The fakes cover only what the engine reaches, not the DOM's types
  const g = globalThis as unknown as { document?: unknown; window?: unknown };
  if (g.document === undefined) {
    g.document = {
      body: fakeElement("body"),
      head: fakeElement("head"),
      documentElement: fakeElement("html"),
      activeElement: null,
      hidden: false,
      visibilityState: "visible",
      createElement: fakeElement,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: noop,
      removeEventListener: noop,
    };
  }

  if (g.window === undefined) {
    g.window = {
      innerWidth: 640,
      innerHeight: 480,
      devicePixelRatio: 1,
      location: {
        search: "",
        hash: "",
        href: "http://localhost/",
        hostname: "localhost",
        protocol: "http:",
      },
      addEventListener: noop,
      removeEventListener: noop,
      matchMedia: () => ({
        matches: false,
        addEventListener: noop,
        removeEventListener: noop,
      }),
    };
  }
}

// headlessInit's message for an id1 pak it couldn't load
function _pakMissing(pak: string): string {
  return "headless_init: could not load " + pak +
    (pak === GD_BASE_PAK ? " (run deno task base-build)" : "");
}

/** Where the headless host finds its game data (headlessSearchPaths). */
interface HeadlessSearchPaths {
  pak: string;
  pakSequence: boolean;
  argv: string[];
  gameDirs: string[];
  looseDirs: string[];
}

/**
 * What headlessInit mounts for opts (see there), worked out without
 * touching the file system: { pak, pakSequence, argv (comArgv, "quake"
 * first), gameDirs (in mount order), looseDirs (in search order, each
 * ending in '/') }. Throws on a -game name that isn't one path component.
 * The mission packs' arguments are the installed content's (comSetContent).
 */
export function headlessSearchPaths(
  opts: HeadlessOptions = {},
): HeadlessSearchPaths {
  const base = opts.base !== undefined ? _trimSlash(opts.base) : null;
  const pak = opts.pak !== undefined ?
    opts.pak :
    (base !== null ? GD_BaseGameDirectory(base) + "/pak0.pak" : GD_PAK_PATH);
  const pakSequence = opts.pakSequence !== undefined ?
    opts.pakSequence :
    (base !== null || (opts.pak === undefined && GD_PAK_SEQUENCE));
  const argv = ["quake", ...(opts.argv !== undefined ? opts.argv : [])];
  const basedir = base !== null ? base : GD_GameBaseDirectory(pak);

  // common.c COM_InitFilesystem: rogue, hipnotic, quoth, then each -game
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] !== "-game") continue;
    const name = argv[i + 1];
    if (name === undefined || comGameDirIsValid(name) === false) {
      throw new Error("headless_init: bad -game directory " + name);
    }
  }
  const gameDirs = comGameDirArgs(argv).map((name) => basedir + "/" + name);
  for (const dir of opts.gameDirs !== undefined ? opts.gameDirs : []) {
    gameDirs.push(_trimSlash(dir));
  }

  // Loose files: the game directories (last mounted first), then next to
  // the pak, then the data folder's id1/ when the pak is in another layout
  const looseDirs = [
    ...gameDirs.toReversed().map((dir) => dir + "/"),
    pak.slice(0, pak.lastIndexOf("/") + 1),
  ];
  if (base !== null) looseDirs.push(STATIC_DIR);

  return { pak, pakSequence, argv, gameDirs, looseDirs };
}

/**
 * Starts the host: mounts the game data, runs hostInit (quake.rc included,
 * minus its demo loop) and turns the 3D view off. Resolves once the host is
 * ready for commands and frames.
 *
 * choice: the game to run and its content: contentGame, which the mounted
 *   paks name, or a fixedGame (src/games/client_registry.ts).
 * opts.pak: path of the pak to mount (default src/platform/deno/game_data.ts's GD_PAK, the
 *   repository's data, or the pak0.pak of opts.base's own game directory).
 *   Only that file is
 *   mounted, so a local pak1.pak doesn't change what runs, unless
 *   opts.pakSequence is true (then pak1.pak, pak2.pak... next to it are
 *   mounted too, as the browser does). It defaults to GD_PAK_SEQUENCE for
 *   the default pak.
 * opts.base: a basedir holding its own game directory and the others, such
 *   as <data>/rerelease (the 2021 rerelease's layout, id1/;
 *   apps/web/src/main.ts's ?base=) or GD_ICARO_DIR (Icaro's own base,
 *   icaro/). The pak then defaults to that directory's pak0.pak
 *   (GD_BaseGameDirectory), with pakSequence defaulting to true. Without
 *   it, the basedir is the pak's directory, or its parent when that
 *   directory is the base's own (GD_GameBaseDirectory, as game_server.ts
 *   resolves it).
 * opts.argv: extra command-line arguments (comArgv), e.g. ['-nomonsters'].
 *   As in common.c COM_InitFilesystem, -rogue, -hipnotic, -quoth and each
 *   -game <dir> mount <basedir>/<name>, in that order, after id1 (args.ts
 *   comGameDirArgs). They also set the mission-pack flags (-quoth and
 *   -game quoth set hipnotic, as in QuakeSpasm).
 * opts.gameDirs: further game directories (paths), mounted after those in
 *   list order, so each is searched before the ones before it.
 * opts.websocket: also register the client's WebSocket driver, for
 *   headlessConnect. Off by default (loopback only).
 * opts.serverWorker: run the server in a module Worker
 *   (server_worker_link.ts), as a page does; the
 *   frames then need the event loop between them for its replies.
 *
 * Every game directory must exist, with or without paks (pak0.pak, pak1.pak...
 * are mounted if there). All of them are mounted before hostInit, which loads
 * gfx.wad, the palette and quake.rc from the search path. A game directory's
 * loose files come before its own paks, the last mounted directory first
 * (Quakespasm-Spiked comFindFile). Loose files outside them are looked up
 * after every pak: next to the pak when it isn't mounted as a directory, then
 * in the data folder's id1/ when opts.base is set (as apps/web/src/main.ts does
 * with static/).
 */
export async function headlessInit(
  choice: GameChoice,
  opts: HeadlessInitOptions,
): Promise<void> {
  if (headlessInitialized === true) {
    throw new Error("headless_init: the host is already running");
  }

  // before the arguments are read: it names the mission packs
  comSetContent(choice.content);
  const { pak, pakSequence, argv, gameDirs, looseDirs } = headlessSearchPaths(
    opts,
  );

  headlessInitialized = true;

  headlessInstallGlobals();
  comInitArgv(argv);

  if (pakSequence === true) {
    if (await comAddPakSequence(pak) === 0) {
      throw new Error(_pakMissing(pak));
    }
  } else {
    const pack = await comFetchPak(pak, pak.slice(pak.lastIndexOf("/") + 1));
    if (pack === null) throw new Error(_pakMissing(pak));
    comAddPack(pack);
  }
  for (const dir of gameDirs) {
    if (
      await comAddGameDirectory(dir) === 0 &&
      await comGameDirPathExists(dir) === false
    ) {
      throw new Error("headless_init: " + dir + " not found");
    }
  }

  comSetLooseFileBasePaths(looseDirs);
  const chosen = choice.choose();
  const game = pageGame(chosen);

  // No renderer (decision 4): no draw data, external skins, .lit or MD5
  modSetLoadClientAssets(false);
  const clhost = composeHeadless(
    chosen,
    opts.websocket === true,
    opts.menuPorts,
  );

  if (opts.serverWorker === true) {
    const mounts: SWMount[] = [{
      kind: pakSequence === true ? "sequence" : "pak",
      url: pak,
    }];
    for (const path of gameDirs) mounts.push({ kind: "gamedir", path });
    const entry = opts.serverWorkerEntry;
    const serverWorker = serverWorkerStart(
      entry && (() => new Worker(entry, { type: "module" })),
    );
    if (typeof serverWorker === "string") {
      throw new Error(
        "headless_init: the server Worker didn't start: " + serverWorker,
      );
    }
    serverWorker.install({
      baseURL: "",
      basedir: "static",
      argv,
      game: game.manifest.name,
      mounts,
      paks: new Map(), // read from disk there
      userPaks: comUserPaks(),
      userFiles: comUserFiles(),
      looseDirs,
    });
    headlessWorker = serverWorker;
  }

  await hostInit(
    { argv, argc: argv.length, basedir: "" },
    game,
    clhost,
  );
  hostCmdDeps.hostShutdown = headlessQuit;
  if (headlessWorker !== null) {
    headlessWorker.afterHostInit();
    // a page doesn't wait, but the callers here count frames
    const why = await headlessWorker.started();
    if (why !== null) {
      throw new Error("headless_init: the server Worker didn't start: " + why);
    }
  }

  // quake.rc ends in startdemos; as with +map, the demo loop never starts
  cls.demonum = -1;
}

/**
 * Runs one host frame, dt seconds of game time later (default one 1/72 s
 * frame). Returns false when _Host_FilterTime skipped it (dt below
 * 1/host_maxfps); the time still counts toward the next frame.
 */
export function headlessFrame(dt = HEADLESS_FRAMETIME): boolean {
  const before = hostTiming.hostFramecount;
  hostFrame(dt);
  return hostTiming.hostFramecount !== before;
}

const _nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Steps frames, yielding to the event loop between them, until the client
 * has all its signon messages (cls.signon === SIGNONS). Use it after a level
 * change the game started (changelevel, a reconnect). Resolves with the
 * number of frames run; rejects after maxFrames.
 */
export async function headlessWaitSignon(
  maxFrames = 1000,
  dt = HEADLESS_FRAMETIME,
): Promise<number> {
  for (let frames = 0; frames < maxFrames; frames++) {
    if (cls.signon === SIGNONS) return frames;
    headlessFrame(dt);
    await _nextTask();
  }
  if (cls.signon === SIGNONS) return maxFrames;
  throw new Error(
    "headless_wait_signon: no signon after " + maxFrames + " frames",
  );
}

/**
 * Starts a new game on the named map and resolves, with the number of frames
 * run, once the client has signed on to it. The signon count has to drop
 * first, so a client already in a level doesn't count as ready on the old
 * one while the map file is fetched. That relies on signon taking more than
 * one frame, as it does over loopback (one signon reply per frame). Rejects after maxFrames (a missing map,
 * or a hostError while spawning, which the frame loop prints and swallows).
 */
export async function headlessMap(
  name: string,
  maxFrames = 1000,
  dt = HEADLESS_FRAMETIME,
): Promise<number> {
  if (/["\s;]/.test(name) === true) {
    throw new Error("headless_map: bad map name " + JSON.stringify(name));
  }
  cbufAddText("map " + name + "\n");
  for (let frames = 0; frames < maxFrames; frames++) {
    headlessFrame(dt);
    await _nextTask();
    if (cls.signon !== SIGNONS) {
      return frames + 1 +
        await headlessWaitSignon(maxFrames - frames - 1, dt);
    }
  }
  throw new Error(
    "headless_map: " + name + " did not start after " + maxFrames + " frames",
  );
}

/**
 * Steps frames on the wall clock, about one per frametime (default 1/72 s)
 * with the measured time as dt, until until() is true or seconds have passed.
 * Returns whether until() was met. For a client of a server in another
 * process, which runs in real time: headlessWaitSignon's unpaced frames
 * would run out before it answers, and put the client's clock far ahead of
 * the server's. A longer frametime stands in for a device that draws slower.
 */
export async function headlessRun(
  seconds: number,
  until: () => boolean = () => false,
  frametime = HEADLESS_FRAMETIME,
): Promise<boolean> {
  let last = performance.now();
  const end = last + seconds * 1000;
  while (until() === false) {
    if (last >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, frametime * 1000));
    const now = performance.now();
    headlessFrame((now - last) / 1000);
    last = now;
  }
  return true;
}

/**
 * Connects to a server's ws:// or wss:// address (headlessInit needs the
 * websocket option) and resolves once the client has signed on. Rejects
 * after timeoutSeconds.
 */
export async function headlessConnect(
  url: string,
  timeoutSeconds = 30,
): Promise<void> {
  if (/^wss?:\/\//i.test(url) === false || /["\s;]/.test(url) === true) {
    throw new Error("headless_connect: bad address " + JSON.stringify(url));
  }
  cbufAddText('connect "' + url + '"\n');
  // Runs the command, whose clDisconnect leaves any level already running
  headlessFrame();
  const signedOn = await headlessRun(
    timeoutSeconds,
    () => cls.state === ca_connected && cls.signon === SIGNONS,
  );
  if (signedOn === false) {
    throw new Error(
      "headless_connect: no signon from " + url + " after " + timeoutSeconds +
        " s",
    );
  }
}
