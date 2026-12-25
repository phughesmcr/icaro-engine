// Origin: Icaro
/**
 * The page's side of a server in a Worker:
 * starts server_worker.ts over the page's mounts,
 * puts a MessagePort driver in loopback's place, installs the localServer()
 * view and link the client and the host commands use, ticks the Worker's
 * clock from hostFrame, mirrors cvars both ways, prints the Worker's
 * console text and keeps the save slots it writes.
 *
 * Touches no DOM, so the headless host (host.ts) and its tests run
 * it too.
 *
 * @module
 */

import { hostAskLoadLastSave } from "./ask_load.ts";
import { conPrintf } from "../console/print.ts";
import {
  cbufAddServerText,
  cbufAddText,
  cbufDropLocalcmd,
} from "../console/cmd.ts";
import { LOCALCMD_SOURCE } from "../console/cmd_state.ts";
import {
  cvarCreate,
  cvarFindVar,
  cvarSet,
  cvarSetChangeListener,
  cvarSortedList,
} from "../console/cvar.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import { hostSetWorkerTicker } from "./frame.ts";
import { localClient } from "./local_player.ts";
import {
  type LocalServer,
  type LocalServerLink,
  setLocalServerLink,
} from "./local_server.ts";
import { PendingCalls } from "./pending_calls.ts";
import { hostState } from "./host_state.ts";
import { DebugBoxes } from "./debug_boxes.ts";
import type { DebugServerView } from "../platform/ports/view_port.ts";
import { netSetLocalDriver } from "../net/transports.ts";
import { comEnsureFile } from "../fs/game_files.ts";
import { assertNever } from "../platform/assert_never.ts";
import { urlCfgMapPathIsSafe } from "../platform/sys.ts";
import { createMsgPortDriver } from "../net/message_port.ts";
import { clientHostState } from "./client_port.ts";
import { rtcSetHostRelay } from "../platform/browser/net/webrtc.ts";
import { rtcRelayPage } from "../platform/browser/net/rtc_relay.ts";
import { hostHiddenPort } from "../platform/ports/host_hidden_port.ts";
import {
  storageGetSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageSetSetting,
} from "../platform/ports/storage_port.ts";
import {
  AUTOSAVE_SLOT,
  saveKey,
  saveKeyParts,
} from "../platform/save_names.ts";
import { saveStore } from "../platform/save_store.ts";
import {
  type SWInit,
  swIsServerKey,
  type SWMount,
  type SWPageMessage,
  type SWWorkerMessage,
} from "./server_worker_protocol.ts";

/** What the page mounted, for the Worker to mount the same. */
interface ServerWorkerMounts {
  /** The page's URL, which relative pak URLs resolve against ("" in Deno) */
  readonly baseURL: string;
  /** saveSetContent's base directory (the Worker names saves as the page does) */
  readonly basedir: string;
  /** comArgv */
  readonly argv: readonly string[];
  /**
   * The game module the page chose, by its name (GameModule.name, its key
   * in registry.ts); the Worker chooses as the page does for one it lacks
   */
  readonly game: string;
  readonly mounts: readonly SWMount[];
  readonly paks: ReadonlyMap<string, ArrayBuffer>;
  readonly userPaks: ReadonlyMap<string, Blob>;
  readonly userFiles: ReadonlyMap<string, Blob>;
  readonly looseDirs: readonly string[];
}

/**
 * How long a tick may go unanswered, in seconds of page frames, before the
 * Worker counts as hung; and while it starts or loads a map, as long as
 * gl_screen.c SCR_UpdateScreen keeps a loading plaque up.
 */
const SW_HUNG_S = 5;
const SW_LOADING_HUNG_S = 60;

