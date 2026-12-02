// Ported from: WinQuake/host.c -- coordinates spawning and killing of local servers

import { URL_SAFE } from "../../platform/trust.ts";
import { Sys_Error, Sys_FloatTime, Sys_Printf } from "../../platform/sys.ts";
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import {
  Storage_GetSetting,
  Storage_SetSetting,
} from "../../platform/storage_port.ts";
import {
  COM_CheckParm,
  COM_Init,
  COM_SetHostError,
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  LOC_Init,
  LOC_Shutdown,
  MSG_WriteByte,
  Q_atoi,
  SZ_Clear,
} from "../../core/common.js";
import { svc_disconnect } from "../../core/protocol_defs.ts";
import { MAX_SCOREBOARD } from "../../core/engine_defs.ts";
import {
  Cvar_RegisterVariable,
  Cvar_SetServerBroadcast,
  Cvar_SetValue,
  cvar_t,
  Cvar_WriteVariables,
} from "../../core/cvar.js";
import {
  Cbuf_AddText,
  Cbuf_Execute,
  Cbuf_Init,
  Cbuf_InsertText,
  Cbuf_IsEmpty,
  Cmd_Init,
} from "../../core/cmd.js";
import { Memory_Init } from "../../core/zone.ts";
import { COM_LoadFile, COM_PreloadLooseConfigs } from "../../core/pak.js";
import { key_game, Key_Init, Key_WriteBindings } from "../../core/keys.js";
import {
  _sprintf,
  Con_DPrintf as RealConDPrintf,
  Con_Init,
  Con_Printf as RealConPrintf,
} from "../../core/console.js";
import { PR_Init } from "../../core/pr_edict.js";
import { Mod_ClearAll, Mod_Init, R_InitTextures } from "../../core/model.js";
import {
  NET_CanSendMessage,
  NET_GetMessage,
  NET_Init,
  NET_Poll,
  NET_SendMessage,
  NET_SendToAll,
  NET_Shutdown,
} from "../../core/net_main.js";
import {
  SV_CheckForNewClients,
  SV_ClearDatagram,
  SV_DropClient,
  SV_Init,
  SV_SendClientMessages,
} from "./sv_main.js";
import { SV_RunClients } from "./sv_user.js";
import { SV_Physics } from "./sv_phys.js";
import {
  client_t,
  coop,
  deathmatch,
  fraglimit,
  skill,
  sv,
  svs,
  teamplay,
  timelimit,
} from "./server.ts";
import { server_context } from "../../core/server_context.ts";
import { SV_BroadcastPrintf } from "./sv_send.ts";
import { ca_connected, cl, cls } from "./client.js";
import { Host_InitCommands, Host_MaybeOfferContinue } from "./host_cmd.js";
import { host_state, host_timing } from "./host_state.ts";
import { qcvm } from "../../core/progs_state.ts";
import { key_state } from "../../core/key_state.ts";
import { com_args_state } from "../../core/com_args_state.ts";

// Client host hooks registered by cl_host.js (browser/headless client) so the
// dedicated server never imports client, renderer, or Three.js modules.
let _clientHooks = {
  clearMemory: null,
  initPreLocal: null,
  loadWad: null,
  initMenus: null,
  initParticles: null,
  initClient: null,
  beforeFrame: null,
  sendCmd: null,
  accumulateCmd: null,
  readFromServer: null,
  isXRActive: null,
  renderFrame: null,
  updateAudio: null,
  endLoadingPlaque: null,
  disconnect: null,
  nextDemo: null,
  onServerShutdown: null,
  shutdownClient: null,
};

/**
 * Registers client lifecycle and frame hooks with host.js (called by
 * cl_host.js and client modules).
 */
export function Host_SetClientHooks(hooks) {
  _clientHooks = { ..._clientHooks, ...hooks };
}

// A server can always be started, even if the system started out as a client
// to a remote system.
//
// A client can NOT be started if the system started as a dedicated server.
//
// Memory is cleared / released when a server or client begins, not when they end.

// host_parms, host_initialized, host_basepal, host_colormap and host_client
// are host_state's fields, and the timing globals host_timing's
// (host_state.ts).

let oldrealtime = 0;

