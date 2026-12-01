// Client half of WinQuake/host.c and host_cmd.c (step 6, S2/S3).
// Registers client init, frame, shutdown, and command hooks with host.js and
// host_cmd.js so dedicated servers (server/game_server.js) do not pull in the
// client, renderer, or Three.js. Browser-only platform modules are passed in by
// the entry point (main.js) via CL_Host_Register().

import { COM_CheckParm, Con_Printf, Q_atof } from "../../core/common.js";
import { Cmd_SetClientCallbacks } from "../../core/cmd.js";
import { Cvar_RegisterVariable } from "../../core/cvar.js";
import { vid_dprcap, vid_vsync } from "../../platform/vid_state.ts";
import { clc_stringcmd } from "./protocol.js";
import { COM_LoadFile } from "../../core/pak.js";
import { W_LoadWadFile } from "../../core/wad.ts";
import { Key_SetExternals } from "../../core/keys.js";
import { Con_SetExternals } from "../../core/console.js";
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
} from "../../core/net_main.js";
import { sv, svs } from "./server.ts";
import { ca_connected, cl, cls, SIGNONS } from "./client.js";
import {
  cl_color,
  CL_DecayLights,
  CL_Disconnect,
  CL_EstablishConnection,
  CL_Init,
  cl_name,
  CL_NextDemo,
  CL_ReadFromServer,
  CL_SendCmd,
} from "./cl_main.js";
import { CL_AccumulateCmd } from "./cl_input.js";
import { CL_StopPlayback } from "./cl_demo.js";
import { V_Init, V_RenderView, V_UpdatePalette } from "./view.js";
import { Chase_Init } from "./chase.js";
import {
  M_Init,
  M_Keydown,
  M_KeyRepeats,
  M_Menu_Main_f,
  M_SetExternals,
  M_ToggleMenu_f,
} from "./menu.js";
import { Sbar_Changed, Sbar_Init, Sbar_SetExternals } from "./sbar.js";
import {
  S_Init,
  S_LocalSound,
  S_SetListener,
  S_Shutdown,
  S_StopAllSounds,
  S_Update,
} from "../../core/snd_dma.js";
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
  Draw_SetCanvasScale,
  Draw_SetExternals,
  Draw_String,
  Draw_SubPic,
  Draw_TransPic,
  Draw_TransPicTranslate,
} from "../../core/gl_draw.js";
import {
  SCR_BeginLoadingPlaque,
  SCR_CenterPrint,
  scr_conscale,
  SCR_EndLoadingPlaque,
  SCR_Init,
  SCR_ModalMessage,
  SCR_SetExternals,
  SCR_UpdateScreen,
} from "./gl_screen.js";
import { R_Efrag_SetExternals } from "../../core/gl_refrag.js";
import { Fog_Init } from "../../core/gl_fog.js";
import { vec3_origin, VectorCopy } from "../../core/mathlib.ts";
import { cl_frame, cl_listener, cl_world } from "./cl_frame.js";
import { cl_state } from "./cl_state.ts";
import { Host_SetClientHooks } from "./host.js";
import { Host_Cmd_SetClientHooks } from "./host_cmd.js";
import { key_state } from "../../core/key_state.ts";
import { com_args_state } from "../../core/com_args_state.ts";

function noop() {}

/**
 * Registers the client host hooks with host.js and host_cmd.js.
 * `platform` carries the browser-only modules supplied by main.js (or defaults
 * to no-ops when omitted). `platform.renderer` is the Renderer port
 * (docs/engine-interfaces.md 2.5), or null for a host that draws nothing
 * (the headless host, decision 4).
 */