/** The page's side of its server Worker. */
export interface ServerWorker {
  /** What the renderer draws r_showbboxes from. */
  readonly debugView: DebugServerView;
  /**
   * For a harness, which unlike the page waits for it: resolves with null once
   * it is ready, or with why it didn't start.
   */
  started(): Promise<string | null>;
  /** Before hostInit: the mounts, the driver, the view and link, the ticker. */
  install(mounted: ServerWorkerMounts): void;
  /** After hostInit: sends every cvar, and each change from then on. */
  afterHostInit(): void;
  /**
   * Lockstep: posts one tick of `frametime` seconds and resolves once the
   * Worker has run it, after every message the tick sent
   * (host/frame.ts hostFrameStep). A room's clock is its own, so there the
   * tick runs nothing.
   */
  step(frametime: number): Promise<void>;
  /** Runs a server probe (server_probes.ts) and resolves with its result */
  probe(name: string, args?: unknown): Promise<unknown>;
  /** Ends the Worker and puts the server in this thread back (tests). */
  stop(): void;
}

/** The server in the Worker, as its `status` messages say. */
const workerServer: { -readonly [K in keyof LocalServer]: LocalServer[K] } = {
  active: false,
  name: "",
  maxClients: 1,
  spawnCount: 0,
  activeClients: 0,
};

/**
 * Starts the server Worker, which loads its code while the page fetches its
 * paks, or returns why it can't (no Worker, a CSP refusal). The page doesn't
 * wait for it: what install and the game send is kept there until it is ready.
 * One that fails to start leaves the page with no local server.
 */
export function serverWorkerStart(
  create?: () => Worker,
): ServerWorker | string {
  try {
    // The literal URL is what the builds find; `create` is a harness's own,
    // whose entry imports server_worker.ts and adds its probes
    return createServerWorker(
      create !== undefined ? create() : new Worker(
        new URL("../../apps/web/src/server_worker.ts", import.meta.url),
        { type: "module" },
      ),
    );
  } catch (e) {
    return errorText(e);
  }
}