const host_framerate = new cvar_t("host_framerate", "0"); // set for slow motion
// johnfitz: scales game time (0.5 = half speed); 0 is off
export const host_timescale = new cvar_t("host_timescale", "0");
// QuakeSpasm/Ironwail: render frame cap. Values above 72, or 0 (uncapped),
// turn on renderer/network isolation (see _Host_FilterTime): frames draw at
// the display's rate (requestAnimationFrame) while the game ticks at 72 Hz.
// The default is Ironwail's 250 (QuakeSpasm's is 72), so 90/120/165 Hz
// displays don't skip frames; 72 or below keeps WinQuake's single loop, and
// 0 removes the cap for displays above 250 Hz.
export const host_maxfps = new cvar_t(
  "host_maxfps",
  "250",
  true,
  false,
  URL_SAFE,
);
export const host_speeds = new cvar_t("host_speeds", "0"); // set for running times

export const sys_ticrate = new cvar_t("sys_ticrate", "0.05");
export const serverprofile = new cvar_t("serverprofile", "0");

export const samelevel = new cvar_t("samelevel", "0");
export const noexit = new cvar_t("noexit", "0", false, true);

const developer = new cvar_t("developer", "0");

const pausable = new cvar_t("pausable", "1");

const temp1 = new cvar_t("temp1", "0");

// for the 2021 re-release (Ironwail host.c): its StartFrame writes campaign
// every frame, mg1 reads horde, and every progs reads sv_cheats
export const campaign = new cvar_t("campaign", "0");
export const horde = new cvar_t("horde", "0");
export const sv_cheats = new cvar_t("sv_cheats", "0");

/**
 * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval, Max_Fps_f).
 * When it is on, render frames run at up to host_maxfps while CL_SendCmd and
 * the local server frame run at their own 72 Hz tick.
 *
 * host_netinterval: the tick length, or 0 when off (WinQuake's single loop)
 * host_netframetime: the length of this frame's tick, which CL_SendMove sends
 * 	as msec. It equals host_frametime when isolation is off.
 * host_netaccum: game time not yet ticked. Client prediction runs a partial
 * 	command of this length so the view moves between ticks.
 */
export const HOST_NETINTERVAL = 1.0 / 72.0;
let host_renderaccum = 0;
let host_rawframetime = 0;
// render time since the view last turned (CL_AccumulateCmd)
let host_lookframetime = 0;

// Re-exported from server.ts under the names the client modules import from
// here: sv (client-side prediction) and the game cvars.
export {
  coop,
  deathmatch,
  fraglimit,
  skill,
  sv,
  teamplay,
  timelimit,
} from "./server.ts";
// Host.c's, moved to sv_send.ts so the server needn't import this module
export { SV_BroadcastPrintf, SV_ClientPrintf } from "./sv_send.ts";

/**
 * This clears all the memory used by both the client and server, but does
 * not reinitialize anything.
 */
export function Host_ClearMemory() {
  Con_DPrintf("Clearing memory\n");
  if (_clientHooks.clearMemory !== null) _clientHooks.clearMemory();
  Mod_ClearAll();

  // JS doesn't have hunk memory to free (GC handles it)

  cls.signon = 0;

  // Clear sv and cl structures - in JS we reset key fields
  // sv is reset in SV_SpawnServer via Object.assign
  // cl is reset in CL_ClearState
}

/** @param {import("../../core/game_module.ts").GameModule} game */
function Host_InitLocal(game) {
  Host_InitCommands(game);

  Cvar_RegisterVariable(host_framerate);
  Cvar_RegisterVariable(host_timescale); // johnfitz
  Cvar_RegisterVariable(host_maxfps);
  Cvar_RegisterVariable(host_speeds);
  Cvar_RegisterVariable(sys_ticrate);
  Cvar_RegisterVariable(serverprofile);

  Cvar_RegisterVariable(fraglimit);
  Cvar_RegisterVariable(timelimit);
  Cvar_RegisterVariable(teamplay);

  Cvar_RegisterVariable(samelevel);
  Cvar_RegisterVariable(noexit);

  Cvar_RegisterVariable(developer);

  Cvar_RegisterVariable(skill);
  Cvar_RegisterVariable(deathmatch);
  Cvar_RegisterVariable(coop);

  Cvar_RegisterVariable(pausable);

  Cvar_RegisterVariable(temp1);

  Cvar_RegisterVariable(campaign);
  Cvar_RegisterVariable(horde);
  Cvar_RegisterVariable(sv_cheats);

  Host_FindMaxClients();

  host_timing.host_time = 1.0; // so a think at time 0 won't get called
}

