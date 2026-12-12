// Origin: Icaro; WinQuake/sys_win.c
// The engine half of the browser entry point (main.ts): everything that runs
// once a person has passed the intro page. main.ts starts loading this module
// as soon as the page does, but awaits it only after introGate, so the intro
// page is drawn without waiting for the engine, three.js and the game modules
// to download, parse and run. Equivalent to the rest of
// WinQuake/sys_win.c WinMain() + main() after the arguments are known.

import { sysError, sysPrintf } from "../platform/sys.ts";
import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../core/common/common.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import {
  host_maxfps,
  hostInit,
  hostSetConfigDoneCallback,
} from "../core/host/host.ts";
import { clHostRegister } from "../core/client/cl_host.ts";
import { hostSetGameSwitcher } from "../core/host/host_cmd.ts";
import {
  urlCfgGameSwitchSearch,
  urlCfgLobbyPrompt,
} from "../platform/browser/url_config.ts";
import { gameClientState } from "../core/game/game_client.ts";
import type { ClientPic } from "../core/game/game_module.ts";
import { contentGame } from "./client_games.ts";
import { hostGuardCreate } from "./host_guard.ts";
import {
  cvarRegisterVariable,
  cvarSetTransient,
} from "../core/console/cvar.ts";
import { conPrintf } from "../core/console/console.ts";
import {
  COM_ENGINE_PAK_URL,
  comAddEnginePak,
  comAddGameDirectory,
  comAddPakSequence,
  comFindFile,
  comGameDirPathExists,
  comSetLooseFileBasePaths,
  comUserFiles,
  comUserPaks,
} from "../core/pak/pak.ts";
import { pakDropPrefetched } from "../platform/pak_prefetch.ts";
import {
  host_serverworker,
  type ServerWorker,
  serverWorkerStart,
  serverWorkerWanted,
} from "./server_worker_link.ts";
import type { SWMount } from "./server_worker_protocol.ts";
import { scrModalMessage, scrSetA11yHook } from "../core/draw/gl_screen.ts";
import { clSetPrintHook } from "../core/client/cl_parse.ts";
import { keyState } from "../core/keys/key_state.ts";
import { key_menu } from "../platform/ports/input_port.ts";
import { ca_connected, SIGNONS } from "../core/host/client_host.ts";
import {
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
} from "../core/common/engine_defs.ts";
import {
  a11yCenterPrint,
  a11yFrame,
  a11yInit,
  a11yPrompt,
  a11yServerPrint,
} from "../platform/browser/a11y_mirror.ts";
import type { A11yGame } from "../platform/browser/a11y_mirror.ts";
import { cbufAddText } from "../core/console/cmd.ts";
import {
  netAcceptLobby,
  netLobbyJoinURL,
  netLobbyServer,
  netUnconfirmedLobby,
} from "../core/net/net_main.ts";
import { netRegisterBrowserTransports } from "./net_browser.ts";
import { cl, cls } from "../core/client/client.ts";
import { sv } from "../core/server/server.ts";
import { rCreateBrowserRenderer } from "./render_browser.ts";
import {
  vidInit,
  vidSetRendererOverride,
  vidShutdown,
} from "../platform/browser/vid.ts";
import {
  vidStartFrameLoop,
  vidUncappedInterval,
} from "../platform/browser/vid_vsync.ts";
import { drawCachePicFromPNG } from "../core/draw/gl_draw.ts";
import "../platform/browser/gl_contextloss.ts";
import { isXRActive, xrInit } from "../platform/browser/webxr.ts";
import {
  inCommands,
  inInit,
  inRequestPointerLock,
  inShutdown,
  inUpdateTouch,
} from "../platform/browser/in_web.ts";
import { rtcLobbyServerShutdown } from "../platform/browser/net/net_rtclobby.ts";
import {
  AUTOSAVE_SLOT,
  autosaveConsume,
  autosaveOfferDecision,
  autosaveReadMeta,
  autosaveWriteMeta,
} from "../platform/browser/autosave.ts";
import { hostHiddenInit } from "../platform/browser/host_hidden.ts";
import "../platform/browser/csprogs_cache.ts"; // registers the downloaded-program cache
import "../platform/browser/uri_fetch.ts"; // registers the client program's HTTP requests
import "../platform/browser/shell_web.ts"; // registers the client program's clipboard and window title
import { udInit, udMountPaks } from "../platform/browser/userdata.ts";
import { fontCanvasBackend } from "../platform/browser/font_canvas.ts";
import { csqcFontSetBackend } from "../core/client/cl_csqc_font.ts";
import { webmcp, webMcpSync } from "../platform/browser/webmcp.ts";
import type { WebMCPApi } from "../platform/browser/webmcp.ts";
import {
  cdAudioInit,
  cdAudioSetTrackURLProvider,
  cdAudioShutdown,
  cdAudioTrackURLs,
  cdAudioUpdate,
} from "../platform/browser/audio/cd_audio.ts";
import {
  agentAttach,
  agentAttack,
  agentCleanText,
  agentCommand,
  agentDetach,
  agentGoto,
  agentHelp,
  agentKey,
  agentLockstep,
  agentMenu,
  agentMenuSelect,
  agentMode,
  agentNewGame,
  agentObserve,
  agentRLObserve,
  agentRLSpec,
  agentRLStep,
  agentScreenRGBA,
  agentScreenshot,
  agentStep,
  agentTurnTo,
  agentUIText,
  agentUse,
  agentViewBuffers,
} from "../core/agent/agent.ts";
import { d8to24table, vid, vidState } from "../platform/vid_state.ts";
import type { RendererLike } from "../platform/vid_state.ts";
import type { DesktopSessionConfig } from "../platform/desktop/adapter.ts";
import type { URLCfgConfig } from "../platform/browser/url_config.ts";

