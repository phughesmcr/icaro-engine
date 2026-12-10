// Origin: Icaro
/**
 * The page's side of a server in a Worker (docs/design/server-worker.md):
 * starts server_worker.ts over the page's mounts and, once it is ready,
 * puts a MessagePort driver in loopback's place, installs the localServer()
 * view and link the client and the host commands use, ticks the Worker's
 * clock from Host_Frame, mirrors cvars both ways, prints the Worker's
 * console text and keeps the save slots it writes. A Worker that doesn't
 * start leaves the page to run the server itself.
 *
 * Touches no DOM, so the headless host (headless_host.ts) and its tests run
 * it too.
 *
 * @module
 */

import { conPrintf } from "../core/common/con_print.ts";
import { cbufAddText } from "../core/console/cmd.ts";
import {
  cvarFindVar,
  cvarSet,
  cvarSetChangeListener,
  cvarSortedList,
} from "../core/console/cvar.ts";
import { Cvar } from "../core/console/cvar_registry.ts";
import { Host_SetWorkerTicker } from "../core/host/host.ts";
import { localClient } from "../core/host/local_client.ts";
import {
  type LocalServer,
  type LocalServerLink,
  setLocalServerLink,
} from "../core/host/local_server.ts";
import { NET_SetLocalDriver } from "../core/net/net_main.ts";
import { COM_EnsureFile } from "../core/pak/pak.ts";
import { URLCfg_MapPathIsSafe } from "../platform/sys.ts";
import {
  createMsgPortDriver,
  type MsgPortDriver,
} from "../platform/net/net_msgport.ts";
import { client_host_state } from "../core/host/client_host.ts";
import { RTC_SetHostRelay } from "../platform/browser/net/net_webrtc.ts";
import { RTCRelay_Page } from "../platform/browser/net/net_rtcrelay.ts";
import { host_hidden_port } from "../platform/ports/host_hidden_port.ts";
import {
  Storage_GetSetting,
  Storage_ListSettingKeys,
  Storage_RemoveSetting,
  Storage_SetSetting,
} from "../platform/ports/storage_port.ts";
import {
  type SW_Init,
  SW_IsServerKey,
  type SW_Mount,
  type SW_PageMessage,
  SW_READY_TIMEOUT_MS,
  type SW_WorkerMessage,
} from "./server_worker_protocol.ts";

/**
 * host_serverworker 1, the default, runs the local server (single player and
 * rooms) in a Worker from the next page load; 0 keeps it on the page.
 */
export const host_serverworker = new Cvar("host_serverworker", "1", true);

/** What else decides whether a page load runs the server in a Worker. */
export interface ServerWorkerChoice {
  /** ?serverworker=, which overrides host_serverworker for the load */
  readonly url: boolean | null;
  /** ?agent=: the agent API steps the server on the page */
  readonly agent: boolean;
}

/**
 * Whether this load runs the server in a Worker and, when it was asked for
 * but the agent rules it out, why (for the console).
 */
export function ServerWorker_Wanted(
  choice: ServerWorkerChoice,
): { readonly use: boolean; readonly why: string | null } {
  const asked = choice.url !== null ?
    choice.url :
    host_serverworker.value !== 0;
  if (asked === false) return { use: false, why: null };
  if (choice.agent === true) {
    return { use: false, why: "the agent API runs the server on the page" };
  }
  return { use: true, why: null };
}

/** What the page mounted, for the Worker to mount the same. */
export interface ServerWorkerMounts {
  /** The page's URL, which relative pak URLs resolve against ("" in Deno) */
  readonly baseURL: string;
  /** com_argv */
  readonly argv: readonly string[];
  /**
   * The game module the page chose, by its name (GameModule.name, its key
   * in games.ts); the Worker chooses as the page does for one it lacks
   */
  readonly game: string;
  readonly mounts: readonly SW_Mount[];
  readonly userPaks: ReadonlyMap<string, Blob>;
  readonly userFiles: ReadonlyMap<string, Blob>;
  readonly looseDirs: readonly string[];
}

