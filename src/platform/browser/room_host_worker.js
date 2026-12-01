// Dedicated Web Worker Quake room server (docs/browser-hosted-rooms.md, Option B).
// Runs the Quake dedicated server loop off the main thread at sys_ticrate
// (20 Hz default) with ZERO `three` and ZERO `gl_*` imports.
//
// Accepts:
//   1. The host tab's MessagePort (via net_messageport.js) as a local client
//      slot, giving the host tab identical prediction, lerp, and decoupled FPS.
//   2. Remote joiners' RTCDataChannel pairs (transferred directly to the Worker
//      when supported, or bridged over a MessagePort fallback).
//   3. Map/pak mount descriptors (same base/game/OPFS user paks or URLs).

import { Sys_FloatTime, Sys_Printf } from "../sys.ts";
import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_AddVirtualFile,
  COM_EnsureFile,
  COM_SetLooseFileBasePaths,
  COM_SetUserFiles,
  COM_SetUserPaks,
} from "../../core/pak.js";
import {
  com_argv,
  COM_GameDirArgs,
  COM_InitArgv,
  LOC_Init,
} from "../../core/common.js";
import {
  Cbuf_AddText,
  Cbuf_Execute,
  Cbuf_Init,
  Cmd_Init,
} from "../../core/cmd.js";
import { Cvar_RegisterVariable } from "../../core/cvar.js";
import { Memory_Init } from "../../core/zone.ts";
import { PR_Init } from "../../core/pr_edict.js";
import { Mod_Init, R_InitTextures } from "../../core/model.js";
import {
  net_drivers,
  set_net_driverlevel,
  set_net_numdrivers,
} from "../../core/net.js";
import {
  NET_FreeQSocket,
  NET_Init,
  NET_NewQSocket,
  NET_Shutdown,
  set_listening,
} from "../../core/net_main.js";
import {
  campaign,
  deathmatch,
  horde,
  Host_ShutdownServer,
  sv_cheats,
  sys_ticrate,
} from "../../games/quake/host.js";
import { Host_InitCommands } from "../../games/quake/host_cmd.js";
import {
  Room_ApplyExitRules,
  Room_ApplyGameOptions,
} from "../../games/quake/room_rules.js";
import { ca_dedicated, cls } from "../../games/quake/client.js";
import { client_t, sv, svs } from "../../games/quake/server.js";
import {
  SV_CheckForNewClients,
  SV_ClearDatagram,
  SV_Init,
  SV_SendClientMessages,
  SV_SpawnServer,
} from "../../games/quake/sv_main.js";
import { SV_Physics, SV_SetFrametime } from "../../games/quake/sv_phys.js";
import { SV_RunClients } from "../../games/quake/sv_user.js";
import {
  MP_AcceptChannel,
  MP_AcceptPort,
  MP_CanSendMessage,
  MP_CanSendUnreliableMessage,
  MP_CheckNewConnections,
  MP_Close,
  MP_CreateDataChannelPair,
  MP_Init,
  MP_Listen,
  MP_QGetMessage,
  MP_QSendMessage,
  MP_RTC_MAX_DATAGRAM,
  MP_SearchForHosts,
  MP_SendUnreliableMessage,
  MP_SetDriverLevel,
  MP_SetSocketAllocator,
  MP_SetSocketFreer,
  MP_Shutdown,
} from "./net_messageport.js";

/** Resolves a relative asset/pak path against the host page's baseUrl. */
export function RoomWorker_ResolveMountUrl(path, baseUrl) {
  if (typeof path !== "string" || path.length === 0) return path;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) {
    return path;
  }
  if (typeof baseUrl === "string" && baseUrl.length > 0) {
    try {
      return new URL(path, baseUrl).href;
    } catch {
      return path;
    }
  }
  return path;
}

function _countActivePlayers() {
  if (svs.clients == null) return 0;
  let count = 0;
  for (let i = 0; i < svs.maxclients; i++) {
    if (svs.clients[i] != null && svs.clients[i].active === true) {
      count++;
    }
  }
  return count;
}

/**
 * Creates a Worker room server runtime bound to a postMessage callback.
 * Exported so unit tests can drive lifecycle, ticks, and peer handoff directly
 * without spawning an OS Worker process.
 */
