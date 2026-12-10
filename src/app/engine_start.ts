// Origin: Icaro; WinQuake/sys_win.c
// The engine half of the browser entry point (main.ts): everything that runs
// once a person has passed the intro page. main.ts starts loading this module
// as soon as the page does, but awaits it only after Intro_Gate, so the intro
// page is drawn without waiting for the engine, three.js and the game modules
// to download, parse and run. Equivalent to the rest of
// WinQuake/sys_win.c WinMain() + main() after the arguments are known.

import { Sys_Error, Sys_Printf } from "../platform/sys.ts";
import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../core/common/common.ts";
import { Perf_Mark, Perf_Measure } from "../platform/perf_marks.ts";
import {
  Host_Init,
  host_maxfps,
  Host_SetConfigDoneCallback,
} from "../core/host/host.ts";
import { clHostRegister } from "../core/client/cl_host.ts";
import { Host_SetGameSwitcher } from "../core/host/host_cmd.ts";
import {
  URLCfg_GameSwitchSearch,
  URLCfg_LobbyPrompt,
} from "../platform/browser/url_config.ts";
import { game_client_state } from "../core/game/game_client.ts";
import type { ClientPic } from "../core/game/game_module.ts";
import { contentGame } from "./client_games.ts";
import { HostGuard_Create } from "./host_guard.ts";
import {
  cvarRegisterVariable,
  cvarSetTransient,
} from "../core/console/cvar.ts";
import { conPrintf } from "../core/console/console.ts";
import {
  COM_AddEnginePak,
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_ENGINE_PAK_URL,
  COM_FindFile,
  COM_GameDirPathExists,
  COM_SetLooseFileBasePaths,
  COM_UserFiles,
  COM_UserPaks,
} from "../core/pak/pak.ts";
import { Pak_DropPrefetched } from "../platform/pak_prefetch.ts";
import {
  host_serverworker,
  type ServerWorker,
  ServerWorker_Start,
  ServerWorker_Wanted,
} from "./server_worker_link.ts";
import type { SW_Mount } from "./server_worker_protocol.ts";
import { SCR_ModalMessage, SCR_SetA11yHook } from "../core/draw/gl_screen.ts";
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
  A11y_CenterPrint,
  A11y_Frame,
  A11y_Init,
  A11y_Prompt,
  A11y_ServerPrint,
} from "../platform/browser/a11y_mirror.ts";
import type { A11yGame } from "../platform/browser/a11y_mirror.ts";
import { cbufAddText } from "../core/console/cmd.ts";
import {
  NET_AcceptLobby,
  NET_LobbyJoinURL,
  NET_LobbyServer,
  NET_UnconfirmedLobby,
} from "../core/net/net_main.ts";
import { NET_RegisterBrowserTransports } from "./net_browser.ts";
import { cl, cls } from "../core/client/client.ts";
import { sv } from "../core/server/server.ts";
import { R_CreateBrowserRenderer } from "./render_browser.ts";
import {
  VID_Init,
  VID_SetRendererOverride,
  VID_Shutdown,
} from "../platform/browser/vid.ts";
import {
  VID_StartFrameLoop,
  VID_UncappedInterval,
} from "../platform/browser/vid_vsync.ts";
import {
  Draw_CachePicFromPNG,
  Draw_GetOverlayCanvas,
} from "../core/draw/gl_draw.ts";
import "../platform/browser/gl_contextloss.ts";
import { isXRActive, XR_Init } from "../platform/browser/webxr.ts";
import {
  IN_Commands,
  IN_Init,
  IN_RequestPointerLock,
  IN_Shutdown,
  IN_UpdateTouch,
} from "../platform/browser/in_web.ts";
import { RTCLobby_ServerShutdown } from "../platform/browser/net/net_rtclobby.ts";
import {
  Autosave_Consume,
  Autosave_OfferDecision,
  Autosave_ReadMeta,
  AUTOSAVE_SLOT,
  Autosave_WriteMeta,
} from "../platform/browser/autosave.ts";
import { HostHidden_Init } from "../platform/browser/host_hidden.ts";
import { UD_Init, UD_MountPaks } from "../platform/browser/userdata.ts";
import { webmcp, WebMCP_Sync } from "../platform/browser/webmcp.ts";
import type { WebMCP_Api } from "../platform/browser/webmcp.ts";
import {
  CDAudio_Init,
  CDAudio_SetTrackURLProvider,
  CDAudio_Shutdown,
  CDAudio_TrackURLs,
  CDAudio_Update,
} from "../platform/browser/audio/cd_audio.ts";
import {
  Agent_Attach,
  Agent_Attack,
  Agent_CleanText,
  Agent_Command,
  Agent_Detach,
  Agent_Goto,
  Agent_Help,
  Agent_Key,
  Agent_Lockstep,
  Agent_Menu,
  Agent_MenuSelect,
  Agent_Mode,
  Agent_NewGame,
  Agent_Observe,
  Agent_RLObserve,
  Agent_RLSpec,
  Agent_RLStep,
  Agent_ScreenRGBA,
  Agent_Screenshot,
  Agent_Step,
  Agent_TurnTo,
  Agent_UIText,
  Agent_Use,
  Agent_ViewBuffers,
} from "../core/agent/agent.ts";
import { d_8to24table, vid, vid_state } from "../platform/vid_state.ts";
import type { RendererLike } from "../platform/vid_state.ts";
import type { DesktopSessionConfig } from "../platform/desktop/adapter.ts";
import type { URLCfg_Config } from "../platform/browser/url_config.ts";

