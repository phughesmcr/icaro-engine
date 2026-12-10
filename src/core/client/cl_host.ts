// Origin: WinQuake/host.c; WinQuake/host_cmd.c
// Client half of WinQuake/host.c and host_cmd.c (step 6, S2/S3).
// Makes the ClientHost (client_host.ts): the client init, frame, shutdown and
// command calls host.ts, host_cmd.ts and cmd.ts make, which the entry point
// passes to Host_Init, so dedicated servers (server/game_server.ts) do not
// pull in the client, renderer, or Three.js. Browser-only platform modules are
// passed in by the entry point (src/app/main.ts) via clHostRegister(), with the
// game's client half (platform.game: its GameClient and temp entities), which
// this module never imports.

import { comCheckParm, conPrintf, qAtof } from "../common/common.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { vid_dprcap, vid_vsync } from "../../platform/vid_state.ts";
import { COM_LoadFile } from "../pak/pak.ts";
import { W_LoadWadFile } from "../draw/wad.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { keySetExternals } from "../keys/keys.ts";
import { conSetExternals } from "../console/console.ts";
import {
  NET_CanHostInBrowser,
  NET_CreateRoom,
  NET_DefaultHostInBrowser,
  NET_HostRoom,
  NET_LobbyJoinURL,
  NET_LobbyServer,
  NET_MultiplayerAvailable,
  NET_QueryRooms,
  NET_RoomURL,
} from "../net/net_main.ts";
import { cl, cls } from "./client.ts";
import { SIGNONS } from "../host/client_host.ts";
import {
  cl_color,
  cl_name,
  cl_rate,
  clDecayLights,
  clDisconnect,
  clEstablishConnection,
  clInit,
  clNextDemo,
  clReadFromServer,
  clSendCmd,
} from "./cl_main.ts";
import { clShutdownCSProgs } from "./cl_csqc.ts";
import { clAccumulateCmd } from "./cl_input.ts";
import { clClearSignons, clStopPlayback } from "./cl_demo.ts";
import { vInit } from "./view.ts";
import { chaseInit } from "./chase.ts";
import {
  sInit,
  sLocalSound,
  sSetListener,
  sShutdown,
  sUpdate,
} from "../sound/snd_dma.ts";
import {
  Draw_CachePic,
  Draw_Character,
  Draw_ConsoleBackground,
  Draw_FadeScreen,
  Draw_Fill,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_Init,
  Draw_Pic,
  Draw_PicFromWad,
  Draw_SetAlpha,
  Draw_SetCanvasScale,
  Draw_SetExternals,
  Draw_String,
  Draw_SubPic,
  Draw_TransPic,
  Draw_TransPicTranslate,
} from "../draw/gl_draw.ts";
import {
  scr_conscale,
  SCR_EndLoadingPlaque,
  SCR_Init,
  SCR_UpdateScreen,
} from "../draw/gl_screen.ts";
import { scr_state } from "../draw/scr_state.ts";
import { R_Efrag_Init } from "../draw/gl_refrag.ts";
import { Fog_Init } from "../draw/gl_fog.ts";
import { vec3Origin, vectorCopy } from "../common/mathlib.ts";
import { clFrame, clListener, clWorld } from "./cl_frame.ts";
import { clState } from "./cl_state.ts";
import { comArgsState } from "../common/com_args_state.ts";
import { game_client_state, NO_CLIENT_ASSETS } from "../game/game_client.ts";
import { NO_AGENT_GAME } from "../game/agent_game.ts";
import { r_nolerp_list } from "../draw/render.ts";
import type { DrawVid } from "../draw/gl_draw.ts";
import type { ClientAutosave, ClientHost } from "../host/client_host.ts";
import type { ClientGame } from "../game/game_module.ts";
import type { Renderer } from "../draw/render_port.ts";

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
  /** The game's client half */
  game?: ClientGame | null;
  /** vid_state.ts d_8to24table, once VID_Init has filled it */
  getPaletteTable?: () => Uint32Array | null;
  VID_Init?: (
    palette: Uint8Array | null,
    gammaparm: number | null,
  ) => Promise<void> | void;
  VID_Shutdown?: () => void;
  IN_Init?: () => void;
  IN_Commands?: () => void;
  IN_UpdateTouch?: () => void;
  IN_RequestPointerLock?: () => void;
  IN_Shutdown?: () => void;
  CDAudio_Init?: () => void;
  CDAudio_Update?: () => void;
  CDAudio_Shutdown?: () => void;
  isXRActive?: () => boolean;
  RTCLobby_ServerShutdown?: () => void;
  autosave?: ClientAutosave | null;
}

