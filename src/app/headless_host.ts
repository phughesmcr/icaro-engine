// Origin: Icaro
// Headless single-player host for Deno: the whole engine (Host_Init, a local
// server, and a client signed on over the loopback driver, net_loop.ts) with
// no browser, no WebGL and no audio, stepped as fast as the caller likes.
// Web-only. A dedicated server (game_server.ts) has no
// client; this keeps the client and turns only its output off.
//
//   import { headless_init, headless_map, headless_frame } from './src/app/headless_host.ts';
//   import { contentGame } from './src/app/client_games.ts';
//   await headless_init(contentGame);     // mounts the repository's data, runs Host_Init
//   await headless_map(GD_MAPS.level);    // resolves once the client has signed on
//   for (let i = 0; i < 720; i++) headless_frame(); // 10 s of game time
//
// The repository's data is set in gamedata/game_data.ts (GD_PAK, GD_MAPS). Other
// game data mounts before Host_Init, as common.c does, so a mission
// pack's gfx.wad is the one loaded:
//
//   await headless_init(contentGame, { argv: ['-hipnotic'], pak_sequence: true });
//   await headless_init(contentGame, { base: '/home/me/.quake/rerelease', argv: ['-game', 'mg1'] });
//   await headless_init(contentGame, { game_dirs: ['/path/to/quoth'] });
//
// The caller passes the game, so this file imports none and a test can pass a
// stub (tests/stub_client_game_test.js).
//
// Client state is then in src/core/client/client.ts (cl.time, cl.stats,
// clEntities) and
// server state in src/core/server/server.ts (sv, svs). Commands go in with
// Cbuf_AddText (src/core/console/cmd.ts) and run on the next frame.
//
// What is turned off, and how:
// - Video: VID_Init runs in headless mode (no WebGLRenderer), and the client
//   is registered with no Renderer (docs/design/engine-interfaces.md 2.5, decision
//   4): SCR_UpdateScreen skips vRenderView (view refdef plus the 3D pass),
//   so r_refdef is not updated, and models load without GPU data or client
//   assets (Mod_SetLoadClientAssets). The 2D pass (console, status bar,
//   menus) still runs, into a fake 2D context that ignores every call.
// - Sound: S_Init finds no AudioContext, so sound stays off.
// - Input: the browser listeners go on fake elements and never fire.
// - Storage: localStorage is replaced with an in-memory one, so a run never
//   reads or writes the saved config of another (Deno's localStorage is
//   persistent).
//
// A remote server: with the websocket option the client also gets the
// WebSocket driver (net_websocket.ts), and headless_connect joins a room.
// A room runs in real time, so such a client is stepped on the wall clock
// (headless_run), not as fast as it can go:
//
//   await headless_init(contentGame, { websocket: true });
//   await headless_connect('ws://127.0.0.1:27500'); // sv.active stays false
//   await headless_run(5);                          // 5 s of play
//
// The room needs the same map data as the client's paks.
//
// Waiting for a level: the map, changelevel, load and connect commands fetch
// a file that isn't mounted yet with COM_EnsureFile and re-issue themselves
// when the promise resolves (host_cmd.ts, cl_parse.ts). A file in the mounted
// pak is found at once, so such a map signs on within a few frames, but the
// caller must still yield to the event loop between frames while a level
// loads, or those promises never run. headless_map and headless_wait_signon
// do that (a macrotask between frames) and give up after max_frames.
//
// Console output goes to console.log (Sys_Printf), so stdout is not free for
// a protocol: a stdio server has to redirect console.log.
//
// The process holds one host: Host_Init can't run twice.