/**
 * Mirrors WinQuake/host.c Host_FindMaxClients, without -dedicated: the
 * dedicated room is server/game_server.js, which never runs Host_Init. In the
 * browser, main.js passes -listen from ?listen=N.
 */
export function Host_FindMaxClients() {
  svs.maxclients = 1;

  const i = COM_CheckParm("-listen");
  if (i !== 0) {
    if (i !== com_args_state.com_argc - 1) {
      svs.maxclients = Q_atoi(com_args_state.com_argv[i + 1]);
    } else {
      svs.maxclients = 8;
    }
  }

  if (svs.maxclients < 1) {
    svs.maxclients = 8;
  } else if (svs.maxclients > MAX_SCOREBOARD) {
    svs.maxclients = MAX_SCOREBOARD;
  }

  svs.maxclientslimit = svs.maxclients;
  if (svs.maxclientslimit < 4) {
    svs.maxclientslimit = 4;
  }

  // Allocate client slots
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new client_t();
  }

  cls.state = 1; // ca_disconnected

  if (svs.maxclients > 1) {
    Cvar_SetValue("deathmatch", 1.0);
  } else {
    Cvar_SetValue("deathmatch", 0.0);
  }
}

// Host_Init

/**
 * game is the game module (GameModule, game_module.ts) the entry point
 * passes: Icaro's addition to the C signature, where the game was linked in.
 * @param {import("../../core/game_module.ts").GameModule} game
 */
export async function Host_Init(parms, game) {
  host_state.host_parms = parms;
  server_context.game = game;

  Memory_Init();
  Cbuf_Init();
  Cmd_Init(game.defaultCfg);
  if (_clientHooks.initPreLocal !== null) _clientHooks.initPreLocal();
  COM_Init(); // registers "registered" and runs COM_CheckRegistered
  Host_InitLocal(game);

  Con_Printf("Icaro Engine Version 1.09\n");
  Con_Printf("Exe: icaro-engine (JavaScript/Three.js)\n");

  if (_clientHooks.loadWad !== null) _clientHooks.loadWad();

  Key_Init();
  Con_Init();

  // Wire up the real console print functions so all modules use the actual console
  Con_SetPrintFunctions(RealConPrintf, RealConDPrintf);

  if (_clientHooks.initMenus !== null) _clientHooks.initMenus();
  PR_Init(game.progs);
  Mod_Init();
  NET_Init();
  SV_Init();
  if (_clientHooks.initParticles !== null) _clientHooks.initParticles();

  // Wire up cvar server broadcast callback
  Cvar_SetServerBroadcast(function (msg) {
    if (sv.active) {
      SV_BroadcastPrintf("%s", msg);
    }
  });

  R_InitTextures(); // needed even for dedicated servers

  // Load palette and colormap from pak
  const paletteData = COM_LoadFile("gfx/palette.lmp");
  if (paletteData) {
    host_state.host_basepal = new Uint8Array(paletteData);
  } else {
    Con_Printf("Warning: gfx/palette.lmp not found\n");
  }

  const colormapData = COM_LoadFile("gfx/colormap.lmp");
  if (colormapData) {
    host_state.host_colormap = new Uint8Array(colormapData);
  } else {
    Con_Printf("Warning: gfx/colormap.lmp not found\n");
  }

  if (_clientHooks.initClient !== null) {
    await _clientHooks.initClient({
      host_basepal: host_state.host_basepal,
      host_colormap: host_state.host_colormap,
      getHostTime: () => host_timing.host_time,
      getRealtime: () => host_timing.realtime,
      getHostFrametime: () => host_timing.host_frametime,
      developer,
    });
  }

  // Web-only: exec reads synchronously, and loose files are fetched on
  // demand, so the game directories' loose *.cfg files load first (pak.js)
  await COM_PreloadLooseConfigs();

  Cbuf_InsertText("exec quake.rc\n");

  // Default WASD bindings for the web port (after quake.rc so user config can override)
  Cbuf_AddText("bind w +forward\n");
  Cbuf_AddText("bind s +back\n");
  Cbuf_AddText("bind a +moveleft\n");
  Cbuf_AddText("bind d +moveright\n");
  Cbuf_AddText("bind SPACE +jump\n");
  Cbuf_AddText("bind MOUSE1 +attack\n");

  // Always run by default for the web port
  Cbuf_AddText("cl_forwardspeed 400\n");
  Cbuf_AddText("cl_backspeed 400\n");

  // Load saved config from persistent settings (overrides defaults above)
  const savedConfig = Storage_GetSetting(CONFIG_STORAGE_KEY);
  if (savedConfig !== null) {
    Cbuf_AddText(savedConfig);
    Con_Printf("Loaded saved config from localStorage\n");
  }

  // Save config on page unload
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", function () {
      Host_WriteConfiguration();
    });

    window.addEventListener("pagehide", Host_PageHide);
  }

  LOC_Init(); // for 2021 rerelease support (Ironwail host.c)

  host_state.host_initialized = true;

  Sys_Printf("Host_Init complete\n");
}

