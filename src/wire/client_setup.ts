// Origin: WinQuake/host.c; WinQuake/host_cmd.c
// Client half of WinQuake/host.c and host_cmd.c (step 6, S2/S3).
// Makes the ClientHost (client_port.ts): the client init, frame, shutdown and
// command calls host.ts, host/commands/ and cmd.ts make, which the entry point
// passes to hostInit, so dedicated servers (apps/room-server/game_server.ts) do not
// pull in the client, renderer, or Three.js. Browser-only platform modules are
// passed in by the entry point (apps/web/src/main.ts) via clHostRegister(), with the
// game's client half (platform.game: its GameClient and temp entities), which
// this module never imports.

import { csqcListener } from "../client/csqc/effects.ts";
import { comCheckParm } from "../console/args.ts";
import { conPrintf } from "../console/print.ts";
import { qAtof } from "../util/tokenize.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { vid_fsaa, vid_viewlimit, vid_vsync } from "../platform/vid_state.ts";
import { comLoadFile } from "../fs/game_files.ts";
import { wLoadWadFile } from "../fs/wad.ts";
import { sysError } from "../platform/sys.ts";
import { keyModalActive, keySetExternals } from "../console/keys/keys.ts";
import { keyState } from "../console/keys/key_state.ts";
import { key_game } from "../platform/key_codes.ts";
import { conSetExternals } from "../console/console.ts";
import {
  netCanHostInBrowser,
  netHostRoom,
  netLobbyJoinURL,
  netLobbyServer,
  netMultiplayerAvailable,
  netQueryRooms,
} from "../net/rooms.ts";
import {
  netJoinOfficialServer,
  netOfficialServers,
} from "../net/official_servers.ts";
import { cl, cls } from "../client/session.ts";
import { SIGNONS } from "../host/client_port.ts";
import {
  cl_bottomcolor,
  cl_topcolor,
  clQueuePlayerColors,
} from "../client/player_colors.ts";
import {
  cl_name,
  cl_rate,
  clCancelReconnect,
  clDecayLights,
  clDisconnect,
  clEstablishConnection,
  clInit,
  clNextDemo,
  clReadFromServer,
  clReconnect,
  clSendCmd,
} from "../client/connection.ts";
import { clShutdownCSProgs } from "../client/csqc/program.ts";
import { clAccumulateCmd } from "../client/input.ts";
import { clClearSignons, clStopPlayback } from "../client/net/demo.ts";
import { vInit } from "../client/view/view.ts";
import { chaseInit } from "../client/view/chase.ts";
import { aimSlowInit } from "../client/view/aim_slow.ts";
import { autoFireInit } from "../client/view/auto_fire.ts";
import { touchAimFrame } from "../client/view/touch_aim.ts";
import {
  sInit,
  sLocalSound,
  sSetListener,
  sSetOutput,
  sShutdown,
  sUpdate,
} from "../audio/output.ts";
import { sReverbSelect } from "../audio/reverb.ts";
import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetAlpha,
  drawSetCanvasScale,
  drawSetExternals,
} from "../ui/canvas.ts";
import { drawCharacter, drawString } from "../ui/text.ts";
import {
  drawCachePic,
  drawConsoleBackground,
  drawPic,
  drawPicFromWad,
  drawSubPic,
  drawTransPic,
  drawTransPicTranslate,
} from "../ui/pics.ts";
import { drawFadeScreen, drawFill } from "../ui/primitives.ts";
import { drawInit } from "../ui/draw_init.ts";
import { scr_conscale } from "../ui/screen/cvars.ts";
import {
  scrEndLoadingPlaque,
  scrInit,
  scrUpdateScreen,
} from "../ui/screen/screen.ts";
import { scrState } from "../ui/screen_state.ts";
import { rEfragInit } from "../render/frontend/efrags.ts";
import { fogInit } from "../render/frontend/fog.ts";
import { vec3Origin, vectorCopy } from "../sim/mathlib.ts";
import { clFrame, clListener, clWorld } from "../client/frame.ts";
import { clState } from "../client/client_state.ts";
import { comArgsState } from "../console/args_state.ts";
import { gameClientState, NO_CLIENT_ASSETS } from "../host/game_client.ts";
import { type AgentGame, NO_AGENT_GAME } from "../game-api/agent_game.ts";
import { r_nolerp_list, r_noshadow_list } from "../render/frontend/refdef.ts";
import type { DrawVid } from "../ui/canvas.ts";
import type { ClientAutosave, ClientHost } from "../host/client_port.ts";
import type { ClientGame } from "../game-api/game_module.ts";
import type { Renderer } from "../platform/ports/view_port.ts";
import type { ParticleSink } from "../client/particle_sink.ts";
import type { AudioOutput } from "../platform/ports/audio_device.ts";