declare global {
  interface Window {
    /** The agent API (agentAPI) */
    icaro: ReturnType<typeof agentAPI>;
    // Set for debugging from the browser's console (engineStart)
    Cbuf_AddText: typeof cbufAddText;
    cls: typeof cls;
    cl: typeof cl;
    sv: typeof sv;
    scene: unknown;
  }
}

/** What engineStart needs from main.ts. */
interface EngineStartArgs {
  /** what desktopInit returned (null in a standard browser tab) */
  desktop: DesktopSessionConfig | null;
  /** urlCfgParse's result */
  urlCfg: URLCfgConfig;
  /** the page's URLSearchParams */
  urlParams: URLSearchParams;
  /** the content base the intro page chose */
  base: string | null;
  /** urlCfgBaseDirs(base) */
  basedir: string;
  id1dir: string;
  /** the engine's command line */
  argv: string[];
}

/** The renderer, which vidInit has made by the time anything asks. */
function engineRenderer(): RendererLike {
  if (vidState.renderer === null) throw new Error("no renderer yet");
  return vidState.renderer;
}

// The page's canvas: the browser's renderer is three's, whose domElement is
// one. The port types it without the DOM (vid_state.ts RendererLike)
function engineCanvas(): HTMLCanvasElement {
  return engineRenderer().domElement as HTMLCanvasElement;
}

/** Whether a game (not a demo) is running: what a PWA relaunch asks. */
export function engineIsPlaying(): boolean {
  return cls.state === ca_connected && cls.demoplayback === false;
}

/**
 * Registers or removes the WebMCP tools when the webmcp cvar changes (it is 0
 * by default, so nothing is registered until the player opts in).
 */
function webMcpFrame() {
  // WebMCP checks goto's pos only for its length, so its type is looser than
  // agentGoto's; any page script can pass window.icaro.goto the same
  const result = webMcpSync(window.icaro as WebMCPApi, webmcp.value !== 0);
  if (result === null) return;
  if (result.enabled === false) {
    conPrintf("WebMCP: %d agent tools removed\n", result.registered);
  } else if (result.supported === false) {
    conPrintf("WebMCP: this browser has no document.modelContext\n");
  } else {
    conPrintf("WebMCP: %d agent tools registered\n", result.registered);
  }
}