/** Runs server simulation for the current frame */
export function Host_ServerFrame() {
  // run the world state
  if (qcvm.pr_global_struct) {
    qcvm.pr_global_struct.frametime = host_timing.host_frametime;
  }

  // set the time and clear the general datagram
  SV_ClearDatagram();

  // check for new clients
  SV_CheckForNewClients();

  // read client messages
  SV_RunClients();

  // move things around and think
  // always pause in single player if in console or menus
  if (!sv.paused && (svs.maxclients > 1 || key_state.key_dest === key_game)) {
    SV_Physics();
  }

  // send all messages to the clients
  SV_SendClientMessages();
}

// Host_Frame
//
// Runs all active servers

// host.c Host_Frame statics for serverprofile
let serverprofile_timetotal = 0;
let serverprofile_timecount = 0;

export function Host_Frame(time) {
  if (serverprofile.value === 0) {
    _Host_Frame(time);
    return;
  }

  const time1 = Sys_FloatTime();
  _Host_Frame(time);
  const time2 = Sys_FloatTime();

  serverprofile_timetotal += time2 - time1;
  serverprofile_timecount++;

  if (serverprofile_timecount < 1000) {
    return;
  }

  const m = Math.trunc(
    serverprofile_timetotal * 1000 / serverprofile_timecount,
  );
  serverprofile_timecount = 0;
  serverprofile_timetotal = 0;
  let c = 0;
  for (let i = 0; i < svs.maxclients; i++) {
    if (svs.clients[i].active) {
      c++;
    }
  }

  Con_Printf("serverprofile: %2i clients %2i msec\n", c, m);
}

// host.c _Host_Frame; the try/catch stands in for its setjmp(host_abortserver)
function _Host_Frame(time) {
  try {
    _Host_Frame_Internal(time);
  } catch (e) {
    // Host_Error and Host_EndGame throw to recover (like C's longjmp).
    // Catch and continue to next frame.
    if (e.message && e.message.startsWith("Host_Error:")) {
      Con_Printf("%s\n", e.message);
    } else if (e.message && e.message.startsWith("Host_EndGame:")) {
      // Normal game end (demo finished, disconnect, etc.) - no need to log
    } else {
      // Unexpected error - re-throw
      throw e;
    }
  }
}

// host.c _Host_Frame statics for host_speeds
let host_speeds_time1 = 0;
let host_speeds_time2 = 0;
let host_speeds_time3 = 0;

let autosave_offer_done = false;

/** Web-only: run once by the first frame that empties the command buffer */
let host_configdone = null;

/**
 * Web-only: calls callback once the startup command text (quake.rc, the
 * default binds and the saved config, all queued by Host_Init) has run, at the
 * end of the first frame that leaves the command buffer empty. A `wait` in a
 * config only delays it.
 */
export function Host_SetConfigDoneCallback(callback) {
  host_configdone = callback;
}