/** Says why there is no local server; the console prints only from hostInit on. */
export function serverWorkerPrintNotStarted(why: string): void {
  conPrintf(
    "Single player and hosting are unavailable: the server's Worker didn't start (%s)\n",
    why,
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function createServerWorker(worker: Worker): ServerWorker {
  const { port1: port, port2: workerPort } = new MessageChannel();
  // listens from the page's netInit
  const driver = createMsgPortDriver({
    side: "client",
    port,
    onControl: (data) => onMessage(data as SWWorkerMessage),
  });
  // spawn and shutdown requests, counted: a status follows one of them
  let requestId = 0;
  let spawnDone: { id: number; done: (spawned: boolean) => void } | null = null;
  // The spawn request dropped last, and the Worker's spawns left out of
  // workerServer.spawnCount: those of games dropped before the page saw them
  let droppedId = -1;
  let droppedSpawns = 0;
  // autosaves, viewthings and probes out: serverStopped ends them
  const calls = new PendingCalls<
    Extract<
      SWWorkerMessage,
      { t: "autosaved" | "viewthing" | "probed" | "ran" }
    >
  >();
  // the last write of the autosave slot reached the page's storage
  let autosaveStored = true;
  let lastSave: string | null = null;
  // it stopped, or didn't start, and why: nothing more runs there
  let stopped = false;
  let stoppedWhy = "";
  let ready = false;
  let hostUp = false; // afterHostInit ran, so the console prints
  let startDone: (why: string | null) => void = () => {};
  const start = new Promise<string | null>((resolve) => startDone = resolve);
  // while a change from the Worker is applied: not sent back
  let mirroring = false;

  // Ticks wait for the Worker's tock, adding up the time meanwhile (a map
  // loading there holds them back), so a slow frame there isn't followed by
  // a burst of them; at most _Host_FilterTime's 0.1 s at once
  let tickTime = 0;
  let tickAwaited = false;
  // seconds of page frames the awaited tock is late by
  let silent = 0;
  // step() calls waiting for the next tock
  let tockWaiting: (() => void)[] = [];
  // it starts, or a map loads there: its answer takes longer
  let loading = true;
  const tickClient = {
    inGame: false,
    signedOn: false,
    intermission: 0,
    levelName: "",
    killedMonsters: 0,
    totalMonsters: 0,
  };
  // one object, posted (copied) each tick
  const tickMessage = {
    t: "tick" as const,
    frametime: 0,
    step: false,
    client: tickClient,
  };

  const boxes = new DebugBoxes(
    () => workerServer.active === true,
    (index) => clientHostState.host?.cl.modelPrecache[index] ?? null,
  );
  const post = (message: SWPageMessage): void => {
    driver.postControl(message);
  };

  // A room's joiners: their peer connections are here, the server there
  const relay = rtcRelayPage((message, transfer) =>
    driver.postControl(message, transfer)
  );
  const tellJoiners = (text: string): void => {
    if (stopped === false) post({ t: "tell", text });
  };

  /**
   * The room hosted here, if any, ends with the server: hostShutdownServer
   * runs in the Worker, so the page's own (host.ts) doesn't get to
   * onServerShutdown (rtc_lobby.ts rtcLobbyServerShutdown). Before the
   * room's map is up, as for the menu's "disconnect" ahead of it, that does
   * nothing, unless spawnDropped: that map isn't coming.
   */
  const roomEnded = (spawnDropped = false): void => {
    const clhost = clientHostState.host;
    if (clhost !== null) clhost.onServerShutdown(spawnDropped);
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
      serverStopped("no answer for " + limit + " s");
    }
  };

  const wakeSteps = (): void => {
    if (tockWaiting.length === 0) return; // each tock of normal play
    const waiting = tockWaiting;
    tockWaiting = [];
    for (const wake of waiting) wake();
  };

  // No page frames count the Worker hung while a harness waits on it, so a
  // timer does
  const hungTimer = (): ReturnType<typeof setTimeout> =>
    setTimeout(
      () => serverStopped("no answer for " + SW_LOADING_HUNG_S + " s"),
      SW_LOADING_HUNG_S * 1000,
    );

  const nextTock = (): Promise<void> =>
    new Promise((resolve) => {
      const timer = hungTimer();
      tockWaiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  const step = async (frametime: number): Promise<void> => {
    // a tick the frames posted is still out
    while (stopped === false && tickAwaited === true) await nextTock();
    if (stopped === true) return;
    tickTime = frametime;
    tickMessage.step = true;
    sendTick();
    tickMessage.step = false; // post() cloned it
    await nextTock();
  };

  const probe = (name: string, args?: unknown): Promise<unknown> => {
    if (stopped === true) {
      return Promise.reject(new Error("the server Worker stopped"));
    }
    return new Promise((resolve, reject) => {
      calls.send(
        "probed",
        // throws, and so rejects, for args that can't be cloned
        (id) => post({ t: "probe", id, name, args }),
        (reply) => {
          clearTimeout(timer);
          if (reply === null) reject(new Error("the server Worker stopped"));
          else if (reply.error === undefined) resolve(reply.result);
          else reject(new Error(reply.error));
        },
      );
      const timer = hungTimer(); // once posted
    });
  };

  // nothing more will answer
  const endWaiting = (): void => {
    wakeSteps();
    calls.end();
  };

  const printStopped = (): void => {
    if (ready === false) serverWorkerPrintNotStarted(stoppedWhy);
    else {
      conPrintf("The server Worker stopped (%s); reload to play\n", stoppedWhy);
    }
  };

  const serverStopped = (why: string): void => {
    if (stopped === true) return;
    stopped = true;
    stoppedWhy = why;
    // one that woke later mustn't write saves or bring the server back
    worker.terminate();
    startDone(why);
    endWaiting();
    if (hostUp === true) printStopped();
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
    // never had one: nothing is offered or left for a game there
    if (ready === false) setLocalServerLink(null, null);
  };

  const link: LocalServerLink = {
    command(text) {
      if (stopped === true) {
        conPrintf("The server Worker stopped; reload to play\n");
        return;
      }
      post({ t: "cmd", text });
    },
    ran() {
      if (stopped === true) return Promise.resolve();
      return new Promise((resolve) => {
        calls.send("ran", (id) => post({ t: "ran", id }), () => resolve());
      });
    },
    spawn(text, mapfile, save, done) {
      if (stopped === true) {
        conPrintf("The server Worker stopped; reload to play\n");
        done(false);
        return;
      }
      // The last game's lines that came in behind the command starting this
      // one. Not in shutdown, which a "disconnect" among them calls: the lines
      // after it still run
      cbufDropLocalcmd();
      const id = ++requestId;
      spawnDone = { id, done };
      // `load` carries on from its save; `map` starts a game with none
      lastSave = save !== null ? saveKeyParts(save.key)!.slot : null;
      post({ t: "spawn", id, text, mapfile, save });
    },
    get spawning() {
      return spawnDone !== null;
    },
    shutdown(crash) {
      if (stopped === true) return;
      const id = ++requestId;
      const pending = spawnDone;
      spawnDone = null;
      // at once: the client reads this before the Worker answers
      workerServer.active = false;
      workerServer.name = "";
      workerServer.activeClients = 0;
      post({ t: "shutdown", id, crash });
      roomEnded(pending !== null);
      if (pending !== null) {
        droppedId = pending.id;
        pending.done(false);
      }
    },
    invalidateSave(name) {
      if (stopped === true) return;
      if (lastSave === name) lastSave = null;
      post({ t: "invalidsave", name });
    },
    autosave(done) {
      if (stopped === true) {
        done(null);
        return;
      }
      calls.send(
        "autosaved",
        (id) => post({ t: "autosave", id }),
        // a save the page couldn't store isn't one to offer
        (reply) => done(reply !== null && autosaveStored ? reply.map : null),
      );
    },
    get lastSave() {
      return lastSave;
    },
    viewthing(step, value, numframes, done) {
      if (stopped === true) return;
      calls.send(
        "viewthing",
        (id) => post({ t: "viewthing", id, step, value, numframes }),
        (reply) => done(reply === null ? null : reply.thing),
      );
    },
  };

  const setCvar = (name: string, value: string, def?: string): void => {
    const variable = cvarFindVar(name);
    if (variable === null && def === undefined) return;
    if (variable !== null && variable.string === value) return;
    mirroring = true;
    try {
      // a cvar a program made as saved: the page's copy keeps nothing, the
      // Worker's does, and a change here reaches it
      if (variable === null) cvarCreate(name, def!);
      if (cvarFindVar(name)?.string !== value) cvarSet(name, value);
    } finally {
      mirroring = false;
    }
  };

  /** Stores a save the Worker wrote, and tells it what a full storage did */
  const storeSave = (name: string, text: string): void => {
    const { stored, pruned } = saveStore(name, text);
    if (name === AUTOSAVE_SLOT) autosaveStored = stored;
    if (stored === false) {
      conPrintf("ERROR: couldn't save (localStorage full?).\n");
      const kept = storageGetSetting(saveKey(name));
      post({ t: "unsaved", name, kept });
      return;
    }
    lastSave = name;
    if (pruned.length > 0) post({ t: "pruned", names: pruned, by: name });
  };

  const onMessage = (message: SWWorkerMessage): void => {
    switch (message.t) {
      case "tock":
        tickAwaited = false;
        loading = false;
        wakeSteps();
        return;
      case "autosaved":
      case "viewthing":
      case "probed":
      case "ran":
        calls.settle(message);
        return;
      case "boxes":
        boxes.take(message.buffer);
        driver.postControl({ t: "boxesback", buffer: message.buffer }, [
          message.buffer,
        ]);
        return;
      case "loading":
        boxes.clear();
        loading = true;
        workerServer.name = message.name;
        return;
      case "print":
        conPrintf("%s", message.text);
        return;
      case "command":
        // From a game the page has left since, a "disconnect" would end the
        // next one. Held to the SERVER_OK list, which has disconnect and
        // reconnect: a mod may build the line from text a joiner chose, such
        // as a name. What the page doesn't run is reported here, never sent
        // back
        if (message.id === requestId) {
          cbufAddServerText(message.text + "\n", LOCALCMD_SOURCE);
        }
        return;
      case "cvar":
        setCvar(message.name, message.value, message.def);
        return;
      case "status": {
        const status = message.status;
        if (message.id === droppedId) {
          droppedSpawns = status.spawnCount - workerServer.spawnCount;
        }
        // one sent before the page's latest request is out of date
        if (message.id !== requestId) return;
        // the server stopped by itself (a Host_Error, a QuakeC quit)
        const ended = workerServer.active === true && status.active === false;
        workerServer.active = status.active;
        workerServer.name = status.name;
        workerServer.maxClients = status.maxClients;
        workerServer.spawnCount = status.spawnCount - droppedSpawns;
        workerServer.activeClients = status.activeClients;
        hostState.noclipAnglehack = status.noclipAnglehack;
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
      case "storage": {
        const save = saveKeyParts(message.key);
        if (message.value === null) {
          storageRemoveSetting(message.key);
        } else if (save !== null) {
          // the Worker runs the page's directory (its own hostInit)
          storeSave(save.slot, message.value);
        } else if (storageSetSetting(message.key, message.value) === false) {
          conPrintf("ERROR: couldn't save (localStorage full?).\n");
        }
        return;
      }
      case "askload": {
        // the player's answer, or yes with no screen to ask on, as in-thread
        const id = message.id;
        const answer = (yes: boolean) => post({ t: "askloaded", id, yes });
        if (hostAskLoadLastSave(answer) === false) answer(true);
        return;
      }
      case "fetch": {
        // The Worker's changelevel: only a map path, as parse/message.ts takes
        const id = message.id;
        const ok = urlCfgMapPathIsSafe(message.file) ?
          comEnsureFile(message.file) :
          Promise.resolve(false);
        ok.then(
          (found) => post({ t: "fetched", id, ok: found === true }),
          () => post({ t: "fetched", id, ok: false }),
        );
        return;
      }
      case "failed":
        serverStopped(message.message);
        return;
      case "ready":
        ready = true;
        startDone(null);
        return;
      default:
        return assertNever(message);
    }
  };

  const cvarChanged = (variable: Cvar): void => {
    if (mirroring === false && stopped === false) {
      post({ t: "cvar", name: variable.name, value: variable.string });
    }
  };

  worker.onerror = (event) => {
    event.preventDefault();
    // a script that failed to load is an Event with no message
    serverStopped(event.message ?? "it failed to load");
  };

  return {
    debugView: boxes,
    async started() {
      const timer = hungTimer();
      const why = await start;
      clearTimeout(timer);
      return why;
    },
    install(mounted) {
      if (stopped === true) return;
      const saves: [string, string][] = [];
      for (const key of storageListSettingKeys()) {
        if (swIsServerKey(key) === false) continue;
        const value = storageGetSetting(key);
        if (value !== null) saves.push([key, value]);
      }
      const init: SWInit = { t: "init", port: workerPort, saves, ...mounted };
      try {
        worker.postMessage(init, [workerPort]);
      } catch (e) {
        serverStopped(errorText(e));
        return;
      }
      netSetLocalDriver(driver);
      setLocalServerLink(workerServer, link);
      hostSetWorkerTicker(ticker);
      rtcSetHostRelay(relay.relay);
      hostHiddenPort.tellJoiners = tellJoiners;
    },
    step,
    probe,
    afterHostInit() {
      hostUp = true;
      if (stopped === true) return printStopped();
      const list: [string, string][] = [];
      for (const variable of cvarSortedList()) {
        list.push([variable.name, variable.string]);
      }
      post({ t: "cvars", list });
      cvarSetChangeListener(cvarChanged);
    },
    stop() {
      stopped = true;
      endWaiting();
      cvarSetChangeListener(null);
      hostSetWorkerTicker(null);
      setLocalServerLink(null, null);
      netSetLocalDriver(null);
      rtcSetHostRelay(null);
      hostHiddenPort.tellJoiners = null;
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