import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../core/common/common.ts";
import { COM_GameDirIsValid } from "../platform/sys.ts";
import {
  COM_AddGameDirectory,
  COM_AddPack,
  COM_AddPakSequence,
  COM_FetchPak,
  COM_GameDirPathExists,
  COM_SetLooseFileBasePaths,
  COM_UserFiles,
  COM_UserPaks,
} from "../core/pak/pak.ts";
import { type ServerWorker, ServerWorker_Start } from "./server_worker_link.ts";
import type { SW_Mount } from "./server_worker_protocol.ts";
import { Host_Frame, Host_Init } from "../core/host/host.ts";
import { clHostRegister } from "../core/client/cl_host.ts";
import type { GameChoice } from "../core/game/game_module.ts";
import { cbufAddText } from "../core/console/cmd.ts";
import { Mod_SetLoadClientAssets } from "../core/model/mod_shared.ts";
import { cls } from "../core/client/client.ts";
import { ca_connected, SIGNONS } from "../core/host/client_host.ts";
import { NET_SetBrowserTransports } from "../core/net/net_main.ts";
import {
  WS_CanSendMessage,
  WS_CanSendUnreliableMessage,
  WS_CheckNewConnections,
  WS_Close,
  WS_Connect,
  WS_CreateRoom,
  WS_DefaultServer,
  WS_Init,
  WS_IsWebSocketURL,
  WS_Listen,
  WS_LobbyURL,
  WS_PageIsLocal,
  WS_QGetMessage,
  WS_QSendMessage,
  WS_QueryRooms,
  WS_RoomURL,
  WS_SearchForHosts,
  WS_SendUnreliableMessage,
  WS_ServerBase,
  WS_Shutdown,
  WS_ToWebSocketURL,
} from "../platform/browser/net/net_websocket.ts";
import { VID_Init, VID_Shutdown } from "../platform/browser/vid.ts";
import { d_8to24table, vid } from "../platform/vid_state.ts";
import {
  IN_Commands,
  IN_Init,
  IN_RequestPointerLock,
  IN_Shutdown,
  IN_UpdateTouch,
} from "../platform/browser/in_web.ts";
import {
  Autosave_Consume,
  Autosave_OfferDecision,
  Autosave_ReadMeta,
  AUTOSAVE_SLOT,
  Autosave_WriteMeta,
} from "../platform/browser/autosave.ts";
import {
  GD_BASE_PAK,
  GD_DATA_DIR,
  GD_GameBaseDirectory,
  GD_PAK_PATH,
  GD_PAK_SEQUENCE,
} from "../../gamedata/game_data.ts";
import { host_timing } from "../core/host/host_state.ts";

// One host frame per 72 Hz game tick. The margin keeps a frame whose summed
// realtime came out a rounding error short of 1/72 from being skipped (with
// host_maxfps 72 or below) or from running no tick (above 72).
export const HEADLESS_FRAMETIME = 1 / 72 + 1e-9;

// The browser's static/ (id1's loose files) is the data folder's id1/ here
const STATIC_DIR = GD_DATA_DIR + "id1/";

let headless_initialized = false;
let headless_serverworker: ServerWorker | null = null;

/**
 * The server Worker headless_init started (opts.server_worker), or null.
 * A test stops it (stop()) when it is done, so its port and thread end.
 */
export function headless_server_worker(): ServerWorker | null {
  return headless_serverworker;
}

/** headless_init's and headless_search_paths' options (see headless_init). */
export interface HeadlessOptions {
  pak?: string;
  pak_sequence?: boolean;
  base?: string;
  argv?: string[];
  game_dirs?: string[];
  websocket?: boolean;
  server_worker?: boolean;
}

/**
 * The client's WebSocket driver alone, as app/net_browser.ts registers it
 * for a page (no WebTransport, WebRTC or Turnstile). Before NET_Init.
 */
function _registerWebSocket() {
  NET_SetBrowserTransports({
    ws: {
      available: () => typeof WebSocket !== "undefined",
      driver: {
        name: "WebSocket",
        initialized: false,
        Init: WS_Init,
        Listen: WS_Listen,
        SearchForHosts: WS_SearchForHosts,
        Connect: WS_Connect,
        CheckNewConnections: WS_CheckNewConnections,
        QGetMessage: WS_QGetMessage,
        QSendMessage: WS_QSendMessage,
        SendUnreliableMessage: WS_SendUnreliableMessage,
        CanSendMessage: WS_CanSendMessage,
        CanSendUnreliableMessage: WS_CanSendUnreliableMessage,
        Close: WS_Close,
        Shutdown: WS_Shutdown,
      },
      queryRooms: WS_QueryRooms,
      createRoom: WS_CreateRoom,
      isWebSocketURL: WS_IsWebSocketURL,
      toWebSocketURL: WS_ToWebSocketURL,
      defaultServer: WS_DefaultServer,
      pageIsLocal: WS_PageIsLocal,
      serverBase: WS_ServerBase,
      lobbyURL: WS_LobbyURL,
      roomURL: WS_RoomURL,
    },
  });
}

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
 * Installs the browser globals Host_Init and the frame loop reach for: a
 * window and document with fake elements, and an in-memory localStorage.
 * An existing window or document is kept. localStorage is always replaced,
 * since Deno's own persists to disk.
 */