function _Host_Frame_Internal(time) {
  // keep the random time dependent
  // Math.random() is already random in JS

  // decide the simulation time
  if (!_Host_FilterTime(time)) {
    return; // don't run too fast, or packets will flood out
  }

  // allow mice, external controllers, and touch controls to update
  if (_clientHooks.beforeFrame !== null) _clientHooks.beforeFrame();

  // process console commands
  Cbuf_Execute();

  // Web-only: once quake.rc and the saved config have run (main.js: a URL's
  // ?cfg. settings go on top of them)
  if (host_configdone !== null && Cbuf_IsEmpty()) {
    const callback = host_configdone;
    host_configdone = null;
    callback();
  }

  // Web-only: offer to continue the autosave once per page load (autosave.js)
  if (autosave_offer_done === false) {
    autosave_offer_done = Host_MaybeOfferContinue();
  }

  NET_Poll();

  if (host_timing.host_netinterval === 0) {
    host_timing.host_netframetime = host_timing.host_frametime;

    // if running the server locally, make intentions now
    if (sv.active && _clientHooks.sendCmd !== null) {
      _clientHooks.sendCmd();
    }

    // server operations

    if (sv.active) {
      Host_ServerFrame();
    }

    // client operations

    // if running the server remotely, send intentions now after
    // the incoming messages have been read
    if (!sv.active && _clientHooks.sendCmd !== null) {
      _clientHooks.sendCmd();
    }
  } else {
    _Host_NetFrame();
  }

  host_timing.host_time += host_timing.host_frametime;

  // fetch results from server
  if (cls.state === ca_connected && _clientHooks.readFromServer !== null) {
    _clientHooks.readFromServer();
  }

  // update video
  if (host_speeds.value !== 0) {
    host_speeds_time1 = Sys_FloatTime();
  }

  if (_clientHooks.renderFrame !== null) {
    _clientHooks.renderFrame(host_maxfps.value);
  }

  if (host_speeds.value !== 0) {
    host_speeds_time2 = Sys_FloatTime();
  }

  // update audio
  if (_clientHooks.updateAudio !== null) {
    _clientHooks.updateAudio();
  }

  if (host_speeds.value !== 0) {
    const pass1 = Math.trunc((host_speeds_time1 - host_speeds_time3) * 1000);
    host_speeds_time3 = Sys_FloatTime();
    const pass2 = Math.trunc((host_speeds_time2 - host_speeds_time1) * 1000);
    const pass3 = Math.trunc((host_speeds_time3 - host_speeds_time2) * 1000);
    Con_Printf(
      "%3i tot %3i server %3i gfx %3i snd\n",
      pass1 + pass2 + pass3,
      pass1,
      pass2,
      pass3,
    );
  }

  host_timing.host_framecount++;
}

// Host_NetTickTime
//
// Renderer/network isolation: how much of the untimed game time accum (in
// seconds, this frame's time included) to run as this frame's tick, or 0 for
// no tick. The caller subtracts the result from accum. At most one tick runs
// per frame.
//
// Ironwail (_Host_Frame) runs one tick of all of accum once it reaches the
// interval. On a 90 Hz display that is a 45 Hz tick, and with frame-time
// jitter around 72 Hz it drops a tick and then runs a double one. Deliberate
// deviation: a tick is one interval, so a display at 72 Hz or faster keeps a
// 72 Hz average, with the remainder carried; a tick that comes up to 1 ms
// early still runs, which absorbs timer jitter. When frames are slower than
// the interval the tick takes all but one interval, so a 60 Hz display
// settles at one 1/60 s tick per frame and the carry never grows past one
// interval. The total of all ticks plus accum is always the total frame time.
export const HOST_NETTICK_SLACK = 0.001;

export function Host_NetTickTime(accum, interval) {
  if (accum < interval - HOST_NETTICK_SLACK) {
    return 0;
  }

  return Math.max(interval, accum - interval);
}

/**
 * QuakeSpasm/Ironwail Max_Fps_f: isolation is on when host_maxfps is above 72
 * or 0. Deviation: it is also on during a WebXR session, where the headset
 * sets the frame rate and every XR frame has to be drawn. A timedemo keeps
 * the single loop, so it runs as fast as WinQuake's.
 */
