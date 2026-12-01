// Icaro Engine entry point
// Equivalent to WinQuake/sys_win.c WinMain() + main()

import { Sys_Error, Sys_Init, Sys_Printf } from "./src/platform/sys.ts";
import "./src/platform/browser/sys_browser.js";
import {
  Desktop_Init,
  Desktop_IsPresent,
} from "./src/platform/desktop/adapter.ts";
import { COM_GameDirArgs, COM_InitArgv } from "./src/core/common.js";
import {
  Host_Init,
  host_maxfps,
  Host_SetConfigDoneCallback,
} from "./src/games/quake/host.js";
import { CL_Host_Register } from "./src/games/quake/cl_host.js";
import { quakeGame } from "./src/games/quake/game.js";
import { createQuakeClient } from "./src/games/quake/cl_game.js";
import { quakeTempEntities } from "./src/games/quake/cl_tent.js";
import { HostGuard_Create } from "./src/app/host_guard.js";
import { Cvar_RegisterVariable, Cvar_SetTransient } from "./src/core/cvar.js";
import { Con_Printf } from "./src/core/console.js";
import {
  URLCfg_Argv,
  URLCfg_BaseDirs,
  URLCfg_Parse,
} from "./src/platform/browser/url_config.js";
import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_SetLooseFileBasePaths,
} from "./src/core/pak.js";
import { Cbuf_AddText } from "./src/core/cmd.js";
import { NET_LobbyJoinURL, NET_LobbyServer } from "./src/core/net_main.js";
import { NET_RegisterBrowserTransports } from "./src/app/net_browser.js";
import { ca_connected, cl, cls } from "./src/games/quake/client.js";
import { sv } from "./src/games/quake/server.ts";
import { R_CreateBrowserRenderer } from "./src/app/render_browser.js";
import {
  d_8to24table,
  vid,
  VID_Init,
  VID_SetRendererOverride,
  VID_Shutdown,
} from "./src/platform/browser/vid.js";
import {
  VID_StartFrameLoop,
  VID_UncappedInterval,
} from "./src/platform/browser/vid_vsync.js";
import {
  Draw_CachePicFromPNG,
  Draw_GetOverlayCanvas,
} from "./src/core/gl_draw.js";
import "./src/platform/browser/gl_contextloss.js";
import { isXRActive, XR_Init } from "./src/platform/browser/webxr.js";
import {
  IN_Commands,
  IN_Init,
  IN_RequestPointerLock,
  IN_Shutdown,
  IN_UpdateTouch,
} from "./src/platform/browser/in_web.js";
import { RTCLobby_ServerShutdown } from "./src/platform/browser/net_rtclobby.js";
import {
  Autosave_Consume,
  Autosave_OfferDecision,
  Autosave_ReadMeta,
  AUTOSAVE_SLOT,
  Autosave_WriteMeta,
} from "./src/platform/browser/autosave.js";
import { HostHidden_Init } from "./src/platform/browser/host_hidden.js";
import { UD_Init, UD_MountPaks } from "./src/platform/browser/userdata.js";
import { webmcp, WebMCP_Sync } from "./src/platform/browser/webmcp.js";
import { Intro_Gate } from "./src/platform/browser/intro.js";
import { PWA_InitLaunchQueue } from "./src/platform/browser/pwa_launch.js";
import {
  CDAudio_Init,
  CDAudio_SetTrackURLProvider,
  CDAudio_Shutdown,
  CDAudio_TrackURLs,
  CDAudio_Update,
} from "./src/platform/browser/cd_audio.js";
import {
  Agent_Attach,
  Agent_Attack,
  Agent_Command,
  Agent_Detach,
  Agent_Goto,
  AGENT_HELP,
  Agent_Key,
  Agent_Lockstep,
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
} from "./src/games/quake/agent.js";
import { vid_state } from "./src/platform/vid_state.ts";

// web-only: set up before the game can rewrite the page's URL
PWA_InitLaunchQueue(
  window,
  () => cls.state === ca_connected && cls.demoplayback === false,
);