declare global {
  interface Window {
    /** The agent API (Agent_API) */
    icaro: ReturnType<typeof Agent_API>;
    // Set for debugging from the browser's console (Engine_Start)
    Cbuf_AddText: typeof cbufAddText;
    cls: typeof cls;
    cl: typeof cl;
    sv: typeof sv;
    scene: unknown;
  }
}

/** What Engine_Start needs from main.ts. */
export interface Engine_StartArgs {
  /** what Desktop_Init returned (null in a standard browser tab) */
  desktop: DesktopSessionConfig | null;
  /** URLCfg_Parse's result */
  urlCfg: URLCfg_Config;
  /** the page's URLSearchParams */
  urlParams: URLSearchParams;
  /** the content base the intro page chose */
  base: string | null;
  /** URLCfg_BaseDirs(base) */
  basedir: string;
  id1dir: string;
  /** the engine's command line */
  argv: string[];
}

/** The renderer, which VID_Init has made by the time anything asks. */
function Engine_Renderer(): RendererLike {
  if (vid_state.renderer === null) throw new Error("no renderer yet");
  return vid_state.renderer;
}

// The page's canvas: the browser's renderer is three's, whose domElement is
// one. The port types it without the DOM (vid_state.ts RendererLike)
function Engine_Canvas(): HTMLCanvasElement {
  return Engine_Renderer().domElement as HTMLCanvasElement;
}

/** Whether a game (not a demo) is running: what a PWA relaunch asks. */
export function Engine_IsPlaying(): boolean {
  return cls.state === ca_connected && cls.demoplayback === false;
}

/**
 * Registers or removes the WebMCP tools when the webmcp cvar changes (it is 0
 * by default, so nothing is registered until the player opts in).
 */