function noop() {}

/**
 * The browser-only modules an entry point passes to clHostRegister. Each
 * one left out defaults to a no-op (or null).
 */
export interface ClientPlatform {
  /** vid_state.ts vid, or a host's own size */
  vid?: DrawVid;
  /** The Renderer port, or null for a host that draws nothing */
  renderer?: Renderer | null;
  /** fx/'s particle effects, or null for a host that spawns none */
  particles?: ParticleSink | null;
  /** The sound output (AudioDevice), or null for a host with no sound */
  audio?: AudioOutput | null;
  /** The game's client half */
  game?: ClientGame | null;
  /**
   * What the agent harness knows of the game (RegisteredGame.agent), or null
   * for NO_AGENT_GAME
   */
  agent?: AgentGame | null;
  /** vid_state.ts d8to24table, once vidInit has filled it */
  getPaletteTable?: () => Uint32Array | null;
  vidInit?: (
    palette: Uint8Array | null,
    gammaparm: number | null,
  ) => Promise<void> | void;
  vidShutdown?: () => void;
  inInit?: () => void;
  inCommands?: () => void;
  inUpdateTouch?: () => void;
  inRequestPointerLock?: () => void;
  inShutdown?: () => void;
  cdAudioInit?: () => void;
  cdAudioUpdate?: () => void;
  cdAudioShutdown?: () => void;
  isXRActive?: () => boolean;
  rtcLobbyServerShutdown?: (spawnDropped?: boolean) => void;
  autosave?: ClientAutosave | null;
}

interface BrowserGlobals {
  window?: { innerHeight?: number } | null;
  document?: {
    createElement?(tag: string): {
      href: string;
      download: string;
      click(): void;
    };
  } | null;
}

/** Viewport height in CSS pixels for the console's notify offset; 0 outside a browser. */
function browserViewportHeightCss(): number {
  const win = (globalThis as unknown as BrowserGlobals).window;
  return typeof win === "object" && win !== null &&
      typeof win.innerHeight === "number" ?
    win.innerHeight :
    0;
}