// Web-only: sw.js caches the game for offline play and instant repeat
// launches. Once the page has loaded, it is told which files the page
// fetched before the worker was in control. ?sw=off unregisters it.
// Not on desktop: the host serves the files from disk on a new loopback port
// each launch, so a worker's cache would only fill the profile.
function SW_Register() {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !window.isSecureContext ||
    Desktop_IsPresent()
  ) {
    return;
  }
  if (new URLSearchParams(window.location.search).get("sw") === "off") {
    navigator.serviceWorker.getRegistrations().then((regs) =>
      regs.forEach((r) => r.unregister())
    );
    return;
  }
  const register = () => {
    navigator.serviceWorker.register("sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        const urls = performance.getEntriesByType("resource").map((e) =>
          e.name
        );
        if (reg.active !== null) {
          reg.active.postMessage({ type: "cache-urls", urls });
        }
      })
      .catch((e) => console.warn("Service worker not registered:", e));
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register);
}
SW_Register();

/**
 * Registers or removes the WebMCP tools when the webmcp cvar changes (it is 0
 * by default, so nothing is registered until the player opts in).
 */
function WebMCP_Frame() {
  const result = WebMCP_Sync(window.icaro, webmcp.value !== 0);
  if (result === null) return;
  if (result.enabled === false) {
    Con_Printf("WebMCP: %d agent tools removed\n", result.registered);
  } else if (result.supported === false) {
    Con_Printf("WebMCP: this browser has no document.modelContext\n");
  } else {
    Con_Printf("WebMCP: %d agent tools registered\n", result.registered);
  }
}

const parms = {
  basedir: ".",
  argc: 0,
  argv: [],
};

// window.icaro: the agent API. Always present; it does nothing until called.
function Agent_ExposeAPI() {
  window.icaro = Object.freeze({
    help: () => AGENT_HELP,
    attach: (mode = "lockstep") => Agent_Attach(mode),
    detach: () => Agent_Detach(),
    mode: () => Agent_Mode(),
    new_game: (map = "lq_e1m1", skill = 1) => Agent_NewGame(map, skill),
    step: (action = {}, tics = 1, opts = {}) => Agent_Step(action, tics, opts),
    goto: (target, opts = {}) => Agent_Goto(target, opts),
    turn_to: (target, opts = {}) => Agent_TurnTo(target, opts),
    attack: (target, opts = {}) => Agent_Attack(target, opts),
    observe: (opts = {}) => Agent_Observe(opts),
    rl_spec: (opts = {}) => Agent_RLSpec(opts),
    rl_observe: (opts = {}) => Agent_RLObserve(opts),
    rl_step: (action, tics, opts = {}) => Agent_RLStep(action, tics, opts),
    cmd: (text) => Agent_Command(text),
    key: (name, count = 1) => Agent_Key(name, count),
    menu: (label) => Agent_MenuSelect(label),
    screenshot: (width = 320) =>
      Agent_Screenshot(
        vid_state.renderer.domElement,
        Draw_GetOverlayCanvas(),
        width,
      ),
    screen_rgba: (width = 84, height = 0, overlay = true) =>
      Agent_ScreenRGBA(
        vid_state.renderer.domElement,
        overlay === true ? Draw_GetOverlayCanvas() : null,
        width,
        height,
      ),
  });
}