function _Host_IsXRActive() {
  return _clientHooks.isXRActive !== null && _clientHooks.isXRActive() === true;
}

function Host_UpdateNetInterval() {
  const maxfps = host_maxfps.value;
  let interval = 0;
  if (
    cls.timedemo !== true && (maxfps > 72 || maxfps <= 0 || _Host_IsXRActive())
  ) {
    interval = HOST_NETINTERVAL;
  }

  if (interval === host_timing.host_netinterval) {
    return;
  }

  if (interval !== 0) {
    Con_Printf("Using renderer/network isolation.\n");
  } else {
    Con_Printf("Disabling renderer/network isolation.\n");
  }

  host_timing.host_netinterval = interval;
  host_timing.host_netaccum = 0;
  host_renderaccum = 0;
  host_lookframetime = 0;
}

/**
 * Returns false if the time is too short to run a frame
 * (exported for tests)
 */
export function _Host_FilterTime(time) {
  host_timing.realtime += time;

  Host_UpdateNetInterval();

  if (host_timing.host_netinterval === 0) {
    // Don't run too fast - cap at 72 FPS (host_maxfps, 72 or below;
    // QuakeSpasm clamps it to 10 or more)
    // This prevents packets from flooding out and keeps physics consistent
    if (
      cls.timedemo !== true &&
      host_timing.realtime - oldrealtime < 1.0 / Math.max(10, host_maxfps.value)
    ) {
      return false; // framerate is too high
    }
  } else {
    // QuakeSpasm/Ironwail Host_GetFrameInterval: cap render frames at
    // host_maxfps (0 = uncapped). A WebXR session draws every XR frame.
    const maxfps = host_maxfps.value;
    if (maxfps > 0 && _Host_IsXRActive() !== true) {
      host_renderaccum += time;
      const step = Host_NetTickTime(
        host_renderaccum,
        1.0 / Math.min(maxfps, 1000),
      );
      if (step === 0) {
        return false; // framerate is too high
      }
      host_renderaccum -= step;
    }
  }

  host_rawframetime = host_timing.realtime - oldrealtime;
  host_timing.host_frametime = host_rawframetime;
  oldrealtime = host_timing.realtime;

  // johnfitz -- host_timescale is more intuitive than host_framerate.
  // As in Ironwail, a scaled frame skips the long/short frame clamp.
  if (host_timescale.value > 0) {
    host_timing.host_frametime *= host_timescale.value;
  } else if (host_framerate.value > 0) {
    host_timing.host_frametime = host_framerate.value;
  } else {
    // don't allow really long or short frames
    if (host_timing.host_frametime > 0.1) {
      host_timing.host_frametime = 0.1;
    }
    if (host_timing.host_frametime < 0.001) {
      host_timing.host_frametime = 0.001;
    }
  }

  return true;
}

/**
 * Ironwail _Host_Frame's network block, run instead of WinQuake's CL_SendCmd /
 * Host_ServerFrame calls while isolation is on. A frame with no tick only
 * turns the view (CL_AccumulateCmd).
 *
 * During CL_SendCmd host_frametime is the render time since the view last
 * turned: this frame's, or every frame's since the last tick when
 * CL_AccumulateCmd couldn't turn it. So keyboard, stick and XR turning in
 * CL_BaseMove / IN_Move cover each frame once. CL_SendMove sends the tick's
 * length (host_netframetime). The local server runs with host_frametime set
 * to the tick's length.
 * (exported for tests)
 */
