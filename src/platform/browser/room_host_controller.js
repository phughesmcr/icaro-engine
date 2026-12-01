// Main-thread controller for the Dedicated Worker Quake room server
// (src/platform/browser/room_host_worker.js).
//
// Manages:
//   - Spawning and stopping the module Worker (with graceful fallback when
//     Worker/MessageChannel are unavailable).
//   - Creating the host tab's MessagePort pair (net_messageport.js) so the
//     host client connects to "worker:local" with normal prediction and lerp.
//   - Handing off incoming remote joiners' RTCDataChannel pairs to the Worker
//     via direct transfer when supported, or automatically falling back to a
//     MessagePort bridge on the main thread when a browser refuses transfer.

import { net_port } from "../net_framing.ts";
import {
  MP_BridgeDataChannelsToPort,
  MP_RTC_MAX_DATAGRAM,
  MP_SetHostPort,
} from "./net_messageport.js";
import { RTC_SetChannelHandoff } from "./net_webrtc.js";

const Con_Printf = (...args) => net_port.conPrintf(...args);
const Con_DPrintf = (...args) => net_port.conDPrintf(...args);

const WORKER_START_TIMEOUT_MS = 60000;
const WORKER_STOP_TIMEOUT_MS = 1000;

/** True when this environment can run a Dedicated Worker + MessageChannel. */
export function RoomHost_WorkerSupported() {
  return typeof globalThis.Worker === "function" &&
    typeof globalThis.MessageChannel === "function";
}

function _defaultCreateWorker() {
  return new Worker(
    new URL("./room_host_worker.js", import.meta.url),
    { type: "module" },
  );
}

function _defaultCreateChannel() {
  return new MessageChannel();
}

/**
 * Creates a controller managing one Dedicated Worker room host.
 * createWorker and createMessageChannel are injectable for unit tests.
 */