export function headless_install_globals(): void {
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

// headless_init's message for an id1 pak it couldn't load
function _pakMissing(pak: string): string {
  return "headless_init: could not load " + pak +
    (pak === GD_BASE_PAK ? " (run deno task base-build)" : "");
}

/** Where the headless host finds its game data (headless_search_paths). */
export interface HeadlessSearchPaths {
  pak: string;
  pak_sequence: boolean;
  argv: string[];
  game_dirs: string[];
  loose_dirs: string[];
}

/**
 * What headless_init mounts for opts (see there), worked out without
 * touching the file system: { pak, pak_sequence, argv (com_argv, "quake"
 * first), game_dirs (in mount order), loose_dirs (in search order, each
 * ending in '/') }. Throws on a -game name that isn't one path component.
 * The mission packs' arguments are the installed content's (COM_SetContent).
 */
export function headless_search_paths(
  opts: HeadlessOptions = {},
): HeadlessSearchPaths {
  const base = opts.base !== undefined ? _trimSlash(opts.base) : null;
  const pak = opts.pak !== undefined ?
    opts.pak :
    (base !== null ? base + "/id1/pak0.pak" : GD_PAK_PATH);
  const pak_sequence = opts.pak_sequence !== undefined ?
    opts.pak_sequence :
    (base !== null || (opts.pak === undefined && GD_PAK_SEQUENCE));
  const argv = ["quake", ...(opts.argv !== undefined ? opts.argv : [])];
  const basedir = base !== null ? base : GD_GameBaseDirectory(pak);

  // common.c COM_InitFilesystem: rogue, hipnotic, quoth, then each -game
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] !== "-game") continue;
    const name = argv[i + 1];
    if (name === undefined || COM_GameDirIsValid(name) === false) {
      throw new Error("headless_init: bad -game directory " + name);
    }
  }
  const gameDirs = comGameDirArgs(argv).map((name) => basedir + "/" + name);
  for (const dir of opts.game_dirs !== undefined ? opts.game_dirs : []) {
    gameDirs.push(_trimSlash(dir));
  }

  // Loose files: the game directories (last mounted first), then next to
  // the pak, then the data folder's id1/ when the pak is in another layout
  const loose_dirs = [
    ...gameDirs.toReversed().map((dir) => dir + "/"),
    pak.slice(0, pak.lastIndexOf("/") + 1),
  ];
  if (base !== null) loose_dirs.push(STATIC_DIR);

  return { pak, pak_sequence, argv, game_dirs: gameDirs, loose_dirs };
}