// What the accessibility mirror (src/platform/browser/a11y_mirror.ts) reads
const a11ySources = {
  menuOpen: () => keyState.keyDest === key_menu,
  menu: () => {
    const client = gameClientState.client;
    const state = client !== null ? client.menuState() : null;
    const open = agentMenu();
    return {
      // A menu without row labels has only its name, in the ui= line
      menu: open !== null ?
        open.menu :
        /^ui=menu:(\w+)/.exec(agentUIText())?.[1] ?? "",
      cursor: state !== null ? state.cursor : -1,
      grab: state !== null && state.grab,
      rows: open !== null ? open.rows : null,
    };
  },
  game: (out: A11yGame) => {
    const inLevel = cls.state === ca_connected && cls.signon === SIGNONS &&
      cls.demoplayback === false;
    out.level = inLevel ? cl.worldmodel : null;
    out.title = cl.levelname;
    out.map = cl.worldmodel !== null ? cl.worldmodel.name : "";
    out.health = cl.stats[STAT_HEALTH];
    out.intermission = cl.intermission;
    out.kills = cl.stats[STAT_MONSTERS];
    out.monsters = cl.stats[STAT_TOTALMONSTERS];
    out.secrets = cl.stats[STAT_SECRETS];
    out.totalSecrets = cl.stats[STAT_TOTALSECRETS];
  },
  demo: () => cls.demoplayback === true,
  clean: agentCleanText,
};

// The screen reader's view of the game and menus. Set up before the first
// frame, so its live regions are in the page before anything is said
function a11yStart() {
  a11yInit(a11ySources);
  scrSetA11yHook((str, prompt) =>
    prompt ? a11yPrompt(str) : a11yCenterPrint(str)
  );
  clSetPrintHook(a11yServerPrint);
}

/**
 * Decodes a PNG in the mounted paks, for GameClient.loadPics. Null when there
 * is no such file or it can't be decoded.
 */