async function main() {
  try {
    Sys_Init();

    // Initialize desktop bridge before Intro_Gate and UD_MountPaks so disk
    // settings, disk userdata store, trusted WT cert hashes, and native CLI
    // argv are active from the start. Returns null in a standard browser tab.
    const desktop = await Desktop_Init();
    if (desktop !== null && desktop.renderer !== null) {
      VID_SetRendererOverride(desktop.renderer);
    }

    // Every URL parameter is checked in url_config.js; the messages say
    // what it ignored
    const urlParams = new URLSearchParams(window.location.search);
    const urlCfg = URLCfg_Parse(urlParams);
    for (const message of urlCfg.messages) Sys_Printf("%s\n", message);

    // On desktop, let native CLI -base/-basedir inform Intro_Gate without
    // round-tripping untrusted URL parameters.
    const introParams = new URLSearchParams(urlParams);
    if (
      desktop !== null && desktop.base !== null &&
      introParams.has("base") === false
    ) {
      introParams.set("base", desktop.base);
    }

    // No game data is fetched before a person presses Play on the intro page
    const base = await Intro_Gate(introParams);
    let withGame = true;
    if (
      base === "librequake" && urlCfg.game !== null && urlCfg.base === null
    ) {
      // the link asked for a pack of id's data, which isn't in this browser
      // (the intro page said so): play LibreQuake without the pack
      withGame = false;
    }
    const { basedir, id1dir, message: baseMessage } = URLCfg_BaseDirs(base);
    if (baseMessage !== null) Sys_Printf("%s\n", baseMessage);

    parms.argv = desktop !== null && desktop.argv.length > 0 ?
      [...desktop.argv] :
      URLCfg_Argv(urlCfg, withGame);
    parms.argc = parms.argv.length;
    COM_InitArgv(parms.argv);

    // ?cfg.<cvar>= settings (transient, never saved) and trusted desktop CLI
    // +cvar/+cmd commands run once quake.rc and the saved config have finished.
    const desktopCommands = desktop !== null ? desktop.startupCommands : [];
    if (urlCfg.cvars.length > 0 || desktopCommands.length > 0) {
      Host_SetConfigDoneCallback(() => {
        for (const [name, value] of urlCfg.cvars) {
          Cvar_SetTransient(name, value);
          Con_Printf('Link set %s "%s" (not saved)\n', name, value);
        }
        for (const command of desktopCommands) {
          Cbuf_AddText(command + "\n");
        }
      });
    }

    // Loading bar
    const loadingProgress = document.getElementById("loading-progress");
    const loadingOverlay = document.getElementById("loading");

    const setProgress = (value) => {
      if (loadingProgress) {
        loadingProgress.style.width = (value * 100) + "%";
      }
    };

    // The player's own paks (id1's pak0.pak and pak1.pak, mission packs,
    // rerelease), copied into this browser's storage from the Game data
    // panel, load in place of the URL the game would fetch: the site serves
    // no pak of id's (see src/userdata.js)
    await UD_MountPaks();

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
      if (base !== "librequake") {
        Sys_Printf(
          "Warning: id's pak0.pak is not in this browser - add it in " +
            "Options, Game data\n",
        );
      }
    }

    // common.c COM_InitFilesystem: the mission pack's or -game directory
    // after id1, so its progs.dat, gfx.wad and maps are found first. Taken
    // from the arguments, not the flags: -quoth sets the hipnotic flag but
    // mounts only quoth. A directory must have a pak0.pak: HTTP has no
    // directory listing, so without one a mistyped name would quietly play
    // id1 (Ironwail stops on a missing directory too).
    const gameDirs = [];
    for (const dir of COM_GameDirArgs(parms.argv)) {
      if (await COM_AddGameDirectory(basedir + "/" + dir, setProgress) === 0) {
        Sys_Error(
          basedir + "/" + dir + "/pak0.pak not found. The game directory " +
            dir + " needs its pak0.pak there.",
        );
      }
      gameDirs.push(basedir + "/" + dir);
    }

    // Loose files (custom maps) from the game directory, then id1's, then
    // static/ where this port has always kept them
    const looseDirs = [...gameDirs, id1dir];
    if (id1dir !== "static") looseDirs.push("static");
    COM_SetLooseFileBasePaths(looseDirs.map((dir) => dir + "/"));

    // CD tracks play from music/trackNN.ogg or .mp3 (QuakeSpasm/Ironwail
    // BGM_PlayCDtrack), looked up in the game directory first, then in
    // id1's (static/, or static/rerelease/id1)
    const musicDirs = [...gameDirs, id1dir];
    CDAudio_SetTrackURLProvider((track) => CDAudio_TrackURLs(track, musicDirs));

    // Register browser remote transports and client host before Host_Init
    NET_RegisterBrowserTransports();
    // The Renderer port (docs/engine-interfaces.md 2.5), plus the three.js
    // camera and scene for WebXR. Not `renderer`: that is vid.js's device.
    const browserRenderer = R_CreateBrowserRenderer();
    CL_Host_Register({
      vid,
      renderer: browserRenderer.renderer,
      // Quake's client half: its menus, HUD and temp entities
      game: {
        createClient: createQuakeClient,
        protocol: { tempEntities: quakeTempEntities },
      },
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

    // Opt-in WebMCP (webmcp.js): registered before Host_Init so its saved
    // value is loaded before the config runs
    Cvar_RegisterVariable(webmcp);

    await Host_Init(parms, quakeGame);
    UD_Init();

    // Remove loading overlay
    if (loadingOverlay) {
      loadingOverlay.remove();
    }

    // Preload custom menu images
    try {
      await Draw_CachePicFromPNG("gfx/mainmenu_ext.lmp", "static/mainmenu.png");
      Sys_Printf("Loaded custom menu images\n");
    } catch {
      Sys_Printf("Warning: Could not load custom menu images\n");
    }

    // Check URL parameters for auto-join
    const roomId = urlParams.get("room");

    if (roomId) {
      // ?server= or the default lobby, over WebTransport or WebSocket
      // (see NET_UseWebSocket). NET_LobbyServer checks the lobby and
      // NET_LobbyJoinURL encodes the room id, so a crafted link can't end
      // the quoted argument and run commands.
      const connectUrl = NET_LobbyJoinURL(NET_LobbyServer(), roomId);
      if (connectUrl !== null) {
        Sys_Printf("Auto-joining room: %s\n", roomId);
        Cbuf_AddText('connect "' + connectUrl + '"\n');
      } else {
        Sys_Printf(
          "Not auto-joining: ?server= is not a valid lobby address (wts://, https://, or ws:// or wss:// with a path)\n",
        );
      }
    }

    // Initialize WebXR (creates rig, offers VR session — must be after Host_Init)
    XR_Init(browserRenderer.scene);

    Agent_ExposeAPI();
    WebMCP_Frame();
    if (urlCfg.agent !== null) Agent_Attach(urlCfg.agent);
    if (urlCfg.map !== null && roomId === null) {
      Agent_NewGame(urlCfg.map, urlCfg.skill).catch((e) => console.error(e));
    }

    // Expose for debugging
    window.Cbuf_AddText = Cbuf_AddText;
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
    // from an uncapped loop (src/vid_vsync.js). While a room's host tab is
    // hidden, or its animation frames stall, src/host_hidden.js runs the same
    // function from a Worker's ticks, so all of them share one clock.
    // timestamp is in ms; returns false when it ran no frame. host_guard.js
    // keeps a throw from ending any of them.
    const guardedHostFrame = HostGuard_Create();
    const frame = function (timestamp) {
      const newtime = timestamp / 1000;
      const time = newtime - oldtime;
      // A frame's timestamp can be older than the last hidden tick, and a
      // switch between the vsync loops can hand over one a little older than
      // the last frame. Not false: the uncapped loop carries on.
      if (time < 0) return true;
      oldtime = newtime;

      // Before the lockstep check, so the webmcp cvar applies in lockstep too
      WebMCP_Frame();

      // In lockstep the agent runs the frames (src/agent.js Agent_Step)
      if (Agent_Lockstep()) return false;

      return guardedHostFrame(time);
    };
    const loopFrame = HostHidden_Init(frame);
    VID_StartFrameLoop(
      vid_state.renderer,
      loopFrame,
      () => VID_UncappedInterval(host_maxfps.value, cls.timedemo === true),
    );
  } catch (e) {
    console.error("Icaro Engine Fatal Error:", e);
    Sys_Error(e.message);
  }
}

main();