/**
 * Starts the host: mounts the game data, runs Host_Init (quake.rc included,
 * minus its demo loop) and turns the 3D view off. Resolves once the host is
 * ready for commands and frames.
 *
 * choice: the game to run and its content: contentGame, which the mounted
 *   paks name, or a fixedGame (src/app/client_games.ts).
 * opts.pak: path of the pak to mount (default gamedata/game_data.ts's GD_PAK, the
 *   repository's data, or <opts.base>/id1/pak0.pak). Only that file is
 *   mounted, so a local pak1.pak doesn't change what runs, unless
 *   opts.pak_sequence is true (then pak1.pak, pak2.pak... next to it are
 *   mounted too, as the browser does). It defaults to GD_PAK_SEQUENCE for
 *   the default pak.
 * opts.base: a basedir holding id1/ and the game directories, such as
 *   <data>/rerelease (the 2021 rerelease's layout; src/app/main.ts's ?base=) or
 *   GD_ICARO_DIR (Icaro's own base). The pak then defaults to
 *   <base>/id1/pak0.pak, with pak_sequence defaulting to true. Without it, the basedir is the pak's directory, or its parent when
 *   that directory is named id1 (as game_server.ts resolves it).
 * opts.argv: extra command-line arguments (com_argv), e.g. ['-nomonsters'].
 *   As in common.c COM_InitFilesystem, -rogue, -hipnotic, -quoth and each
 *   -game <dir> mount <basedir>/<name>, in that order, after id1 (common.ts
 *   COM_GameDirArgs). They also set the mission-pack flags (-quoth and
 *   -game quoth set hipnotic, as in QuakeSpasm).
 * opts.game_dirs: further game directories (paths), mounted after those in
 *   list order, so each is searched before the ones before it.
 * opts.websocket: also register the client's WebSocket driver, for
 *   headless_connect. Off by default (loopback only).
 * opts.server_worker: run the server in a module Worker
 *   (server_worker_link.ts), as a page with host_serverworker 1 does; the
 *   frames then need the event loop between them for its replies.
 *
 * Every game directory must exist, with or without paks (pak0.pak, pak1.pak...
 * are mounted if there). All of them are mounted before Host_Init, which loads
 * gfx.wad, the palette and quake.rc from the search path. A game directory's
 * loose files come before its own paks, the last mounted directory first
 * (Quakespasm-Spiked COM_FindFile). Loose files outside them are looked up
 * after every pak: next to the pak when it isn't mounted as a directory, then
 * in the data folder's id1/ when opts.base is set (as src/app/main.ts does
 * with static/).
 */
export async function headless_init(
  choice: GameChoice,
  opts: HeadlessOptions = {},
): Promise<void> {
  if (headless_initialized === true) {
    throw new Error("headless_init: the host is already running");
  }

  // before the arguments are read: it names the mission packs
  comSetContent(choice.content);
  const { pak, pak_sequence, argv, game_dirs, loose_dirs } =
    headless_search_paths(opts);

  headless_initialized = true;

  headless_install_globals();
  comInitArgv(argv);

  if (pak_sequence === true) {
    if (await COM_AddPakSequence(pak) === 0) {
      throw new Error(_pakMissing(pak));
    }
  } else {
    const pack = await COM_FetchPak(pak, pak.slice(pak.lastIndexOf("/") + 1));
    if (pack === null) throw new Error(_pakMissing(pak));
    COM_AddPack(pack);
  }
  for (const dir of game_dirs) {
    if (
      await COM_AddGameDirectory(dir) === 0 &&
      await COM_GameDirPathExists(dir) === false
    ) {
      throw new Error("headless_init: " + dir + " not found");
    }
  }

  COM_SetLooseFileBasePaths(loose_dirs);
  const { game, clientGame } = choice.choose();

  // No renderer (decision 4): no draw data, external skins, .lit or MD5
  Mod_SetLoadClientAssets(false);
  const clhost = clHostRegister({
    vid,
    renderer: null,
    // The game's client half: its menus, HUD and temp entities
    game: clientGame,
    getPaletteTable: () => d_8to24table,
    VID_Init: (palette, gammaparm) =>
      VID_Init(palette, gammaparm, { headless: true }),
    VID_Shutdown,
    IN_Init,
    IN_Commands,
    IN_UpdateTouch,
    IN_RequestPointerLock,
    IN_Shutdown,
    autosave: {
      Autosave_Consume,
      Autosave_OfferDecision,
      Autosave_ReadMeta,
      AUTOSAVE_SLOT,
      Autosave_WriteMeta,
    },
  });

  if (opts.websocket === true) _registerWebSocket();

  if (opts.server_worker === true) {
    const mounts: SW_Mount[] = [{
      kind: pak_sequence === true ? "sequence" : "pak",
      url: pak,
    }];
    for (const path of game_dirs) mounts.push({ kind: "gamedir", path });
    const serverWorker = await ServerWorker_Start({
      baseURL: "",
      argv,
      game: game.name,
      mounts,
      userPaks: COM_UserPaks(),
      userFiles: COM_UserFiles(),
      looseDirs: loose_dirs,
    });
    if (typeof serverWorker === "string") {
      throw new Error(
        "headless_init: the server Worker didn't start: " + serverWorker,
      );
    }
    serverWorker.install();
    headless_serverworker = serverWorker;
  }

  await Host_Init(
    { argv, argc: argv.length, basedir: "" },
    game,
    clhost,
  );
  if (headless_serverworker !== null) headless_serverworker.afterHostInit();

  // quake.rc ends in startdemos; as with +map, the demo loop never starts
  cls.demonum = -1;
}