async function engineLoadPNGPic(path: string): Promise<ClientPic> {
  const file = comFindFile(path);
  // comAddEnginePak has already warned about a pak that didn't load
  if (file === null) return null;
  const url = URL.createObjectURL(
    // a pak file's own bytes, never a SharedArrayBuffer's
    new Blob([file.data as Uint8Array<ArrayBuffer>], { type: "image/png" }),
  );
  try {
    return await drawCachePicFromPNG(path, url);
  } catch {
    sysPrintf("Warning: Could not decode %s\n", path);
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const parms = {
  basedir: ".",
  argc: 0,
  argv: [] as string[],
};

// window.icaro: the agent API. Always present; it does nothing until called.
function agentAPI() {
  return Object.freeze({
    help: () => agentHelp(),
    attach: (mode = "lockstep") => agentAttach(mode),
    detach: () => agentDetach(),
    mode: () => agentMode(),
    new_game: (map = "lq_e1m1", skill = 1) => agentNewGame(map, skill),
    step: (action = {}, tics = 1, opts = {}) => agentStep(action, tics, opts),
    goto: (target: Parameters<typeof agentGoto>[0], opts = {}) =>
      agentGoto(target, opts),
    turn_to: (target: Parameters<typeof agentTurnTo>[0], opts = {}) =>
      agentTurnTo(target, opts),
    attack: (target: Parameters<typeof agentAttack>[0], opts = {}) =>
      agentAttack(target, opts),
    use: (target = null, opts = {}) => agentUse(target, opts),
    observe: (opts = {}) => agentObserve(opts),
    rl_spec: (opts = {}) => agentRLSpec(opts),
    rl_observe: (opts = {}) => agentRLObserve(opts),
    rl_step: (
      action: Parameters<typeof agentRLStep>[0],
      tics: Parameters<typeof agentRLStep>[1],
      opts = {},
    ) => agentRLStep(action, tics, opts),
    cmd: (text: unknown) => agentCommand(text),
    key: (name: string, count = 1) => agentKey(name, count),
    menu: (label: unknown) => agentMenuSelect(label),
    menu_rows: () => agentMenu(),
    screenshot: (width = 320) => agentScreenshot(engineCanvas(), width),
    view_buffers: (width = 84, height = 0) => agentViewBuffers(width, height),
    screen_rgba: (width = 84, height = 0, overlay = true) =>
      agentScreenRGBA(engineCanvas(), overlay === true, width, height),
  });
}

/**
 * Starts the engine. main.ts has parsed the URL, run the desktop bridge and
 * waited for the intro page; this loads the paks, starts the host and the
 * frame loop.
 */
export async function engineStart(
  { desktop, urlCfg, urlParams, base, basedir, id1dir, argv }: EngineStartArgs,
): Promise<void> {
  if (desktop !== null && desktop.renderer !== null) {
    vidSetRendererOverride(desktop.renderer);
  }

  // Time since navigation (module download and parse) is this mark's start
  perfMark("engine-start");
  parms.argv = argv;
  parms.argc = parms.argv.length;
  comSetContent(contentGame.content);
  comInitArgv(parms.argv);

  // ?cfg.<cvar>= settings (transient, never saved) and trusted desktop CLI
  // +cvar/+cmd commands run once quake.rc and the saved config have finished.
  const desktopCommands = desktop !== null ? desktop.startupCommands : [];
  if (urlCfg.cvars.length > 0 || desktopCommands.length > 0) {
    hostSetConfigDoneCallback(() => {
      for (const [name, value] of urlCfg.cvars) {
        cvarSetTransient(name, value);
        conPrintf('Link set %s "%s" (not saved)\n', name, value);
      }
      for (const command of desktopCommands) {
        cbufAddText(command + "\n");
      }
    });
  }

  // index.html's <progress>. Each pak reports its own fraction, 0 to 1.
  const loadingProgress = document.getElementById("loading-progress");
  const loadingOverlay = document.getElementById("loading");

  const setProgress = (value: number) => {
    if (loadingProgress instanceof HTMLProgressElement) {
      loadingProgress.value = value;
    }
  };

  // The player's own paks (id1's pak0.pak and pak1.pak, mission packs,
  // rerelease), copied into this browser's storage from the Game data
  // panel, load in place of the URL the game would fetch: the site serves
  // no pak of id's (see src/platform/browser/userdata.ts)
  await udMountPaks();
  perfMark("paks-start");

  // Icaro's own files, below every game's (a missing one only warns)
  await comAddEnginePak(COM_ENGINE_PAK_URL);

  // Load id1's pak0.pak, then pak1.pak (registered) and so on if present.
  // LibreQuake (?base=librequake) has no paks, only loose files.
  sysPrintf("Loading pak files...\n");
  const pakCount = await comAddPakSequence(
    id1dir + "/pak0.pak",
    setProgress,
  );
  if (pakCount > 0) {
    sysPrintf(pakCount + " pak file(s) loaded\n");
  } else {
    if (base === "icaro") {
      sysPrintf(
        "Warning: Icaro's base pak (" + id1dir + "/pak0.pak) did not load\n",
      );
    } else if (base !== "librequake") {
      sysPrintf(
        "Warning: id's pak0.pak is not in this browser - add it in " +
          "Options, Game data\n",
      );
    }
  }

  // common.c COM_InitFilesystem: the mission pack's or -game directory
  // after id1, so its progs.dat, gfx.wad and maps are found first. Taken
  // from the arguments, not Quake's flags: -quoth sets the hipnotic flag but
  // mounts only quoth. A directory needs no pak0.pak (Quakespasm-Spiked
  // comAddGameDirectory), but HTTP has no directory listing, so it must
  // answer a pak0.pak, its listing of loose files or a progs.dat: a mistyped
  // name doesn't quietly play id1 (Ironwail stops on a missing directory
  // too).
  const gameDirs = [];
  for (const dir of comGameDirArgs(parms.argv)) {
    const path = basedir + "/" + dir;
    if (
      await comAddGameDirectory(path, setProgress) === 0 &&
      await comGameDirPathExists(path) === false
    ) {
      sysError(
        path + " not found. The game directory " + dir +
          " needs a pak0.pak, a progs.dat or maps there.",
      );
    }
    gameDirs.push(path);
  }

  // what the launcher fetched and this launch didn't use (another base)
  pakDropPrefetched();
  perfMeasure("paks", "paks-start");
  const { game, clientGame } = contentGame.choose();

  // Where a loose file in no pak is asked for: the game directories, then
  // id1's (each mounted with its loose files above its paks, as listed by
  // the web server), then static/ where this port has always kept custom
  // maps, below every pak
  const looseDirs = [...gameDirs, id1dir];
  if (id1dir !== "static") looseDirs.push("static");
  comSetLooseFileBasePaths(looseDirs.map((dir) => dir + "/"));

  // CD tracks play from music/trackNN.<ext> (QuakeSpasm/Ironwail
  // BGM_PlayCDtrack), looked up in the game directory first, then in
  // id1's (static/, or static/rerelease/id1)
  const musicDirs = [...gameDirs, id1dir];
  cdAudioSetTrackURLProvider((track) => cdAudioTrackURLs(track, musicDirs));

  // docs/design/server-worker.md: host_serverworker 1 (or ?serverworker=1)
  // runs the local server in a Worker that mounts what this page did.
  // Registered here, the cvar has its saved value already. Not on desktop
  // yet, whose files the Worker can't fetch the page's way.
  cvarRegisterVariable(host_serverworker);
  // The console prints only from hostInit on, so why the server stays on
  // the page waits for it
  let serverWorker: ServerWorker | null = null;
  const wanted = serverWorkerWanted({
    url: urlCfg.serverWorker,
    agent: urlCfg.agent !== null,
  });
  let serverWorkerNote = wanted.why;
  if (wanted.use === true && desktop !== null) {
    // The default asks for it, so the desktop app says nothing
    serverWorkerNote = null;
  } else if (wanted.use === true) {
    const mounts: SWMount[] = [
      { kind: "engine", url: COM_ENGINE_PAK_URL },
      { kind: "sequence", url: id1dir + "/pak0.pak" },
    ];
    for (const path of gameDirs) mounts.push({ kind: "gamedir", path });
    const started = await serverWorkerStart({
      baseURL: location.href,
      argv: parms.argv,
      game: game.name,
      mounts,
      userPaks: comUserPaks(),
      userFiles: comUserFiles(),
      looseDirs,
    });
    if (typeof started === "string") {
      serverWorkerNote = "its Worker didn't start (" + started + ")";
      sysPrintf("Server Worker didn't start: %s\n", started);
    } else {
      serverWorker = started;
      serverWorker.install();
    }
  }

  // Register browser remote transports and client host before hostInit
  netRegisterBrowserTransports();
  // The Renderer port (docs/design/engine-interfaces.md 2.5), plus the three.js
  // camera and scene for WebXR. Not `renderer`: that is vid.ts's device.
  const browserRenderer = rCreateBrowserRenderer();
  const clhost = clHostRegister({
    vid,
    renderer: browserRenderer.renderer,
    // The game's client half: its menus, HUD and temp entities
    game: clientGame,
    getPaletteTable: () => d8to24table,
    vidInit,
    vidShutdown,
    inInit,
    inCommands,
    inUpdateTouch,
    inRequestPointerLock,
    inShutdown,
    cdAudioInit,
    cdAudioUpdate,
    cdAudioShutdown,
    isXRActive,
    rtcLobbyServerShutdown,
    autosave: {
      autosaveConsume,
      autosaveOfferDecision,
      autosaveReadMeta,
      AUTOSAVE_SLOT,
      autosaveWriteMeta,
    },
  });

  // `game <dir>` reloads the page (host_cmd.ts hostGameF). Not on desktop:
  // its command line, not the URL, picks the game (main.ts).
  if (desktop === null) {
    hostSetGameSwitcher((dirs) => {
      location.assign(urlCfgGameSwitchSearch(location.search, base, dirs));
    });
  }

  // Opt-in WebMCP (webmcp.ts): registered before hostInit so its saved
  // value is loaded before the config runs
  cvarRegisterVariable(webmcp);

  perfMark("host-init-start");
  await hostInit(parms, game, clhost);
  if (serverWorker !== null) serverWorker.afterHostInit();
  if (serverWorkerNote !== null) {
    conPrintf("The server runs on the page: %s\n", serverWorkerNote);
  }
  perfMeasure("host-init", "host-init-start");
  udInit();
  csqcFontSetBackend(fontCanvasBackend); // CSQC's loadfont

  // Remove loading overlay
  if (loadingOverlay) {
    loadingOverlay.remove();
  }

  const gameClient = gameClientState.client;
  if (gameClient !== null) await gameClient.loadPics(engineLoadPNGPic);

  // Check URL parameters for auto-join
  const roomId = urlParams.get("room");
  const autoJoin = (): void => {
    if (!roomId) return;
    // ?server= or the default lobby, over WebTransport or WebSocket
    // (see netUseWebSocket). netLobbyServer checks the lobby and
    // netLobbyJoinURL encodes the room id, so a crafted link can't end
    // the quoted argument and run commands.
    const connectUrl = netLobbyJoinURL(netLobbyServer(), roomId);
    if (connectUrl !== null) {
      sysPrintf("Auto-joining room: %s\n", roomId);
      cbufAddText('connect "' + connectUrl + '"\n');
    } else {
      sysPrintf(
        "Not auto-joining: ?server= is not a valid lobby address (wts://, https://, or ws:// or wss:// with a path)\n",
      );
    }
  };

  // A link's own lobby is asked about first; until a yes, netLobbyServer
  // refuses it, to the menus too
  const linkLobby = netUnconfirmedLobby();
  if (linkLobby === null) {
    autoJoin();
  } else {
    scrModalMessage(urlCfgLobbyPrompt(linkLobby), (yes) => {
      if (yes !== true) {
        conPrintf("Not using the link's lobby; reload to be asked again\n");
        return;
      }
      netAcceptLobby(linkLobby);
      autoJoin();
    });
  }

  // Initialize WebXR (creates rig, offers VR session — must be after hostInit)
  xrInit(browserRenderer.scene);

  window.icaro = agentAPI();
  webMcpFrame();
  a11yStart();
  if (urlCfg.agent !== null) agentAttach(urlCfg.agent);
  if (urlCfg.map !== null && roomId === null) {
    agentNewGame(urlCfg.map, urlCfg.skill, urlCfg.listen !== null)
      .catch((e) => console.error(e));
  }

  // Expose for debugging
  window.Cbuf_AddText = cbufAddText;
  window.cls = cls;
  window.cl = cl;
  window.sv = sv;
  window.scene = browserRenderer.scene;
  Object.defineProperty(window, "camera", {
    get: () => browserRenderer.camera,
  });
  Object.defineProperty(window, "renderer", {
    get: () => vidState.renderer,
  });

  let oldtime = performance.now() / 1000;

  // The browser's frame loop (agent lockstep runs its own tics, and its
  // callers get their errors). vidStartFrameLoop
  // drives it from renderer.setAnimationLoop (requestAnimationFrame, which
  // Three.js swaps for the XR session's during WebXR) or, with vid_vsync 0,
  // from an uncapped loop (src/platform/browser/vid_vsync.ts). While a room's
  // host tab is hidden, or its animation frames stall,
  // src/platform/browser/host_hidden.ts runs the same function from a Worker's
  // ticks, so all of them share one clock.
  // timestamp is in ms; returns false when it ran no frame. host_guard.ts
  // keeps a throw from ending any of them.
  const guardedHostFrame = hostGuardCreate();
  const frame = function (timestamp: number) {
    const newtime = timestamp / 1000;
    const time = newtime - oldtime;
    // A frame's timestamp can be older than the last hidden tick, and a
    // switch between the vsync loops can hand over one a little older than
    // the last frame. Not false: the uncapped loop carries on.
    if (time < 0) return true;
    oldtime = newtime;

    // Before the lockstep check, so the webmcp cvar applies in lockstep too
    webMcpFrame();
    // Before it too: the menu is mirrored while an agent drives
    a11yFrame(timestamp);

    // In lockstep the agent runs the frames
    // (src/core/agent/agent_observe.ts agentStep)
    if (agentLockstep()) return false;

    return guardedHostFrame(time);
  };
  const loopFrame = hostHiddenInit(frame);
  vidStartFrameLoop(
    engineRenderer(),
    loopFrame,
    () => vidUncappedInterval(host_maxfps.value, cls.timedemo === true),
  );
}