function WebMCP_Frame() {
  // WebMCP checks goto's pos only for its length, so its type is looser than
  // Agent_Goto's; any page script can pass window.icaro.goto the same
  const result = WebMCP_Sync(window.icaro as WebMCP_Api, webmcp.value !== 0);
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
    const client = game_client_state.client;
    const state = client !== null ? client.menuState() : null;
    const open = Agent_Menu();
    return {
      // A menu without row labels has only its name, in the ui= line
      menu: open !== null ?
        open.menu :
        /^ui=menu:(\w+)/.exec(Agent_UIText())?.[1] ?? "",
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
  clean: Agent_CleanText,
};

// The screen reader's view of the game and menus. Set up before the first
// frame, so its live regions are in the page before anything is said
function A11y_Start() {
  A11y_Init(a11ySources);
  SCR_SetA11yHook((str, prompt) =>
    prompt ? A11y_Prompt(str) : A11y_CenterPrint(str)
  );
  clSetPrintHook(A11y_ServerPrint);
}

/**
 * Decodes a PNG in the mounted paks, for GameClient.loadPics. Null when there
 * is no such file or it can't be decoded.
 */
async function Engine_LoadPNGPic(path: string): Promise<ClientPic> {
  const file = COM_FindFile(path);
  // COM_AddEnginePak has already warned about a pak that didn't load
  if (file === null) return null;
  const url = URL.createObjectURL(
    // a pak file's own bytes, never a SharedArrayBuffer's
    new Blob([file.data as Uint8Array<ArrayBuffer>], { type: "image/png" }),
  );
  try {
    return await Draw_CachePicFromPNG(path, url);
  } catch {
    Sys_Printf("Warning: Could not decode %s\n", path);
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
function Agent_API() {
  return Object.freeze({
    help: () => Agent_Help(),
    attach: (mode = "lockstep") => Agent_Attach(mode),
    detach: () => Agent_Detach(),
    mode: () => Agent_Mode(),
    new_game: (map = "lq_e1m1", skill = 1) => Agent_NewGame(map, skill),
    step: (action = {}, tics = 1, opts = {}) => Agent_Step(action, tics, opts),
    goto: (target: Parameters<typeof Agent_Goto>[0], opts = {}) =>
      Agent_Goto(target, opts),
    turn_to: (target: Parameters<typeof Agent_TurnTo>[0], opts = {}) =>
      Agent_TurnTo(target, opts),
    attack: (target: Parameters<typeof Agent_Attack>[0], opts = {}) =>
      Agent_Attack(target, opts),
    use: (target = null, opts = {}) => Agent_Use(target, opts),
    observe: (opts = {}) => Agent_Observe(opts),
    rl_spec: (opts = {}) => Agent_RLSpec(opts),
    rl_observe: (opts = {}) => Agent_RLObserve(opts),
    rl_step: (
      action: Parameters<typeof Agent_RLStep>[0],
      tics: Parameters<typeof Agent_RLStep>[1],
      opts = {},
    ) => Agent_RLStep(action, tics, opts),
    cmd: (text: unknown) => Agent_Command(text),
    key: (name: string, count = 1) => Agent_Key(name, count),
    menu: (label: unknown) => Agent_MenuSelect(label),
    menu_rows: () => Agent_Menu(),
    screenshot: (width = 320) =>
      Agent_Screenshot(
        Engine_Canvas(),
        Draw_GetOverlayCanvas(),
        width,
      ),
    view_buffers: (width = 84, height = 0) => Agent_ViewBuffers(width, height),
    screen_rgba: (width = 84, height = 0, overlay = true) =>
      Agent_ScreenRGBA(
        Engine_Canvas(),
        overlay === true ? Draw_GetOverlayCanvas() : null,
        width,
        height,
      ),
  });
}

/**
 * Starts the engine. main.ts has parsed the URL, run the desktop bridge and
 * waited for the intro page; this loads the paks, starts the host and the
 * frame loop.
 */
export async function Engine_Start(
  { desktop, urlCfg, urlParams, base, basedir, id1dir, argv }: Engine_StartArgs,
): Promise<void> {
  if (desktop !== null && desktop.renderer !== null) {
    VID_SetRendererOverride(desktop.renderer);
  }

  // Time since navigation (module download and parse) is this mark's start
  Perf_Mark("engine-start");
  parms.argv = argv;
  parms.argc = parms.argv.length;
  comSetContent(contentGame.content);
  comInitArgv(parms.argv);

  // ?cfg.<cvar>= settings (transient, never saved) and trusted desktop CLI
  // +cvar/+cmd commands run once quake.rc and the saved config have finished.
  const desktopCommands = desktop !== null ? desktop.startupCommands : [];
  if (urlCfg.cvars.length > 0 || desktopCommands.length > 0) {
    Host_SetConfigDoneCallback(() => {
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
  await UD_MountPaks();
  Perf_Mark("paks-start");

  // Icaro's own files, below every game's (a missing one only warns)
  await COM_AddEnginePak(COM_ENGINE_PAK_URL);

  // Load id1's pak0.pak, then pak1.pak (registered) and so on if present.
  // LibreQuake (?base=librequake) has no paks, only loose files.
  Sys_Printf("Loading pak files...\n");
  const pakCount = await COM_AddPakSequence(
    id1dir + "/pak0.pak",
    setProgress,
  );
  if (pakCount > 0) {
    Sys_Printf(pakCount + " pak file(s) loaded\n");
  } else {
    if (base === "icaro") {
      Sys_Printf(
        "Warning: Icaro's base pak (" + id1dir + "/pak0.pak) did not load\n",
      );
    } else if (base !== "librequake") {
      Sys_Printf(
        "Warning: id's pak0.pak is not in this browser - add it in " +
          "Options, Game data\n",
      );
    }
  }

  // common.c COM_InitFilesystem: the mission pack's or -game directory
  // after id1, so its progs.dat, gfx.wad and maps are found first. Taken
  // from the arguments, not Quake's flags: -quoth sets the hipnotic flag but
  // mounts only quoth. A directory needs no pak0.pak (Quakespasm-Spiked
  // COM_AddGameDirectory), but HTTP has no directory listing, so it must
  // answer a pak0.pak, its listing of loose files or a progs.dat: a mistyped
  // name doesn't quietly play id1 (Ironwail stops on a missing directory
  // too).
  const gameDirs = [];
  for (const dir of comGameDirArgs(parms.argv)) {
    const path = basedir + "/" + dir;
    if (
      await COM_AddGameDirectory(path, setProgress) === 0 &&
      await COM_GameDirPathExists(path) === false
    ) {
      Sys_Error(
        path + " not found. The game directory " + dir +
          " needs a pak0.pak, a progs.dat or maps there.",
      );
    }
    gameDirs.push(path);
  }

  // what the launcher fetched and this launch didn't use (another base)
  Pak_DropPrefetched();
  Perf_Measure("paks", "paks-start");
  const { game, clientGame } = contentGame.choose();

  // Where a loose file in no pak is asked for: the game directories, then
  // id1's (each mounted with its loose files above its paks, as listed by
  // the web server), then static/ where this port has always kept custom
  // maps, below every pak
  const looseDirs = [...gameDirs, id1dir];
  if (id1dir !== "static") looseDirs.push("static");
  COM_SetLooseFileBasePaths(looseDirs.map((dir) => dir + "/"));

  // CD tracks play from music/trackNN.<ext> (QuakeSpasm/Ironwail
  // BGM_PlayCDtrack), looked up in the game directory first, then in
  // id1's (static/, or static/rerelease/id1)
  const musicDirs = [...gameDirs, id1dir];
  CDAudio_SetTrackURLProvider((track) => CDAudio_TrackURLs(track, musicDirs));

  // docs/design/server-worker.md: host_serverworker 1 (or ?serverworker=1)
  // runs the local server in a Worker that mounts what this page did.
  // Registered here, the cvar has its saved value already. Not on desktop
  // yet, whose files the Worker can't fetch the page's way.
  cvarRegisterVariable(host_serverworker);
  // The console prints only from Host_Init on, so why the server stays on
  // the page waits for it
  let serverWorker: ServerWorker | null = null;
  const wanted = ServerWorker_Wanted({
    url: urlCfg.serverWorker,
    agent: urlCfg.agent !== null,
  });
  let serverWorkerNote = wanted.why;
  if (wanted.use === true && desktop !== null) {
    // The default asks for it, so the desktop app says nothing
    serverWorkerNote = null;
  } else if (wanted.use === true) {
    const mounts: SW_Mount[] = [
      { kind: "engine", url: COM_ENGINE_PAK_URL },
      { kind: "sequence", url: id1dir + "/pak0.pak" },
    ];
    for (const path of gameDirs) mounts.push({ kind: "gamedir", path });
    const started = await ServerWorker_Start({
      baseURL: location.href,
      argv: parms.argv,
      game: game.name,
      mounts,
      userPaks: COM_UserPaks(),
      userFiles: COM_UserFiles(),
      looseDirs,
    });
    if (typeof started === "string") {
      serverWorkerNote = "its Worker didn't start (" + started + ")";
      Sys_Printf("Server Worker didn't start: %s\n", started);
    } else {
      serverWorker = started;
      serverWorker.install();
    }
  }

  // Register browser remote transports and client host before Host_Init
  NET_RegisterBrowserTransports();
  // The Renderer port (docs/design/engine-interfaces.md 2.5), plus the three.js
  // camera and scene for WebXR. Not `renderer`: that is vid.ts's device.
  const browserRenderer = R_CreateBrowserRenderer();
  const clhost = clHostRegister({
    vid,
    renderer: browserRenderer.renderer,
    // The game's client half: its menus, HUD and temp entities
    game: clientGame,
    getPaletteTable: () => d_8to24table,
    VID_Init,
    VID_Shutdown,
    IN_Init,
    IN_Commands,
    IN_UpdateTouch,
    IN_RequestPointerLock,
    IN_Shutdown,
    CDAudio_Init,
    CDAudio_Update,
    CDAudio_Shutdown,
    isXRActive,
    RTCLobby_ServerShutdown,
    autosave: {
      Autosave_Consume,
      Autosave_OfferDecision,
      Autosave_ReadMeta,
      AUTOSAVE_SLOT,
      Autosave_WriteMeta,
    },
  });

  // `game <dir>` reloads the page (host_cmd.ts Host_Game_f). Not on desktop:
  // its command line, not the URL, picks the game (main.ts).
  if (desktop === null) {
    Host_SetGameSwitcher((dirs) => {
      location.assign(URLCfg_GameSwitchSearch(location.search, base, dirs));
    });
  }

  // Opt-in WebMCP (webmcp.ts): registered before Host_Init so its saved
  // value is loaded before the config runs
  cvarRegisterVariable(webmcp);

  Perf_Mark("host-init-start");
  await Host_Init(parms, game, clhost);
  if (serverWorker !== null) serverWorker.afterHostInit();
  if (serverWorkerNote !== null) {
    conPrintf("The server runs on the page: %s\n", serverWorkerNote);
  }
  Perf_Measure("host-init", "host-init-start");
  UD_Init();

  // Remove loading overlay
  if (loadingOverlay) {
    loadingOverlay.remove();
  }

  const gameClient = game_client_state.client;
  if (gameClient !== null) await gameClient.loadPics(Engine_LoadPNGPic);

  // Check URL parameters for auto-join
  const roomId = urlParams.get("room");
  const autoJoin = (): void => {
    if (!roomId) return;
    // ?server= or the default lobby, over WebTransport or WebSocket
    // (see NET_UseWebSocket). NET_LobbyServer checks the lobby and
    // NET_LobbyJoinURL encodes the room id, so a crafted link can't end
    // the quoted argument and run commands.
    const connectUrl = NET_LobbyJoinURL(NET_LobbyServer(), roomId);
    if (connectUrl !== null) {
      Sys_Printf("Auto-joining room: %s\n", roomId);
      cbufAddText('connect "' + connectUrl + '"\n');
    } else {
      Sys_Printf(
        "Not auto-joining: ?server= is not a valid lobby address (wts://, https://, or ws:// or wss:// with a path)\n",
      );
    }
  };

  // A link's own lobby is asked about first; until a yes, NET_LobbyServer
  // refuses it, to the menus too
  const linkLobby = NET_UnconfirmedLobby();
  if (linkLobby === null) {
    autoJoin();
  } else {
    SCR_ModalMessage(URLCfg_LobbyPrompt(linkLobby), (yes) => {
      if (yes !== true) {
        conPrintf("Not using the link's lobby; reload to be asked again\n");
        return;
      }
      NET_AcceptLobby(linkLobby);
      autoJoin();
    });
  }

  // Initialize WebXR (creates rig, offers VR session — must be after Host_Init)
  XR_Init(browserRenderer.scene);

  window.icaro = Agent_API();
  WebMCP_Frame();
  A11y_Start();
  if (urlCfg.agent !== null) Agent_Attach(urlCfg.agent);
  if (urlCfg.map !== null && roomId === null) {
    Agent_NewGame(urlCfg.map, urlCfg.skill, urlCfg.listen !== null)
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
    get: () => vid_state.renderer,
  });

  let oldtime = performance.now() / 1000;

  // The browser's frame loop (agent lockstep runs its own tics, and its
  // callers get their errors). VID_StartFrameLoop
  // drives it from renderer.setAnimationLoop (requestAnimationFrame, which
  // Three.js swaps for the XR session's during WebXR) or, with vid_vsync 0,
  // from an uncapped loop (src/platform/browser/vid_vsync.ts). While a room's
  // host tab is hidden, or its animation frames stall,
  // src/platform/browser/host_hidden.ts runs the same function from a Worker's
  // ticks, so all of them share one clock.
  // timestamp is in ms; returns false when it ran no frame. host_guard.ts
  // keeps a throw from ending any of them.
  const guardedHostFrame = HostGuard_Create();
  const frame = function (timestamp: number) {
    const newtime = timestamp / 1000;
    const time = newtime - oldtime;
    // A frame's timestamp can be older than the last hidden tick, and a
    // switch between the vsync loops can hand over one a little older than
    // the last frame. Not false: the uncapped loop carries on.
    if (time < 0) return true;
    oldtime = newtime;

    // Before the lockstep check, so the webmcp cvar applies in lockstep too
    WebMCP_Frame();
    // Before it too: the menu is mirrored while an agent drives
    A11y_Frame(timestamp);

    // In lockstep the agent runs the frames
    // (src/core/agent/agent_observe.ts Agent_Step)
    if (Agent_Lockstep()) return false;

    return guardedHostFrame(time);
  };
  const loopFrame = HostHidden_Init(frame);
  VID_StartFrameLoop(
    Engine_Renderer(),
    loopFrame,
    () => VID_UncappedInterval(host_maxfps.value, cls.timedemo === true),
  );
}