/**
 * Runs one host frame, dt seconds of game time later (default one 1/72 s
 * frame). Returns false when _Host_FilterTime skipped it (dt below
 * 1/host_maxfps); the time still counts toward the next frame.
 */
export function headless_frame(dt = HEADLESS_FRAMETIME): boolean {
  const before = host_timing.host_framecount;
  Host_Frame(dt);
  return host_timing.host_framecount !== before;
}

const _nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Steps frames, yielding to the event loop between them, until the client
 * has all its signon messages (cls.signon === SIGNONS). Use it after a level
 * change the game started (changelevel, a reconnect). Resolves with the
 * number of frames run; rejects after max_frames.
 */
export async function headless_wait_signon(
  max_frames = 1000,
  dt = HEADLESS_FRAMETIME,
): Promise<number> {
  for (let frames = 0; frames < max_frames; frames++) {
    if (cls.signon === SIGNONS) return frames;
    headless_frame(dt);
    await _nextTask();
  }
  if (cls.signon === SIGNONS) return max_frames;
  throw new Error(
    "headless_wait_signon: no signon after " + max_frames + " frames",
  );
}

/**
 * Starts a new game on the named map and resolves, with the number of frames
 * run, once the client has signed on to it. The signon count has to drop
 * first, so a client already in a level doesn't count as ready on the old
 * one while the map file is fetched. That relies on signon taking more than
 * one frame, as it does over loopback (one signon reply per frame). Rejects after max_frames (a missing map,
 * or a Host_Error while spawning, which the frame loop prints and swallows).
 */
export async function headless_map(
  name: string,
  max_frames = 1000,
  dt = HEADLESS_FRAMETIME,
): Promise<number> {
  if (/["\s;]/.test(name) === true) {
    throw new Error("headless_map: bad map name " + JSON.stringify(name));
  }
  cbufAddText("map " + name + "\n");
  for (let frames = 0; frames < max_frames; frames++) {
    headless_frame(dt);
    await _nextTask();
    if (cls.signon !== SIGNONS) {
      return frames + 1 +
        await headless_wait_signon(max_frames - frames - 1, dt);
    }
  }
  throw new Error(
    "headless_map: " + name + " did not start after " + max_frames + " frames",
  );
}

/**
 * Steps frames on the wall clock, about one per frametime (default 1/72 s)
 * with the measured time as dt, until until() is true or seconds have passed.
 * Returns whether until() was met. For a client of a server in another
 * process, which runs in real time: headless_wait_signon's unpaced frames
 * would run out before it answers, and put the client's clock far ahead of
 * the server's. A longer frametime stands in for a device that draws slower.
 */
export async function headless_run(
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
    headless_frame((now - last) / 1000);
    last = now;
  }
  return true;
}

/**
 * Connects to a server's ws:// or wss:// address (headless_init needs the
 * websocket option) and resolves once the client has signed on. Rejects
 * after timeout_seconds.
 */
export async function headless_connect(
  url: string,
  timeout_seconds = 30,
): Promise<void> {
  if (WS_IsWebSocketURL(url) === false || /["\s;]/.test(url) === true) {
    throw new Error("headless_connect: bad address " + JSON.stringify(url));
  }
  cbufAddText('connect "' + url + '"\n');
  // Runs the command, whose clDisconnect leaves any level already running
  headless_frame();
  const signed_on = await headless_run(
    timeout_seconds,
    () => cls.state === ca_connected && cls.signon === SIGNONS,
  );
  if (signed_on === false) {
    throw new Error(
      "headless_connect: no signon from " + url + " after " + timeout_seconds +
        " s",
    );
  }
}