/**
 * How long a tick may go unanswered, in seconds of page frames, before the
 * Worker counts as hung; and while it loads a map, as long as gl_screen.c
 * SCR_UpdateScreen keeps a loading plaque up.
 */
const SW_HUNG_S = 5;
const SW_LOADING_HUNG_S = 60;

/** A started Worker, ready for the page's Host_Init. */
export interface ServerWorker {
  /** Before Host_Init: the driver, the view and link, the ticker. */
  install(): void;
  /** After Host_Init: sends every cvar, and each change from then on. */
  afterHostInit(): void;
  /** Ends the Worker and puts the server in this thread back (tests). */
  stop(): void;
}

/** The server in the Worker, as its `status` messages say. */
const workerServer: { -readonly [K in keyof LocalServer]: LocalServer[K] } = {
  active: false,
  name: "",
  maxClients: 1,
  maxClientsLimit: 4,
  spawnCount: 0,
  activeClients: 0,
};

/**
 * Starts the server Worker and resolves once it is ready, or with why it
 * can't start (no Worker, a CSP refusal, an error or no answer within
 * SW_READY_TIMEOUT_MS). Runs before Host_Init, whose console would drop a
 * print, so the caller says why once it can.
 */
export async function ServerWorker_Start(
  mounted: ServerWorkerMounts,
): Promise<ServerWorker | string> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./server_worker.ts", import.meta.url), {
      type: "module",
    });
  } catch (e) {
    return errorText(e);
  }

  const channel = new MessageChannel();
  let onWorkerMessage: (message: SW_WorkerMessage) => void = () => {};
  const driver = createMsgPortDriver({
    side: "client",
    port: channel.port1,
    onControl: (data) => onWorkerMessage(data as SW_WorkerMessage),
  });

  const saves: [string, string][] = [];
  for (const key of Storage_ListSettingKeys()) {
    if (SW_IsServerKey(key) === false) continue;
    const value = Storage_GetSetting(key);
    if (value !== null) saves.push([key, value]);
  }

  const init: SW_Init = {
    t: "init",
    port: channel.port2,
    baseURL: mounted.baseURL,
    argv: mounted.argv,
    game: mounted.game,
    mounts: mounted.mounts,
    userPaks: mounted.userPaks,
    userFiles: mounted.userFiles,
    looseDirs: mounted.looseDirs,
    saves,
  };

  const failure = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(
      () => resolve("no answer in " + SW_READY_TIMEOUT_MS / 1000 + " s"),
      SW_READY_TIMEOUT_MS,
    );
    const settle = (why: string | null) => {
      clearTimeout(timer);
      worker.onerror = null;
      resolve(why);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      settle(event.message !== "" ? event.message : "it failed to load");
    };
    // The driver listens from the page's NET_Init, which replaces this
    channel.port1.onmessage = (event: MessageEvent) => {
      const message = event.data as SW_WorkerMessage;
      if (message.t === "ready") settle(null);
      else if (message.t === "failed") settle(message.message);
    };
    try {
      worker.postMessage(init, [channel.port2]);
    } catch (e) {
      settle(errorText(e));
    }
  });

  if (failure !== null) {
    worker.terminate();
    channel.port1.close();
    return failure;
  }

  return createServerWorker(worker, driver, channel.port1, (handler) => {
    onWorkerMessage = handler;
  });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function createServerWorker(
  worker: Worker,
  driver: MsgPortDriver,
  port: MessagePort,
  listen: (handler: (message: SW_WorkerMessage) => void) => void,
): ServerWorker {
  // spawn and shutdown requests, counted: a status follows one of them
  let requestId = 0;
  let spawnDone: { id: number; done: (spawned: boolean) => void } | null = null;
  let autosaveId = 0;
  const autosaveDone = new Map<number, (map: string | null) => void>();
  // the Worker stopped after it started: nothing more runs there
  let stopped = false;
  // while a change from the Worker is applied: not sent back
  let mirroring = false;

  // Ticks wait for the Worker's tock, adding up the time meanwhile (a map
  // loading there holds them back), so a slow frame there isn't followed by
  // a burst of them; at most _Host_FilterTime's 0.1 s at once
  let tickTime = 0;
  let tickAwaited = false;
  // seconds of page frames the awaited tock is late by
  let silent = 0;
  // a map loads there: its answer takes longer
  let loading = false;
  const tickClient = {
    inGame: false,
    signedOn: false,
    intermission: 0,
    levelName: "",
    killedMonsters: 0,
    totalMonsters: 0,
  };
  // one object, posted (copied) each tick
  const tickMessage = { t: "tick" as const, frametime: 0, client: tickClient };

  const post = (message: SW_PageMessage): void => {
    driver.postControl(message);
  };

  // A room's joiners: their peer connections are here, the server there
  const relay = RTCRelay_Page((message, transfer) =>
    driver.postControl(message, transfer)
  );
  const tellJoiners = (text: string): void => {
    if (stopped === false) post({ t: "tell", text });
  };

  /**
   * The room hosted here, if any, ends with the server: Host_ShutdownServer
   * runs in the Worker, so the page's own (host.ts) doesn't get to
   * onServerShutdown (net_rtclobby.ts RTCLobby_ServerShutdown). Before the
   * room's map is up, as for the menu's "disconnect" ahead of it, that does
   * nothing.
   */
  const roomEnded = (): void => {
    const clhost = client_host_state.host;
    if (clhost !== null) clhost.onServerShutdown();
  };

  const sendTick = (): void => {
    const client = localClient();
    tickClient.inGame = client.inGame;
    tickClient.signedOn = client.signedOn;
    tickClient.intermission = client.intermission;
    tickClient.levelName = client.levelName;
    tickClient.killedMonsters = client.killedMonsters;
    tickClient.totalMonsters = client.totalMonsters;
    tickMessage.frametime = tickTime > 0.1 ? 0.1 : tickTime;
    tickTime = 0;
    tickAwaited = true;
    post(tickMessage);
  };

  const ticker = (frametime: number): void => {
    if (stopped === true) return;
    tickTime += frametime;
    if (tickAwaited === false) {
      silent = 0;
      sendTick();
      return;
    }
    // Frames of this page, not clock time: after the page itself stalls or
    // sleeps, the tock is read before this adds up
    silent += frametime > 0.1 ? 0.1 : frametime;
    const limit = loading === true ? SW_LOADING_HUNG_S : SW_HUNG_S;
    if (silent >= limit) {
      // one that woke later mustn't write saves or bring the server back
      worker.terminate();
      serverStopped("no answer for " + limit + " s");
    }
  };

  const serverStopped = (why: string): void => {
    if (stopped === true) return;
    stopped = true;
    conPrintf("The server Worker stopped (%s); reload to play\n", why);
    const wasActive = workerServer.active;
    workerServer.active = false;
    workerServer.name = "";
    workerServer.activeClients = 0;
    // no one there will close the joiners' connections now
    relay.closeAll();
    roomEnded();
    if (wasActive === true) cbufAddText("disconnect\n");
    const pending = spawnDone;
    spawnDone = null;
    if (pending !== null) pending.done(false);
  };

  const link: LocalServerLink = {
    command(text) {
      if (stopped === true) {
        conPrintf("The server Worker stopped; reload to play\n");
        return;
      }
      post({ t: "cmd", text });
    },
    spawn(text, mapfile, save, done) {
      if (stopped === true) {
        conPrintf("The server Worker stopped; reload to play\n");
        done(false);
        return;
      }
      const id = ++requestId;
      spawnDone = { id, done };
      post({ t: "spawn", id, text, mapfile, save });
    },
    shutdown(crash) {
      if (stopped === true) return;
      const id = ++requestId;
      spawnDone = null;
      // at once: the client reads this before the Worker answers
      workerServer.active = false;
      workerServer.name = "";
      workerServer.activeClients = 0;
      post({ t: "shutdown", id, crash });
      roomEnded();
    },
    autosave(done) {
      if (stopped === true) {
        done(null);
        return;
      }
      const id = ++autosaveId;
      autosaveDone.set(id, done);
      post({ t: "autosave", id });
    },
  };

  const setCvar = (name: string, value: string): void => {
    const variable = cvarFindVar(name);
    if (variable === null || variable.string === value) return;
    mirroring = true;
    try {
      cvarSet(name, value);
    } finally {
      mirroring = false;
    }
  };

  const onMessage = (message: SW_WorkerMessage): void => {
    switch (message.t) {
      case "tock":
        tickAwaited = false;
        loading = false;
        return;
      case "loading":
        loading = true;
        return;
      case "print":
        conPrintf("%s", message.text);
        return;
      case "cvar":
        setCvar(message.name, message.value);
        return;
      case "status": {
        // one sent before the page's latest request is out of date
        if (message.id !== requestId) return;
        const status = message.status;
        // the server stopped by itself (a Host_Error, a QuakeC quit)
        const ended = workerServer.active === true && status.active === false;
        workerServer.active = status.active;
        workerServer.name = status.name;
        workerServer.maxClients = status.maxClients;
        workerServer.maxClientsLimit = status.maxClientsLimit;
        workerServer.spawnCount = status.spawnCount;
        workerServer.activeClients = status.activeClients;
        if (ended === true) roomEnded();
        return;
      }
      case "rtc":
        relay.handle(message);
        return;
      case "spawned": {
        const pending = spawnDone;
        if (pending === null || pending.id !== message.id) return;
        spawnDone = null;
        pending.done(message.ok);
        return;
      }
      case "storage":
        if (message.value === null) {
          Storage_RemoveSetting(message.key);
        } else if (Storage_SetSetting(message.key, message.value) === false) {
          conPrintf("ERROR: couldn't save (localStorage full?).\n");
        }
        return;
      case "fetch": {
        // The Worker's changelevel: only a map path, as cl_parse.ts takes
        const id = message.id;
        const ok = URLCfg_MapPathIsSafe(message.file) ?
          COM_EnsureFile(message.file) :
          Promise.resolve(false);
        ok.then(
          (found) => post({ t: "fetched", id, ok: found === true }),
          () => post({ t: "fetched", id, ok: false }),
        );
        return;
      }
      case "autosaved": {
        const done = autosaveDone.get(message.id);
        if (done === undefined) return;
        autosaveDone.delete(message.id);
        done(message.map);
        return;
      }
      case "failed":
        serverStopped(message.message);
        return;
      case "ready":
        return;
    }
  };

  const cvarChanged = (variable: Cvar): void => {
    if (mirroring === false && stopped === false) {
      post({ t: "cvar", name: variable.name, value: variable.string });
    }
  };

  return {
    install() {
      NET_SetLocalDriver(driver);
      setLocalServerLink(workerServer, link);
      Host_SetWorkerTicker(ticker);
      RTC_SetHostRelay(relay.relay);
      host_hidden_port.tellJoiners = tellJoiners;
      worker.onerror = (event) => {
        event.preventDefault();
        serverStopped(event.message !== "" ? event.message : "an error");
      };
      listen(onMessage);
    },
    afterHostInit() {
      const list: [string, string][] = [];
      for (const variable of cvarSortedList()) {
        list.push([variable.name, variable.string]);
      }
      post({ t: "cvars", list });
      cvarSetChangeListener(cvarChanged);
    },
    stop() {
      stopped = true;
      cvarSetChangeListener(null);
      Host_SetWorkerTicker(null);
      setLocalServerLink(null, null);
      NET_SetLocalDriver(null);
      RTC_SetHostRelay(null);
      host_hidden_port.tellJoiners = null;
      relay.closeAll();
      roomEnded();
      worker.terminate();
      port.close();
      workerServer.active = false;
      workerServer.name = "";
      workerServer.spawnCount = 0;
      workerServer.activeClients = 0;
    },
  };
}