export function _Host_NetFrame() {
  let dt = host_rawframetime;
  if (dt < 0) dt = 0;
  if (dt > 0.2) dt = 0.2; // Ironwail's CLAMP( 0.0, time, 0.2 )
  host_timing.host_netaccum += dt;

  const tick = Host_NetTickTime(
    host_timing.host_netaccum,
    host_timing.host_netinterval,
  );
  if (tick === 0) {
    if (
      _clientHooks.accumulateCmd !== null && _clientHooks.accumulateCmd()
    ) {
      host_lookframetime = 0;
    } else {
      host_lookframetime += host_timing.host_frametime;
    }
    return;
  }

  host_timing.host_netaccum -= tick;

  // Ironwail scales the tick, so ticks keep their real-time rate and
  // each one covers more or less game time
  if (host_timescale.value > 0) {
    host_timing.host_netframetime = tick * host_timescale.value;
  } else if (host_framerate.value > 0) {
    host_timing.host_netframetime = host_framerate.value;
  } else {
    // don't allow really long ticks, as WinQuake's _Host_FilterTime
    // (Ironwail allows up to 0.2)
    host_timing.host_netframetime = tick > 0.1 ? 0.1 : tick;
  }

  let lookframetime = host_lookframetime + host_timing.host_frametime;
  if (lookframetime > 0.1) {
    lookframetime = 0.1;
  }
  host_lookframetime = 0;

  // if running the server locally, make intentions now
  if (sv.active) {
    _Host_SendCmd(lookframetime);
  }

  if (sv.active) {
    const renderframetime = host_timing.host_frametime;
    host_timing.host_frametime = host_timing.host_netframetime;
    try {
      Host_ServerFrame();
    } finally {
      host_timing.host_frametime = renderframetime;
    }
  }

  // if running the server remotely, send intentions now after
  // the incoming messages have been read
  if (!sv.active) {
    _Host_SendCmd(lookframetime);
  }
}

// CL_SendCmd with host_frametime set to lookframetime
function _Host_SendCmd(lookframetime) {
  if (_clientHooks.sendCmd === null) return;
  const renderframetime = host_timing.host_frametime;
  host_timing.host_frametime = lookframetime;
  try {
    _clientHooks.sendCmd();
  } finally {
    host_timing.host_frametime = renderframetime;
  }
}

// The vsprintf of Host_Error and Host_EndGame. Deviation from C: a message
// with no arguments is left as it is, because callers join map, model and
// player names into it, and a % in one isn't a conversion.
function _Host_FormatMessage(format, args) {
  return args.length === 0 ? String(format) : _sprintf(format, ...args);
}

// Host_Error
//
// This shuts down both the client and server
let host_error_reentrancy = false;