export function CL_Host_Register(platform = {}) {
  const vid = platform.vid ?? { width: 640, height: 480, fullbright: 0 };
  const getRenderer = platform.getRenderer ?? (() => null);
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

  // The client's frame and world, bound once; the renderer reads them every
  // frame (2.1, 2.2). Sound reads the listener (2.4).
  cl_state.cl_renderer = renderer;
  if (renderer !== null) renderer.bind(cl_frame, cl_world);
  S_SetListener(cl_listener);

  // GL_BeginRendering / GL_EndRendering (WinQuake/gl_vidnt.c). Clears colour
  // buffer so no earlier frame shows through; Three.js presents automatically.
  function _GL_BeginRendering() {
    const renderer = getRenderer();
    if (renderer) {
      renderer.clear(true, false, false);
    }
  }

  function _GL_EndRendering() {
    // Three.js presents automatically at end of rAF callback
  }

  Host_Cmd_SetClientHooks({
    cl_color,
    cl_name,
    CL_Disconnect,
    CL_EstablishConnection,
    CL_NextDemo,
    CL_StopPlayback,
    SCR_BeginLoadingPlaque,
    SCR_ModalMessage,
    ...(autosave !== null ?
      {
        Autosave_Consume: autosave.Autosave_Consume,
        Autosave_OfferDecision: autosave.Autosave_OfferDecision,
        Autosave_ReadMeta: autosave.Autosave_ReadMeta,
        AUTOSAVE_SLOT: autosave.AUTOSAVE_SLOT,
        Autosave_WriteMeta: autosave.Autosave_WriteMeta,
      } :
      {}),
  });

  Host_SetClientHooks({
    clearMemory: () => {
      if (renderer !== null) renderer.session.clearMemory(); // D_FlushCaches
    },

    initPreLocal: () => {
      V_Init();
      Chase_Init();
    },

    loadWad: () => {
      const wadData = COM_LoadFile("gfx.wad");
      if (wadData) {
        W_LoadWadFile(wadData);
        Con_Printf("Loaded gfx.wad\n");
      } else {
        Con_Printf("Warning: gfx.wad not found in pak\n");
      }
    },

    initMenus: () => {
      M_Init();
    },

    initClient: async ({
      host_basepal,
      getHostTime,
      getRealtime,
      developer,
    }) => {
      // gl_vidnt.c Check_Gamma reads -gamma itself; vid.js takes it as an
      // argument. A missing or non-positive value would turn the palette white
      // (pow(x, 0) is 1; C has the same flaw), so fall back to the default.
      const gammaparm = COM_CheckParm("-gamma");
      const gammaval = gammaparm !== 0 ?
        Q_atof(com_args_state.com_argv[gammaparm + 1] || "") :
        0;
      Cvar_RegisterVariable(vid_dprcap);
      Cvar_RegisterVariable(vid_vsync);
      await VID_Init(host_basepal, gammaval > 0 ? gammaval : null);

      // Wire Draw externals before Draw_Init so overlay canvas gets correct size
      Draw_SetExternals({
        vid: vid,
        host_basepal: host_basepal,
        d_8to24table: getPaletteTable(),
        Sbar_Changed: Sbar_Changed,
        textureModeChanged: renderer !== null ?
          renderer.textureModeChanged :
          null,
      });

      Draw_Init();

      M_SetExternals({
        key_dest_set: (v) => {
          key_state.key_dest = v;
        },
        key_dest_get: () => key_state.key_dest,
        cls: cls,
        sv: sv,
        svs: svs,
        cl: cl,
        vid: vid,
        Draw_CachePic: Draw_CachePic,
        Draw_TransPic: Draw_TransPic,
        Draw_Pic: Draw_Pic,
        Draw_Character: Draw_Character,
        Draw_Fill: Draw_Fill,
        Draw_FadeScreen: Draw_FadeScreen,
        Draw_ConsoleBackground: Draw_ConsoleBackground,
        Draw_String: Draw_String,
        S_LocalSound: S_LocalSound,
        SCR_BeginLoadingPlaque: SCR_BeginLoadingPlaque,
        IN_RequestPointerLock: IN_RequestPointerLock,
        host_time_get: getHostTime,
        realtime_get: getRealtime,
        CL_NextDemo: CL_NextDemo,
        NET_QueryRooms: NET_QueryRooms,
        NET_CreateRoom: NET_CreateRoom,
        NET_LobbyServer: NET_LobbyServer,
        NET_LobbyJoinURL: NET_LobbyJoinURL,
        NET_RoomURL: NET_RoomURL,
        NET_MultiplayerAvailable: NET_MultiplayerAvailable,
        NET_CanHostInBrowser: NET_CanHostInBrowser,
        NET_DefaultHostInBrowser: NET_DefaultHostInBrowser,
        NET_HostRoom: NET_HostRoom,
        SCR_CenterPrint: SCR_CenterPrint,
        cl_name: cl_name,
        Draw_TransPicTranslate: Draw_TransPicTranslate,
        Draw_SubPic: Draw_SubPic,
      });

      SCR_Init();
      // Fog_Init was in R_Init (Ironwail gl_rmisc.c); fog is client state
      // since the Renderer port, kept by hosts with no renderer too.
      Fog_Init(cl_frame);
      // R_Init, which also registers the model uploader (ModelUploader)
      if (renderer !== null) await renderer.init();
      S_Init();
      CDAudio_Init();
      Sbar_SetExternals({
        cl: cl,
        vid: vid,
        Draw_Pic: Draw_Pic,
        Draw_TransPic: Draw_TransPic,
        Draw_Character: Draw_Character,
        Draw_String: Draw_String,
        Draw_Fill: Draw_Fill,
        Draw_PicFromWad: Draw_PicFromWad,
        Draw_CachePic: Draw_CachePic,
        hipnotic: com_args_state.hipnotic,
        rogue: com_args_state.rogue,
      });
      Sbar_Init();
      CL_Init();
      IN_Init();

      // Wire cmd.js to client state for Cmd_ForwardToServer
      Cmd_SetClientCallbacks({
        getClientState: () => ({ cls: cls, ca_connected: ca_connected }),
        clc_stringcmd: clc_stringcmd,
      });

      // Wire cross-module externals
      Con_SetExternals({
        cls: cls,
        vid: vid,
        Draw_Character: Draw_Character,
        Draw_String: Draw_String,
        Draw_ConsoleBackground: Draw_ConsoleBackground,
        Draw_GetVirtualWidth: Draw_GetVirtualWidth,
        Draw_GetVirtualHeight: Draw_GetVirtualHeight,
        SCR_UpdateScreen: SCR_UpdateScreen,
        SCR_EndLoadingPlaque: SCR_EndLoadingPlaque,
        M_Menu_Main_f: M_Menu_Main_f,
        S_LocalSound: S_LocalSound,
        getRealtime: getRealtime,
        developer: developer,
      });

      SCR_SetExternals({
        vid: vid,
        cls: cls,
        cl: cl,
        V_RenderView: V_RenderView,
        V_UpdatePalette: V_UpdatePalette,
        GL_BeginRendering: _GL_BeginRendering,
        GL_EndRendering: _GL_EndRendering,
        S_StopAllSounds: S_StopAllSounds,
      });

      Key_SetExternals({
        cls: cls,
        vid: vid,
        Draw_GetVirtualWidth: Draw_GetVirtualWidth,
        Draw_GetVirtualHeight: Draw_GetVirtualHeight,
        Draw_SetCanvasScale: Draw_SetCanvasScale,
        scr_conscale: scr_conscale,
        SCR_UpdateScreen: SCR_UpdateScreen,
        M_Keydown: M_Keydown,
        M_KeyRepeats: M_KeyRepeats,
        M_ToggleMenu_f: M_ToggleMenu_f,
      });

      R_Efrag_SetExternals({
        cl: cl,
      });
    },

    beforeFrame: () => {
      IN_Commands();
      IN_UpdateTouch();
    },

    sendCmd: () => {
      CL_SendCmd();
    },

    accumulateCmd: () => CL_AccumulateCmd(),

    readFromServer: () => {
      CL_ReadFromServer();
    },

    isXRActive: () => isXRActive(),

    renderFrame: (maxfpsValue) => {
      // R_CheckQuality and VID_DynResFrame
      if (renderer !== null) {
        renderer.beginFrame(maxfpsValue, cls.timedemo === true);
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
          VectorCopy(fb.r_origin, cl_listener.origin);
          VectorCopy(fb.vpn, cl_listener.forward);
          VectorCopy(fb.vright, cl_listener.right);
          VectorCopy(fb.vup, cl_listener.up);
        }
        S_Update(
          cl_listener.origin,
          cl_listener.forward,
          cl_listener.right,
          cl_listener.up,
        );
        CL_DecayLights();
      } else {
        S_Update(vec3_origin, vec3_origin, vec3_origin, vec3_origin);
      }
      CDAudio_Update();
    },

    endLoadingPlaque: () => {
      SCR_EndLoadingPlaque();
    },

    disconnect: () => {
      CL_Disconnect();
    },

    nextDemo: () => {
      CL_NextDemo();
    },

    onServerShutdown: () => {
      RTCLobby_ServerShutdown();
    },

    shutdownClient: () => {
      CDAudio_Shutdown();
      S_Shutdown();
      IN_Shutdown();
      if (renderer !== null) renderer.shutdown();
      VID_Shutdown();
    },
  });
}