/**
 * Binds the client to the renderer, sound and the game's client half, and
 * returns the ClientHost (client_host.ts) the entry point passes to Host_Init.
 * `platform` carries the browser-only modules supplied by src/app/main.ts (or defaults
 * to no-ops when omitted). `platform.renderer` is the Renderer port
 * (docs/design/engine-interfaces.md 2.5), or null for a host that draws nothing
 * (the headless host, decision 4). `platform.game` is the game's client half
 * (a ClientGame, game_module.ts): its createClient makes the GameClient the
 * engine calls for menus and the HUD, and protocol.tempEntities parses the
 * game's temp entities. Without one there are no menus, HUD or temp
 * entities.
 */
export function clHostRegister(platform: ClientPlatform = {}): ClientHost {
  const vid = platform.vid ?? { width: 640, height: 480, fullbright: 0 };
  const getPaletteTable = platform.getPaletteTable ?? (() => null);
  const VID_Init = platform.VID_Init ?? noop;
  const VID_Shutdown = platform.VID_Shutdown ?? noop;
  const IN_Init = platform.IN_Init ?? noop;
  const IN_Commands = platform.IN_Commands ?? noop;
  const IN_UpdateTouch = platform.IN_UpdateTouch ?? noop;
  const IN_RequestPointerLock = platform.IN_RequestPointerLock ?? noop;
  const IN_Shutdown = platform.IN_Shutdown ?? noop;
  const CDAudio_Init = platform.CDAudio_Init ?? noop;
  const CDAudio_Update = platform.CDAudio_Update ?? noop;
  const CDAudio_Shutdown = platform.CDAudio_Shutdown ?? noop;
  const isXRActive = platform.isXRActive ?? (() => false);
  const RTCLobby_ServerShutdown = platform.RTCLobby_ServerShutdown ?? noop;
  const autosave = platform.autosave ?? null;
  const renderer = platform.renderer ?? null;
  const game = platform.game ?? null;

  // The client's frame and world, bound once; the renderer reads them every
  // frame (2.1, 2.2). Sound reads the listener (2.4).
  clState.clRenderer = renderer;
  if (renderer !== null) renderer.bind(clFrame, clWorld);
  sSetListener(clListener);

  // The game's client half, made once with the engine's services; core's
  // keys.ts and console.ts, the client and the screen call it from here.
  game_client_state.tempEntities = game !== null ?
    game.protocol.tempEntities :
    null;
  game_client_state.protocolId = game !== null ? game.protocol.id : "";
  game_client_state.assets = game !== null ? game.assets : NO_CLIENT_ASSETS;
  game_client_state.agent = game !== null ? game.agent : NO_AGENT_GAME;
  // Before renderer.init registers the cvar, so this is also its default
  r_nolerp_list.string = game_client_state.assets.noLerpModels.join(",");
  game_client_state.client = game !== null && game.createClient !== null ?
    game.createClient({
      renderer,
      Draw_CachePic,
      Draw_PicFromWad,
      Draw_Pic,
      Draw_TransPic,
      Draw_TransPicTranslate,
      Draw_SubPic,
      Draw_Character,
      Draw_String,
      Draw_Fill,
      Draw_FadeScreen,
      Draw_ConsoleBackground,
      sLocalSound,
      IN_RequestPointerLock,
      NET_MultiplayerAvailable,
      NET_LobbyServer,
      NET_QueryRooms,
      NET_CreateRoom,
      NET_LobbyJoinURL,
      NET_RoomURL,
      NET_CanHostInBrowser,
      NET_DefaultHostInBrowser,
      NET_HostRoom,
    }) :
    null;

  return {
    cls,
    cl,
    cl_name,
    cl_color,
    cl_rate,
    autosave,

    clearMemory: () => {
      clShutdownCSProgs(); // host.c Host_ClearMemory
      if (renderer !== null) renderer.session.clearMemory(); // D_FlushCaches
    },

    initPreLocal: () => {
      vInit();
      chaseInit();
    },

    /** @see WinQuake/wad.c W_LoadWadFile */
    loadWad: () => {
      const wadData = COM_LoadFile("gfx.wad");
      // as in C, fatal here: Draw_Init would fail on the first lump instead
      if (wadData === null) {
        Sys_Error(
          "W_LoadWadFile: couldn't load gfx.wad\n\n" +
            "The game's data did not load: it may be missing,\n" +
            "or the server could not be reached.",
        );
      }
      W_LoadWadFile(wadData);
      conPrintf("Loaded gfx.wad\n");
    },

    initClient: async ({
      host_basepal,
      getRealtime,
      developer,
    }) => {
      // gl_vidnt.c Check_Gamma reads -gamma itself; vid.ts takes it as an
      // argument. A missing or non-positive value would turn the palette white
      // (pow(x, 0) is 1; C has the same flaw), so fall back to the default.
      const gammaparm = comCheckParm("-gamma");
      const gammaval = gammaparm !== 0 ?
        qAtof(comArgsState.comArgv[gammaparm + 1] || "") :
        0;
      cvarRegisterVariable(vid_dprcap);
      cvarRegisterVariable(vid_vsync);
      await VID_Init(host_basepal, gammaval > 0 ? gammaval : null);

      // Wire Draw externals before Draw_Init so overlay canvas gets correct size
      Draw_SetExternals({
        vid: vid,
        host_basepal: host_basepal,
        d_8to24table: getPaletteTable(),
        Sbar_Changed: game_client_state.client !== null ?
          game_client_state.client.hudChanged :
          null,
        textureModeChanged: renderer !== null ?
          renderer.textureModeChanged :
          null,
      });

      Draw_Init();

      SCR_Init();
      // Fog_Init was in R_Init (Ironwail gl_rmisc.c); fog is client state
      // since the Renderer port, kept by hosts with no renderer too.
      Fog_Init(clFrame);
      // R_Init, which also registers the model uploader (ModelUploader)
      if (renderer !== null) await renderer.init();
      sInit();
      CDAudio_Init();
      // Sbar_Init
      const client = game_client_state.client;
      if (client !== null) client.initHud();
      clInit();
      IN_Init();

      // Wire cross-module externals
      conSetExternals({
        cls: cls,
        vid: vid,
        Draw_Character: Draw_Character,
        Draw_String: Draw_String,
        Draw_ConsoleBackground: Draw_ConsoleBackground,
        Draw_SetAlpha: Draw_SetAlpha,
        Draw_GetVirtualWidth: Draw_GetVirtualWidth,
        Draw_GetVirtualHeight: Draw_GetVirtualHeight,
        sLocalSound,
        getRealtime: getRealtime,
        developer: developer,
      });

      keySetExternals({
        cls: cls,
        Draw_GetVirtualHeight: Draw_GetVirtualHeight,
        Draw_SetCanvasScale: Draw_SetCanvasScale,
        scr_conscale: scr_conscale,
      });

      R_Efrag_Init(cl);
    },

    beforeFrame: () => {
      IN_Commands();
      IN_UpdateTouch();
    },

    sendCmd: () => {
      clSendCmd();
    },

    accumulateCmd: () => clAccumulateCmd(),

    readFromServer: () => {
      clReadFromServer();
    },

    isXRActive: () => isXRActive(),

    renderFrame: (maxfpsValue, now) => {
      // web-only: an agent step that draws nothing
      if (scr_state.scr_skipdraw === true) return;
      // R_CheckQuality and VID_DynResFrame
      if (renderer !== null) {
        renderer.beginFrame(maxfpsValue, cls.timedemo === true, now);
      }
      SCR_UpdateScreen();
    },

    updateAudio: () => {
      if (cls.signon === SIGNONS) {
        // The listener is where the renderer last drew from (XR: the head).
        // With no renderer its vectors stay zero, as the headless stub
        // renderer left r_origin, vpn, vright and vup (2.4).
        if (renderer !== null) {
          const fb = renderer.feedback;
          vectorCopy(fb.r_origin, clListener.origin);
          vectorCopy(fb.vpn, clListener.forward);
          vectorCopy(fb.vright, clListener.right);
          vectorCopy(fb.vup, clListener.up);
        }
        sUpdate(
          clListener.origin,
          clListener.forward,
          clListener.right,
          clListener.up,
        );
        clDecayLights();
      } else {
        sUpdate(vec3Origin, vec3Origin, vec3Origin, vec3Origin);
      }
      CDAudio_Update();
    },

    endLoadingPlaque: () => {
      SCR_EndLoadingPlaque();
    },

    onServerShutdown: () => {
      RTCLobby_ServerShutdown();
    },

    shutdownClient: () => {
      CDAudio_Shutdown();
      sShutdown();
      IN_Shutdown();
      if (renderer !== null) renderer.shutdown();
      VID_Shutdown();
    },

    clDisconnect,
    clEstablishConnection,
    clNextDemo,
    clStopPlayback,
    clClearSignons,
  };
}