export function RoomHost_CreateController(options = {}) {
  const createWorker = options.createWorker ?? _defaultCreateWorker;
  const createMessageChannel = options.createMessageChannel ??
    _defaultCreateChannel;
  const startTimeoutMs = options.startTimeoutMs ?? WORKER_START_TIMEOUT_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? WORKER_STOP_TIMEOUT_MS;
  const bindRtcHandoff = options.bindRtcHandoff !== false;

  let worker = null;
  let active = false;
  let hostClientPort = null;
  let rtcTransferSupported = true;
  const relayBridges = new Map(); // peerId -> { close() }
  let status = {
    active: false,
    map: "",
    maxClients: 0,
    players: 0,
    tickMs: 50,
  };
  let readyResolve = null;
  let readyReject = null;
  let stopResolve = null;
  let onStoppedCb = options.onStopped ?? null;
  let onStatusCb = options.onStatus ?? null;

  function _clearRelays() {
    for (const bridge of relayBridges.values()) {
      try {
        bridge.close();
      } catch { /* ignore */ }
    }
    relayBridges.clear();
  }

  function _cleanup(reason = "stopped") {
    const wasActive = active;
    active = false;
    status = { ...status, active: false };
    if (bindRtcHandoff === true) {
      RTC_SetChannelHandoff(null);
    }
    _clearRelays();
    if (hostClientPort !== null) {
      try {
        hostClientPort.close();
      } catch { /* ignore */ }
      hostClientPort = null;
    }
    MP_SetHostPort(null);

    if (worker !== null) {
      const w = worker;
      worker = null;
      w.onmessage = null;
      w.onerror = null;
      try {
        w.terminate();
      } catch { /* ignore */ }
    }

    if (readyReject !== null) {
      const rej = readyReject;
      readyResolve = null;
      readyReject = null;
      rej(new Error(reason));
    }
    if (stopResolve !== null) {
      const res = stopResolve;
      stopResolve = null;
      res();
    }
    if (wasActive === true && typeof onStoppedCb === "function") {
      onStoppedCb(reason);
    }
  }

  function _handleWorkerMessage(event) {
    const msg = event?.data;
    if (msg === null || typeof msg !== "object") return;

    if (msg.type === "ready") {
      active = true;
      status = {
        active: true,
        map: typeof msg.map === "string" ? msg.map : "",
        maxClients: Number(msg.maxClients) || 0,
        players: Number(msg.players) || 0,
        tickMs: Number(msg.tickMs) || 50,
      };
      if (readyResolve !== null) {
        const res = readyResolve;
        readyResolve = null;
        readyReject = null;
        res({ ...status });
      }
      if (typeof onStatusCb === "function") onStatusCb({ ...status });
      return;
    }

    if (msg.type === "status") {
      status = {
        ...status,
        active: msg.active === true,
        map: typeof msg.map === "string" ? msg.map : status.map,
        players: Number(msg.players) || 0,
      };
      if (typeof onStatusCb === "function") onStatusCb({ ...status });
      return;
    }

    if (msg.type === "error") {
      const message = typeof msg.message === "string" ?
        msg.message :
        "Worker room error";
      Con_Printf("Room worker error: %s\n", message);
      if (readyReject !== null) {
        _cleanup(message);
      }
      return;
    }

    if (msg.type === "stopped") {
      _cleanup(typeof msg.reason === "string" ? msg.reason : "stopped");
    }
  }

  /**
   * Transfers a remote joiner's (reliable, unreliable) RTCDataChannel pair
   * into the Worker, automatically falling back to a MessagePort relay bridge
   * if the browser refuses RTCDataChannel transfer.
   */
  function attachPeerChannels({
    peerId,
    address,
    reliable,
    unreliable,
    closePeer = null,
  }) {
    if (worker === null || active !== true) {
      try {
        reliable?.close();
      } catch { /* ignore */ }
      try {
        unreliable?.close();
      } catch { /* ignore */ }
      return { mode: "closed", close() {} };
    }

    // Replace any stale relay for the same peerId
    const oldRelay = relayBridges.get(peerId);
    if (oldRelay !== undefined) {
      relayBridges.delete(peerId);
      oldRelay.close();
    }

    if (rtcTransferSupported === true) {
      try {
        worker.postMessage(
          { type: "add-rtc-peer", peerId, address, reliable, unreliable },
          [reliable, unreliable],
        );
        return {
          mode: "transfer",
          close() {
            if (typeof closePeer === "function") closePeer();
          },
        };
      } catch (error) {
        Con_DPrintf(
          "RTCDataChannel Worker transfer unavailable (%s), using MessagePort relay\n",
          error instanceof Error ? error.message : String(error),
        );
        rtcTransferSupported = false;
      }
    }

    // Fallback: bridge RTCDataChannels <-> MessagePort on main thread
    const mc = createMessageChannel();
    const bridge = MP_BridgeDataChannelsToPort(
      reliable,
      unreliable,
      mc.port1,
      () => {
        relayBridges.delete(peerId);
        if (typeof closePeer === "function") closePeer();
      },
    );
    relayBridges.set(peerId, bridge);
    try {
      worker.postMessage(
        {
          type: "add-port-peer",
          peerId,
          address,
          port: mc.port2,
          maxDatagram: MP_RTC_MAX_DATAGRAM,
        },
        [mc.port2],
      );
    } catch {
      worker.postMessage({
        type: "add-port-peer",
        peerId,
        address,
        port: mc.port2,
        maxDatagram: MP_RTC_MAX_DATAGRAM,
      });
    }
    return {
      mode: "relay",
      close: () => bridge.close(),
    };
  }

  async function start(config = {}) {
    if (worker !== null) {
      await stop();
    }

    let spawned;
    try {
      spawned = createWorker();
    } catch (error) {
      throw new Error(
        "Dedicated room Worker unavailable: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    worker = spawned;
    rtcTransferSupported = true;
    worker.onmessage = _handleWorkerMessage;
    worker.onerror = (event) => {
      const msg = event?.message ?? "Worker crashed";
      Con_Printf("Room worker error: %s\n", msg);
      _cleanup(msg);
    };

    const hostChannel = createMessageChannel();
    hostClientPort = hostChannel.port1;
    MP_SetHostPort(hostClientPort);

    if (bindRtcHandoff === true) {
      RTC_SetChannelHandoff((peer) => attachPeerChannels(peer));
    }

    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });

    const timeout = setTimeout(() => {
      if (readyReject !== null) {
        _cleanup("Worker room start timed out");
      }
    }, startTimeoutMs);

    try {
      const startMsg = {
        type: "start",
        config,
        hostPort: hostChannel.port2,
      };
      try {
        worker.postMessage(startMsg, [hostChannel.port2]);
      } catch {
        worker.postMessage(startMsg);
      }
      return await readyPromise;
    } finally {
      clearTimeout(timeout);
    }
  }

  function execCommand(text) {
    if (worker === null || active !== true) return false;
    worker.postMessage({ type: "cmd", text: String(text) });
    return true;
  }

  async function stop() {
    if (worker === null) {
      _cleanup("stopped");
      return;
    }

    const done = new Promise((resolve) => {
      stopResolve = resolve;
    });
    const timer = setTimeout(() => _cleanup("stop timeout"), stopTimeoutMs);
    try {
      worker.postMessage({ type: "stop" });
    } catch {
      _cleanup("stopped");
    }
    await done;
    clearTimeout(timer);
  }

  return {
    start,
    stop,
    execCommand,
    attachPeerChannels,
    isActive: () => active === true,
    getStatus: () => ({ ...status }),
    isRtcTransferSupported: () => rtcTransferSupported,
    getRelayCount: () => relayBridges.size,
    setCallbacks({ onStatus, onStopped } = {}) {
      if (onStatus !== undefined) onStatusCb = onStatus;
      if (onStopped !== undefined) onStoppedCb = onStopped;
    },
  };
}

// Default module-level controller used by net_rtclobby.js / net_browser.js
let activeController = null;

export function RoomHost_GetActiveController() {
  return activeController;
}

export function RoomHost_IsActive() {
  return activeController !== null && activeController.isActive();
}

export function RoomHost_GetStatus() {
  return activeController !== null ?
    activeController.getStatus() :
    { active: false, map: "", maxClients: 0, players: 0, tickMs: 50 };
}

export async function RoomHost_Start(config, options = {}) {
  if (activeController !== null) {
    await activeController.stop();
  }
  const controller = RoomHost_CreateController(options);
  activeController = controller;
  try {
    return await controller.start(config);
  } catch (error) {
    if (activeController === controller) activeController = null;
    throw error;
  }
}

export async function RoomHost_Stop() {
  const controller = activeController;
  activeController = null;
  if (controller !== null) {
    await controller.stop();
  }
}

export function RoomHost_ExecCommand(text) {
  return activeController !== null ? activeController.execCommand(text) : false;
}