/** `condump`'s download; does nothing outside a browser (the headless host runs this wiring too). */
function browserDownloadTextFile(filename: string, text: string): void {
  const doc = (globalThis as unknown as BrowserGlobals).document;
  if (
    typeof doc !== "object" || doc === null ||
    typeof doc.createElement !== "function"
  ) {
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Binds the client to the renderer, sound and the game's client half, and
 * returns the ClientHost (client_port.ts) the entry point passes to hostInit.
 * `platform` carries the browser-only modules supplied by apps/web/src/main.ts (or defaults
 * to no-ops when omitted). `platform.renderer` is the Renderer port,
 * or null for a host that draws nothing
 * (the headless host, decision 4). `platform.game` is the game's client half
 * (a ClientGame, game_module.ts): its createClient makes the GameClient the
 * engine calls for menus and the HUD, and protocol.tempEntities parses the
 * game's temp entities. Without one there are no menus, HUD or temp
 * entities.
 */
export function clHostRegister(platform: ClientPlatform = {}): ClientHost {
  const vid = platform.vid ?? { width: 640, height: 480, fullbright: 0 };
  const getPaletteTable = platform.getPaletteTable ?? (() => null);
  const vidInit = platform.vidInit ?? noop;
  const vidShutdown = platform.vidShutdown ?? noop;
  const inInit = platform.inInit ?? noop;
  const inCommands = platform.inCommands ?? noop;
  const inUpdateTouch = platform.inUpdateTouch ?? noop;
  const inRequestPointerLock = platform.inRequestPointerLock ?? noop;
  const inShutdown = platform.inShutdown ?? noop;
  const cdAudioInit = platform.cdAudioInit ?? noop;
  const cdAudioUpdate = platform.cdAudioUpdate ?? noop;
  const cdAudioShutdown = platform.cdAudioShutdown ?? noop;
  const isXRActive = platform.isXRActive ?? (() => false);
  const rtcLobbyServerShutdown = platform.rtcLobbyServerShutdown ?? noop;
  const autosave = platform.autosave ?? null;
  const renderer = platform.renderer ?? null;
  const particles = platform.particles ?? null;
  const audio = platform.audio ?? null;
  const game = platform.game ?? null;

  // The client's frame and world, bound once; the renderer reads them every
  // frame (2.1, 2.2). Sound reads the listener (2.4).
  clState.clRenderer = renderer;
  clState.clParticleSink = particles;
  if (renderer !== null) renderer.bind(clFrame, clWorld);
  sSetListener(clListener);
  sSetOutput(audio);

  // The game's client half, made once with the engine's services; core's
  // keys.ts and console.ts, the client and the screen call it from here.
  gameClientState.tempEntities = game !== null ?
    game.protocol.tempEntities :
    null;
  gameClientState.protocolId = game !== null ? game.protocol.id : "";
  gameClientState.svcs = game !== null ? game.protocol.svcs : [];
  gameClientState.assets = game !== null ? game.assets : NO_CLIENT_ASSETS;
  const agent = platform.agent ?? null;
  gameClientState.agent = agent !== null ? agent : NO_AGENT_GAME;
  // Before renderer.init registers the cvar, so this is also its default
  r_nolerp_list.string = gameClientState.assets.noLerpModels.join(",");
  r_noshadow_list.string = gameClientState.assets.noShadowModels.join(",");
  gameClientState.client = game !== null && game.createClient !== null ?
    game.createClient({
      renderer,
      drawCachePic,
      drawPicFromWad,
      drawPic,
      drawTransPic,
      drawTransPicTranslate,
      drawSubPic,
      drawCharacter,
      drawString,
      drawFill,
      drawFadeScreen,
      drawConsoleBackground,
      sLocalSound,
      inRequestPointerLock,
      netMultiplayerAvailable,
      netLobbyServer,
      netQueryRooms,
      netLobbyJoinURL,
      netOfficialServers,
      netJoinOfficialServer,
      netCanHostInBrowser,
      netHostRoom,
    }) :
    null;

  return {
    cls,
    cl,
    cl_name,
    cl_topcolor,
    cl_bottomcolor,
    sendColors: clQueuePlayerColors,
    cl_rate,
    autosave,

    clearMemory: () => {
      clShutdownCSProgs(); // host.c Host_ClearMemory
      if (renderer !== null) renderer.session.clearMemory(); // dFlushCaches
    },

    initPreLocal: () => {
      vInit();
      chaseInit();
      autoFireInit();
      aimSlowInit();
    },

    /** @see WinQuake/wad.c W_LoadWadFile */
    loadWad: () => {
      const wadData = comLoadFile("gfx.wad");
      // as in C, fatal here: Draw_Init would fail on the first lump instead
      if (wadData === null) {
        sysError(
          "W_LoadWadFile: couldn't load gfx.wad\n\n" +
            "The game's data did not load: it may be missing,\n" +
            "or the server could not be reached.",
        );
      }
      wLoadWadFile(wadData);
      conPrintf("Loaded gfx.wad\n");
    },

    initClient: async ({
      hostBasepal,
      getRealtime,
      developer,
    }) => {
      // gl_vidnt.c Check_Gamma reads -gamma itself; video.ts takes it as an
      // argument. A missing or non-positive value would turn the palette white
      // (pow(x, 0) is 1; C has the same flaw), so fall back to the default.
      const gammaparm = comCheckParm("-gamma");
      const gammaval = gammaparm !== 0 ?
        qAtof(comArgsState.comArgv[gammaparm + 1] || "") :
        0;
      cvarRegisterVariable(vid_viewlimit);
      cvarRegisterVariable(vid_fsaa);
      cvarRegisterVariable(vid_vsync);
      await vidInit(hostBasepal, gammaval > 0 ? gammaval : null);

      // Wire Draw externals before drawInit, which reads the screen size
      drawSetExternals({
        vid: vid,
        hostBasepal,
        d8to24table: getPaletteTable(),
        sbarChanged: gameClientState.client !== null ?
          gameClientState.client.hudChanged :
          null,
        textureModeChanged: renderer !== null ?
          renderer.textureModeChanged :
          null,
      });

      drawInit();

      scrInit();
      // Fog_Init was in R_Init (Ironwail gl_rmisc.c); fog is client state
      // since the Renderer port, kept by hosts with no renderer too.
      fogInit(clFrame);
      // Scene.init and frontInit, which registers the model uploader
      if (renderer !== null) await renderer.init();
      sInit();
      cdAudioInit();
      // sbarInit
      const client = gameClientState.client;
      if (client !== null) client.initHud();
      clInit();
      inInit();

      // Wire cross-module externals
      conSetExternals({
        cls: cls,
        vid: vid,
        drawCharacter,
        drawString,
        drawConsoleBackground,
        drawSetAlpha,
        drawGetVirtualWidth,
        drawGetVirtualHeight,
        getViewportHeightCss: browserViewportHeightCss,
        downloadTextFile: browserDownloadTextFile,
        sLocalSound,
        getRealtime: getRealtime,
        developer: developer,
      });

      keySetExternals({
        cls: cls,
        drawSetCanvasScale,
        scr_conscale: scr_conscale,
      });

      rEfragInit(cl);
    },

    beforeFrame: () => {
      inCommands();
      inUpdateTouch();
    },

    sendCmd: () => {
      clState.clAutoFire = touchAimFrame(
        keyState.keyDest === key_game && !keyModalActive(),
        gameClientState.client,
      );
      clSendCmd();
    },

    accumulateCmd: () => clAccumulateCmd(),

    readFromServer: () => {
      clReadFromServer();
    },

    isXRActive: () => isXRActive(),

    renderFrame: (maxfpsValue, now) => {
      // web-only: an agent step that draws nothing
      if (scrState.scrSkipdraw === true) return;
      // qualityCheck and vidDynResFrame
      if (renderer !== null) {
        renderer.beginFrame(maxfpsValue, cls.timedemo === true, now);
      }
      scrUpdateScreen();
    },

    updateAudio: () => {
      if (cls.signon === SIGNONS) {
        // The listener is where the renderer last drew from (XR: the head).
        // With no renderer its vectors stay zero, as the headless stub
        // renderer left rOrigin, vpn, vright and vup (2.4).
        if (renderer !== null) {
          const fb = renderer.feedback;
          vectorCopy(fb.rOrigin, clListener.origin);
          vectorCopy(fb.vpn, clListener.forward);
          vectorCopy(fb.vright, clListener.right);
          vectorCopy(fb.vup, clListener.up);
        }
        // SetListener: the program's, for this frame only
        let reverb = 0;
        if (csqcListener.defined === true) {
          csqcListener.defined = false;
          reverb = csqcListener.reverb;
          vectorCopy(csqcListener.origin, clListener.origin);
          vectorCopy(csqcListener.forward, clListener.forward);
          vectorCopy(csqcListener.right, clListener.right);
          vectorCopy(csqcListener.up, clListener.up);
        }
        sReverbSelect(reverb);
        sUpdate(
          clListener.origin,
          clListener.forward,
          clListener.right,
          clListener.up,
        );
        clDecayLights();
      } else {
        sReverbSelect(0);
        sUpdate(vec3Origin, vec3Origin, vec3Origin, vec3Origin);
      }
      cdAudioUpdate();
    },

    endLoadingPlaque: () => {
      scrEndLoadingPlaque();
    },

    onServerShutdown: (spawnDropped) => {
      rtcLobbyServerShutdown(spawnDropped);
    },

    shutdownClient: () => {
      cdAudioShutdown();
      sShutdown();
      inShutdown();
      if (renderer !== null) renderer.shutdown();
      vidShutdown();
    },

    clDisconnect,
    clEstablishConnection,
    clReconnect,
    clCancelReconnect,
    clNextDemo,
    clStopPlayback,
    clClearSignons,
  };
}