export function RoomWorker_CreateRuntime(postMessage, options = {}) {
  const startInterval = options.setInterval ?? globalThis.setInterval;
  const stopInterval = options.clearInterval ?? globalThis.clearInterval;

  let initialized = false;
  let running = false;
  let tickTimer = null;
  let oldrealtime = 0;
  let lastReportedPlayers = -1;
  let lastReportedMap = "";
  let tickCount = 0;

  function reportStatus(force = false) {
    const players = _countActivePlayers();
    const map = sv.name ?? "";
    const active = sv.active === true;
    if (
      force === false && players === lastReportedPlayers &&
      map === lastReportedMap
    ) {
      return;
    }
    lastReportedPlayers = players;
    lastReportedMap = map;
    postMessage({ type: "status", map, players, active });
  }

  function runOneTick() {
    if (running !== true) return false;

    const newtime = Sys_FloatTime();
    let frametime = newtime - oldrealtime;
    oldrealtime = newtime;

    if (frametime > 0.1) frametime = 0.1;
    if (frametime < 0.001) frametime = 0.001;

    SV_SetFrametime(frametime);
    tickCount++;

    if (sv.active !== true) {
      stop("server inactive");
      return false;
    }

    try {
      SV_ClearDatagram();
      Cbuf_Execute();
      SV_CheckForNewClients();
      SV_RunClients();
      SV_Physics();
      SV_SendClientMessages();
    } catch (error) {
      Sys_Printf("RoomWorker tick error: %s\n", String(error));
      if (sv.active === true) {
        try {
          Host_ShutdownServer(true);
        } catch {
          sv.active = false;
        }
      }
      postMessage({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      stop("tick error");
      return false;
    }

    if (sv.active !== true) {
      stop("server stopped");
      return false;
    }

    reportStatus(false);
    return true;
  }

  async function mountGameData(mount) {
    if (mount === null || mount === undefined) return;
    const baseUrl = typeof mount.baseUrl === "string" ? mount.baseUrl : "";

    if (Array.isArray(mount.userPaks)) {
      const paks = new Map();
      for (const [key, blob] of mount.userPaks) {
        paks.set(key, blob);
        const resolved = RoomWorker_ResolveMountUrl(key, baseUrl);
        if (resolved !== key) paks.set(resolved, blob);
      }
      COM_SetUserPaks(paks);
    }

    if (Array.isArray(mount.userFiles)) {
      const files = new Map();
      for (const [key, blob] of mount.userFiles) {
        files.set(key, blob);
        const resolved = RoomWorker_ResolveMountUrl(key, baseUrl);
        if (resolved !== key) files.set(resolved, blob);
      }
      COM_SetUserFiles(files);
    }

    if (Array.isArray(mount.virtualFiles)) {
      for (const [name, data] of mount.virtualFiles) {
        COM_AddVirtualFile(name, data);
      }
    }

    if (typeof mount.pakPath === "string" && mount.pakPath.length > 0) {
      const pakUrl = RoomWorker_ResolveMountUrl(mount.pakPath, baseUrl);
      await COM_AddPakSequence(pakUrl);
    } else if (typeof mount.id1dir === "string" && mount.id1dir.length > 0) {
      const pakUrl = RoomWorker_ResolveMountUrl(
        mount.id1dir + "/pak0.pak",
        baseUrl,
      );
      await COM_AddPakSequence(pakUrl);
    }

    const basedir = typeof mount.basedir === "string" ? mount.basedir : "";
    const gameDirs = Array.isArray(mount.gameDirs) ?
      mount.gameDirs :
      COM_GameDirArgs(com_argv).map((dir) =>
        basedir.length > 0 ? basedir + "/" + dir : dir
      );

    for (const dir of gameDirs) {
      await COM_AddGameDirectory(RoomWorker_ResolveMountUrl(dir, baseUrl));
    }

    if (Array.isArray(mount.looseFileBasePaths)) {
      COM_SetLooseFileBasePaths(
        mount.looseFileBasePaths.map((p) => {
          const resolved = RoomWorker_ResolveMountUrl(p, baseUrl);
          return resolved.endsWith("/") ? resolved : resolved + "/";
        }),
      );
    }
  }

  function registerMessagePortDriver() {
    set_net_numdrivers(2);
    net_drivers[1] = {
      name: "MessagePort Server",
      initialized: false,
      controlSock: null,
      Init: MP_Init,
      Listen: MP_Listen,
      SearchForHosts: MP_SearchForHosts,
      Connect: () => null,
      CheckNewConnections: MP_CheckNewConnections,
      QGetMessage: MP_QGetMessage,
      QSendMessage: MP_QSendMessage,
      SendUnreliableMessage: MP_SendUnreliableMessage,
      CanSendMessage: MP_CanSendMessage,
      CanSendUnreliableMessage: MP_CanSendUnreliableMessage,
      Close: MP_Close,
      Shutdown: MP_Shutdown,
    };
    const control = net_drivers[1].Init();
    if (control !== -1) {
      net_drivers[1].initialized = true;
      net_drivers[1].controlSock = control;
    }
    set_net_driverlevel(1);
    MP_SetDriverLevel(1);
    MP_SetSocketAllocator((pending = 0) => NET_NewQSocket(pending));
    MP_SetSocketFreer(NET_FreeQSocket);
    net_drivers[1].Listen(true);
  }

  async function start(config, hostPort = null) {
    if (running === true) {
      stop("restarting");
    }

    const maxClients = Math.max(
      2,
      Math.min(16, Number(config?.maxClients) || 4),
    );
    const mapName = typeof config?.map === "string" && config.map.length > 0 ?
      config.map :
      "start";
    const gameOptions = config?.gameOptions ?? {};
    const argv = Array.isArray(config?.argv) ?
      config.argv :
      ["room_host_worker"];

    COM_InitArgv(argv);

    if (initialized === false) {
      Memory_Init();
      Cbuf_Init();
      Cmd_Init();
      Host_InitCommands();
    }

    cls.state = ca_dedicated;
    svs.maxclients = maxClients;
    svs.maxclientslimit = maxClients;
    svs.clients = [];
    for (let i = 0; i < svs.maxclientslimit; i++) {
      svs.clients[i] = new client_t();
    }

    NET_Init();
    set_listening(true);
    registerMessagePortDriver();

    if (initialized === false) {
      PR_Init();
      Mod_Init();
      R_InitTextures();
      SV_Init();
      Cvar_RegisterVariable(campaign);
      Cvar_RegisterVariable(horde);
      Cvar_RegisterVariable(sv_cheats);
      initialized = true;
    }

    deathmatch.value = 1;
    deathmatch.string = "1";

    await mountGameData(config?.mount ?? null);
    LOC_Init();

    if (config?.skipSpawn !== true) {
      const ok = await COM_EnsureFile("maps/" + mapName + ".bsp");
      if (ok !== true) {
        throw new Error("Map not found: maps/" + mapName + ".bsp");
      }
      Room_ApplyGameOptions(gameOptions);
      Room_ApplyExitRules(gameOptions);
      SV_SpawnServer(mapName);
      if (sv.active !== true) {
        throw new Error("Could not spawn map " + mapName);
      }
    }

    if (hostPort !== null && hostPort !== undefined) {
      MP_AcceptPort(hostPort, "mp:host", { privileged: true });
    }

    const ticrate = typeof config?.ticrate === "number" && config.ticrate > 0 ?
      config.ticrate :
      sys_ticrate.value > 0 ?
      sys_ticrate.value :
      0.05;
    const intervalMs = Math.max(5, Math.round(ticrate * 1000));

    running = true;
    tickCount = 0;
    oldrealtime = Sys_FloatTime();
    if (config?.manualTick !== true) {
      tickTimer = startInterval(runOneTick, intervalMs);
    }

    const ready = {
      type: "ready",
      map: sv.name || mapName,
      maxClients: svs.maxclients,
      players: _countActivePlayers(),
      tickMs: intervalMs,
    };
    postMessage(ready);
    reportStatus(true);
    return ready;
  }

  function stop(reason = "stopped") {
    if (tickTimer !== null) {
      stopInterval(tickTimer);
      tickTimer = null;
    }
    const wasRunning = running;
    running = false;
    if (sv.active === true) {
      try {
        Host_ShutdownServer(false);
      } catch {
        sv.active = false;
      }
    }
    try {
      NET_Shutdown();
    } catch { /* ignore */ }
    if (wasRunning === true) {
      postMessage({ type: "stopped", reason });
    }
  }

  async function handleMessage(msg) {
    if (msg === null || typeof msg !== "object") return;
    switch (msg.type) {
      case "start":
        try {
          await start(msg.config ?? {}, msg.hostPort ?? null);
        } catch (error) {
          postMessage({
            type: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
        break;
      case "attach-host":
        if (msg.port != null) {
          MP_AcceptPort(msg.port, "mp:host", { privileged: true });
        }
        break;
      case "add-rtc-peer":
        if (msg.reliable != null && msg.unreliable != null) {
          const channel = MP_CreateDataChannelPair(
            msg.reliable,
            msg.unreliable,
            { maxDatagram: MP_RTC_MAX_DATAGRAM },
          );
          MP_AcceptChannel(
            channel,
            typeof msg.address === "string" ? msg.address : "rtc:peer",
          );
        }
        break;
      case "add-port-peer":
        if (msg.port != null) {
          MP_AcceptPort(
            msg.port,
            typeof msg.address === "string" ? msg.address : "rtc:peer",
            { maxDatagram: msg.maxDatagram ?? MP_RTC_MAX_DATAGRAM },
          );
        }
        break;
      case "cmd":
        if (typeof msg.text === "string" && msg.text.length > 0) {
          Cbuf_AddText(msg.text.endsWith("\n") ? msg.text : msg.text + "\n");
        }
        break;
      case "stop":
        stop("requested");
        break;
    }
  }

  return {
    start,
    stop,
    runOneTick,
    handleMessage,
    isRunning: () => running,
    getTickCount: () => tickCount,
  };
}

// Auto-bootstrap only when executing inside a Dedicated Worker global scope.
if (
  typeof globalThis !== "undefined" &&
  typeof globalThis.document === "undefined" &&
  typeof globalThis.postMessage === "function" &&
  typeof globalThis.addEventListener === "function"
) {
  const scope = globalThis;
  const runtime = RoomWorker_CreateRuntime((msg) => scope.postMessage(msg));
  scope.addEventListener("message", (event) => {
    runtime.handleMessage(event.data);
  });
}