export function Host_Error(error, ...args) {
  const message = _Host_FormatMessage(error, args);

  if (host_error_reentrancy) {
    Sys_Error("Host_Error: recursively entered - " + message);
  }

  host_error_reentrancy = true;

  // Web deviation: finally, because a JavaScript exception in the shutdown
  // doesn't end the program (host_guard.js carries on), and a flag left set
  // would make the next Host_Error fatal
  try {
    if (_clientHooks.endLoadingPlaque !== null) {
      _clientHooks.endLoadingPlaque(); // reenable screen updates
    }

    Con_Printf("Host_Error: " + message + "\n");

    if (sv.active) {
      Host_ShutdownServer(false);
    }

    if (_clientHooks.disconnect !== null) _clientHooks.disconnect();
    cls.demonum = -1;
    cl.intermission = 0; // johnfitz (QuakeSpasm/Ironwail) -- for errors during intermissions (changelevel with no map found, etc.)
  } finally {
    host_error_reentrancy = false;
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new Error("Host_Error: " + message);
}

// common.js can't import this module, so SZ_GetSpace reaches Host_Error
// through this hook. Installed at load so the room server, which doesn't run
// Host_Init, has it too.
COM_SetHostError(Host_Error);

// The host services the server modules call up into (core/server_context.ts)
server_context.Host_Error = Host_Error;
server_context.Host_ClearMemory = Host_ClearMemory;
server_context.Host_Shutdown = Host_Shutdown;
server_context.Host_ShutdownServer = Host_ShutdownServer;

/** End the current game */
export function Host_EndGame(format, ...args) {
  const message = _Host_FormatMessage(format, args);

  Con_DPrintf("Host_EndGame: %s\n", message);

  if (sv.active) {
    Host_ShutdownServer(false);
  }

  if (cls.demonum !== -1) {
    if (_clientHooks.nextDemo !== null) _clientHooks.nextDemo();
  } else {
    if (_clientHooks.disconnect !== null) _clientHooks.disconnect();
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new Error("Host_EndGame: " + message);
}

// Host_ShutdownServer
//
// This only happens at the end of a game, not between levels

// Cached buffer for Host_ShutdownServer disconnect message (avoid per-call allocations)
const _shutdownBuf = new Uint8Array(4);
const _shutdownMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _shutdownBuf,
  maxsize: 4,
  cursize: 0,
};

// Web addition: set by Host_PageHide. A closing tab can't wait up to 3 s for
// a backed-up connection to drain and 5 s more in NET_SendToAll, so it tries
// each send once.
let host_shutdown_nowait = false;

export function Host_ShutdownServer(crash) {
  if (sv.active === false) {
    return;
  }

  sv.active = false;

  // stop all client sounds immediately
  if (cls.state === ca_connected && _clientHooks.disconnect !== null) {
    _clientHooks.disconnect();
  }

  // flush any pending messages - like the score!!!
  const start = Sys_FloatTime();
  let count;
  do {
    count = 0;
    for (let i = 0; i < svs.maxclients; i++) {
      host_state.host_client = svs.clients[i];
      if (
        host_state.host_client.active &&
        host_state.host_client.message.cursize > 0
      ) {
        if (NET_CanSendMessage(host_state.host_client.netconnection)) {
          NET_SendMessage(
            host_state.host_client.netconnection,
            host_state.host_client.message,
          );
          SZ_Clear(host_state.host_client.message);
        } else {
          NET_GetMessage(host_state.host_client.netconnection);
          count++;
        }
      }
    }

    if ((Sys_FloatTime() - start) > (host_shutdown_nowait === true ? 0 : 3.0)) {
      break;
    }
  } while (count > 0);

  // make sure all the clients know we're disconnecting
  _shutdownMsg.cursize = 0;
  MSG_WriteByte(_shutdownMsg, svc_disconnect);
  count = NET_SendToAll(_shutdownMsg, host_shutdown_nowait === true ? 0 : 5);
  if (count > 0) {
    Con_Printf(
      "Host_ShutdownServer: NET_SendToAll failed for " + count + " clients\n",
    );
  }

  // drop all active clients
  for (let i = 0; i < svs.maxclients; i++) {
    if (svs.clients[i] != null && svs.clients[i].active) {
      host_state.host_client = svs.clients[i];
      SV_DropClient(crash);
    }
  }

  // clear structures
  Object.assign(sv, new (sv.constructor)());

  // Web addition: a room hosted in this browser ends with its server
  if (_clientHooks.onServerShutdown !== null) {
    _clientHooks.onServerShutdown();
  }
}

/**
 * Web addition. A listen server's tab going away ends its game as quitting
 * does (Host_Quit_f -> CL_Disconnect -> Host_ShutdownServer), so the other
 * players get svc_disconnect instead of waiting out net_messagetimeout. A
 * page that is going away may not flush what it sends; joiners then see
 * their connection close. Single player has no one to tell. Each send is
 * tried once, with no waiting, so closing the tab doesn't hang. pagehide also
 * fires when the page enters the back-forward cache; ending the game then is
 * deliberate, since a frozen page can't serve its players.
 */
export function Host_PageHide() {
  if (sv.active === true && svs.maxclients > 1) {
    host_shutdown_nowait = true;
    try {
      Host_ShutdownServer(false);
    } finally {
      host_shutdown_nowait = false;
    }
  }
}

// Host_WriteConfiguration
//
// Writes key bindings and archived cvars to localStorage
const CONFIG_STORAGE_KEY = "quake_config";

export function Host_WriteConfiguration() {
  if (host_state.host_initialized !== true) {
    return;
  }

  const config = Key_WriteBindings() + Cvar_WriteVariables();

  if (Storage_SetSetting(CONFIG_STORAGE_KEY, config) === false) {
    Con_Printf("Couldn't save config.\n");
  }
}

/** Cleanly shut down everything */
export function Host_Shutdown() {
  if (!host_state.host_initialized) {
    return;
  }

  Host_WriteConfiguration();

  host_state.host_initialized = false;

  // Shutdown subsystems in reverse order
  if (_clientHooks.shutdownClient !== null) {
    _clientHooks.shutdownClient();
  }
  NET_Shutdown();
  LOC_Shutdown(); // Ironwail host.c

  Con_Printf("Host_Shutdown complete\n");
}

INPUT_RegisterPort({ getHostFrametime: () => host_timing.host_frametime });
