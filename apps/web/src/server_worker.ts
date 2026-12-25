// Origin: Icaro
/**
 * The local server in a module Worker: host.ts's
 * hostInit with no client, over the paks the page mounted, connected to the
 * page's client by a MessagePort driver in loopback's place. The page drives
 * single player's clock with `tick`s; a room (maxplayers above 1) keeps its
 * own, and its WebRTC joiners, whose peer connections the page holds, come
 * through the relay (rtc_relay.ts). The page runs the server half of `map`,
 * `load` and the other server commands here (server_worker_link.ts); cvars,
 * console text and save slots cross as control messages
 * (server_worker_protocol.ts).
 *
 * Loads no client, renderer, sound or `three`:
 * apps/room-server/tests/dedicated_server_graph_test.js walks its imports.
 *
 * @module
 */

import {
  comAddEnginePak,
  comAddGameDirectory,
  comAddPack,
  comAddPakSequence,
  comEnsureFile,
  comFetchPak,
  comSetDeferSounds,
  comSetLooseFileBasePaths,
  comSetUserFiles,
  comSetUserPaks,
} from "../../../src/fs/game_files.ts";
import { pakHold } from "../../../src/platform/pak_prefetch.ts";
import { comInitArgv, comSetContent } from "../../../src/console/args.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import {
  cbufAddText,
  cbufDropLocalcmd,
  cmdSetLocalcmdHook,
} from "../../../src/console/cmd.ts";
import {
  cvarCreate,
  cvarFindVar,
  cvarSet,
  cvarSetCallback,
  cvarSetChangeListener,
  cvarVariableValue,
} from "../../../src/console/cvar.ts";
import { type Cvar } from "../../../src/console/cvar_registry.ts";
import { max_edicts } from "../../../src/vm/edict.ts";
import { sys_ticrate } from "../../../src/sim/rules_cvars.ts";
import { hostInit } from "../../../src/host/startup.ts";
import { hostShutdownServer } from "../../../src/host/abort.ts";
import { hostWorkerFrame } from "../../../src/server/server_frame.ts";
import {
  hostAutoSaveServer,
  svInvalidateSave,
  svSaveNotStored,
  svSavesPruned,
} from "../../../src/server/commands/save.ts";
import { saveKey, saveSetContent } from "../../../src/platform/save_names.ts";
import { hostSetChangelevelFetch } from "../../../src/server/commands/level.ts";
import { hostSetAskPage } from "../../../src/host/ask_load.ts";
import {
  type LocalClient,
  setLocalClient,
} from "../../../src/host/local_player.ts";
import {
  type RoomClock,
  roomClockStart,
  roomNextTickIn,
  roomTickLength,
  roomTicksDue,
} from "../../../src/server/room_clock.ts";
import { msgWriteByte, msgWriteString } from "../../../src/net/msg_write.ts";
import { svc_print } from "../../../src/net/protocol/protocol_defs.ts";
import { modSetLoadClientAssets } from "../../../src/sim/model/known.ts";
import { netSetLocalDriver } from "../../../src/net/transports.ts";
import { sv, svs } from "../../../src/server/state.ts";
import { hostState } from "../../../src/host/host_state.ts";
import { debugBoxesPack } from "../../../src/host/debug_boxes.ts";
import { svDebugServerView } from "../../../src/server/server_init.ts";
import { svViewthingFrame } from "../../../src/server/commands/viewthing.ts";
import { svSetSpawnNotice } from "../../../src/server/spawn.ts";
import {
  createMsgPortDriver,
  type MsgPortDriver,
} from "../../../src/net/message_port.ts";
import { rtcRelayWorker } from "../../../src/platform/browser/net/rtc_relay.ts";
import {
  type SettingsStore,
  storageRegisterSettings,
} from "../../../src/platform/ports/storage_port.ts";
import { gameContent } from "../../../src/games/registry.ts";
import { serverGame } from "../../../src/games/server_games.ts";
import {
  type SWClientState,
  type SWInit,
  swIsServerKey,
  type SWMount,
  type SWPageMessage,
  type SWStatus,
  type SWWorkerMessage,
} from "../../../src/host/server_worker_protocol.ts";
import { PendingCalls } from "../../../src/host/pending_calls.ts";
import { serverProbeRun } from "../../../src/host/server_probes.ts";
import { composeWorker } from "./compose_worker.ts";

/** What the Worker's global scope offers here. */
interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  fetch: typeof fetch;
}

const scope = globalThis as unknown as WorkerScope;

let driver: MsgPortDriver | null = null;
/** The room's joiners, whose channels the page holds */
let relay: ReturnType<typeof rtcRelayWorker> | null = null;
let ready = false;
/** What the page sent before ready, to handle in order once it is */
const early: unknown[] = [];
// the page's last spawn or shutdown request: a status says which it follows
let requestId = 0;
// the spawn request the running game came from: behind requestId from the
// page's next request until that spawn's command runs
let gameId = 0;
// a spawn whose command runs in the next frame, answered after it
let spawnPending: { id: number; text: string; spawnCount: number } | null =
  null;
// while a change from the page is applied: not sent back
let mirroring = false;
let lastStatus: SWStatus | null = null;

/** The page's player, as the last tick described them (local_player.ts) */
const pageClient: { -readonly [K in keyof LocalClient]: LocalClient[K] } = {
  present: true,
  inGame: false,
  signedOn: false,
  intermission: 0,
  levelName: "",
  killedMonsters: 0,
  totalMonsters: 0,
};

function post(message: SWWorkerMessage): void {
  if (driver !== null) driver.postControl(message);
}

function print(text: string): void {
  post({ t: "print", text });
}

/** conPrintf here: to the page's console. */
function printf(fmt: string, ...args: unknown[]): void {
  print(sprintf(fmt, ...args));
}

/** conDPrintf here: the developer cvar is the page's, mirrored. */
function dprintf(fmt: string, ...args: unknown[]): void {
  if (cvarVariableValue("developer") !== 0) print(sprintf(fmt, ...args));
}

/**
 * The settings store: a Map, since a Worker has no localStorage. Save slots
 * and QuakeC's data files (swIsServerKey) go to the page, which keeps them,
 * and come with `init`; the archived cvars the server sets stay
 * here, since the page saves its own (it hears of each change).
 */
function createStore(saves: readonly (readonly [string, string])[]) {
  const map = new Map<string, string>(saves);
  const store: SettingsStore = {
    get: (key) => map.get(key) ?? null,
    set(key, value) {
      map.set(key, value);
      if (swIsServerKey(key)) {
        post({ t: "storage", key, value });
      }
    },
    remove(key) {
      map.delete(key);
      if (swIsServerKey(key)) {
        post({ t: "storage", key, value: null });
      }
    },
    keys: () => [...map.keys()],
  };
  return { map, store };
}

let saveMap: Map<string, string> | null = null;

async function mount(step: SWMount): Promise<void> {
  switch (step.kind) {
    case "engine":
      await comAddEnginePak(step.url);
      return;
    case "sequence":
      await comAddPakSequence(step.url);
      return;
    case "pak": {
      const name = step.url.slice(step.url.lastIndexOf("/") + 1);
      const pack = await comFetchPak(step.url, name);
      if (pack === null) throw new Error(step.url + " didn't load");
      comAddPack(pack);
      return;
    }
    case "gamedir":
      await comAddGameDirectory(step.path);
      return;
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}

async function start(init: SWInit): Promise<void> {
  // Pak and loose-file URLs are the page's, relative to its address
  if (init.baseURL !== "") {
    const nativeFetch = scope.fetch.bind(globalThis);
    const base = init.baseURL;
    scope.fetch = (input, options) =>
      nativeFetch(
        typeof input === "string" ? new URL(input, base).href : input,
        options,
      );
  }

  const argv = [...init.argv];
  comSetContent(gameContent);
  comInitArgv(argv);
  comSetUserPaks(new Map(init.userPaks));
  comSetUserFiles(new Map(init.userFiles));
  saveSetContent(init.basedir);
  comSetDeferSounds(true); // the page plays them
  for (const [url, bytes] of init.paks) pakHold(url, bytes);
  for (const step of init.mounts) await mount(step);
  comSetLooseFileBasePaths([...init.looseDirs]);
  // The page's game when it is registered, else the paks' (server_games.ts)
  const chosen = serverGame(init.game);
  const game = chosen.server;
  if (game === null) throw new Error(chosen.manifest.name + " has no server");

  const { map, store } = createStore(init.saves);
  saveMap = map;
  storageRegisterSettings(store);
  // As the dedicated server: no draw data, skins or .lit
  modSetLoadClientAssets(false);
  setLocalClient(pageClient);
  hostSetChangelevelFetch(changelevelFetch);
  svSetSpawnNotice(spawnNotice);
  cmdSetLocalcmdHook(pageCommand);
  composeWorker();

  await hostInit(
    { argv, argc: argv.length, basedir: "" },
    game,
    null,
    { startupConfigs: false },
  );

  // The page prints the max_edicts notice when it sets the cvar; the page's
  // value is mirrored here, which would print it a second time.
  cvarSetCallback(max_edicts, null);

  // After hostInit, which installs the console's own
  conSetPrintFunctions(printf, dprintf);
  cvarSetChangeListener(cvarChanged);
  ready = true;
  post({ t: "ready" });
  for (const data of early.splice(0)) onControl(data);
}

/**
 * svc_print to every spawned joiner, not the host's own player (the
 * MessagePort connection, driver 0): host_hidden.ts's hostHiddenTellJoiners,
 * for the page whose server runs here.
 */
function tellJoiners(text: string): void {
  const max = Math.min(svs.maxclients, svs.clients.length);
  for (let i = 0; i < max; i++) {
    const client = svs.clients[i];
    if (client.active !== true || client.spawned !== true) continue;
    const sock = client.netconnection;
    if (sock === null || sock.driver === 0) continue;
    msgWriteByte(client.message, svc_print);
    msgWriteString(client.message, text);
  }
}

/**
 * A room (maxplayers above 1) runs on its own clock, as the dedicated
 * server does (apps/room-server/game_server.ts runServerLoop), so a hidden or stalled
 * page doesn't stop it; single player runs on the page's ticks, as the
 * listen server it replaces did. Each tick is sys_ticrate long (the page's,
 * mirrored), as in the dedicated server, so the cvar means the same in both.
 * host_maxfps paces the page's own frames; it doesn't slow a room that serves
 * other players. The Worker has no renderer, so its own hostNetinterval stays 0.
 */
const roomClock: RoomClock = { start: 0, step: 0, n: 0, dropped: 0 };
let roomTimer: ReturnType<typeof setTimeout> | null = null;

function roomStep(): number {
  return roomTickLength(sys_ticrate.value);
}

function isRoom(): boolean {
  return svs.maxclients > 1;
}

/** Starts or stops the room's clock as maxplayers says, after any frame. */
function updateRoomClock(): void {
  if (isRoom() === true) {
    if (roomTimer !== null) return;
    roomClockStart(roomClock, performance.now() / 1000, roomStep());
    roomTimer = setTimeout(roomWake, 0);
  } else if (roomTimer !== null) {
    clearTimeout(roomTimer);
    roomTimer = null;
  }
}

function roomWake(): void {
  roomTimer = null;
  if (ready === false || isRoom() === false) return;
  const step = roomStep();
  const due = roomTicksDue(roomClock, performance.now() / 1000, step);
  for (let i = 0; i < due; i++) {
    try {
      runFrame(step);
    } catch (e) {
      // hostWorkerFrame catches the host's own errors; this is anything else
      printf("Server Worker: %s\n", e instanceof Error ? e.message : String(e));
    }
    afterFrame();
    if (isRoom() === false) break;
  }
  if (isRoom() === false) return;
  // Timers take whole milliseconds: round up, so the wake isn't early
  const delay = Math.ceil(
    roomNextTickIn(roomClock, performance.now() / 1000) * 1000,
  );
  roomTimer = setTimeout(roomWake, delay);
}

/**
 * What the page is asked. Never ended: the page terminates this Worker, and
 * what waits here goes with it.
 */
const calls = new PendingCalls<
  Extract<SWPageMessage, { t: "fetched" | "askloaded" }>
>();

// sv_autoload 1's prompts, asked on the page (host/ask_load.ts). One the page
// drops, a restart's again while its first is up, is never answered; its
// callback, svAutoLoad's, does nothing once the game moves on.
hostSetAskPage((answer) => {
  calls.send("askloaded", (id) => post({ t: "askload", id }), (reply) => {
    if (reply !== null) answer(reply.yes);
  });
});

/**
 * A changelevel's missing map, fetched here and on the page: the page's
 * client, reconnecting, loads it from its own files, and without it would
 * leave to fetch it, ending this game (parse/message.ts).
 */
function changelevelFetch(filename: string): Promise<boolean> {
  const page = new Promise<boolean>((resolve) => {
    calls.send(
      "fetched",
      (id) => post({ t: "fetch", id, file: filename }),
      (reply) => resolve(reply !== null && reply.ok),
    );
  });
  return Promise.all([comEnsureFile(filename), page]).then(([here, there]) =>
    here === true && there === true
  );
}

function cvarChanged(variable: Cvar): void {
  if (mirroring === false) {
    post(
      variable.program === true && variable.defaultString !== null ?
        {
          t: "cvar",
          name: variable.name,
          value: variable.string,
          def: variable.defaultString,
        } :
        { t: "cvar", name: variable.name, value: variable.string },
    );
  }
}

/** QuakeC's `localcmd` of a client command (`menu_credits`, `disconnect`). */
function pageCommand(text: string): void {
  post({ t: "command", id: gameId, text });
}

/** A cvar the page set, set here without telling it back. */
function setCvar(name: string, value: string): void {
  mirroring = true;
  try {
    const variable = cvarFindVar(name);
    if (variable === null) {
      // QuakeC's cvar() of a client cvar reads the page's value
      cvarCreate(name, value);
    } else if (variable.string !== value) {
      cvarSet(name, value);
    }
  } finally {
    mirroring = false;
  }
}

function setClient(client: SWClientState): void {
  pageClient.inGame = client.inGame;
  pageClient.signedOn = client.signedOn;
  pageClient.intermission = client.intermission;
  pageClient.levelName = client.levelName;
  pageClient.killedMonsters = client.killedMonsters;
  pageClient.totalMonsters = client.totalMonsters;
}

/**
 * Sends the server's state when it has changed, or always with force. Every
 * frame compares; only a change allocates (Golden Rule #4).
 */
function sendStatus(force: boolean): void {
  let activeClients = 0;
  const max = Math.min(svs.maxclients, svs.clients.length);
  for (let i = 0; i < max; i++) {
    if (svs.clients[i].active === true) activeClients++;
  }
  const active = sv.active === true;
  const name = active ? sv.name : "";
  const noclipAnglehack = hostState.noclipAnglehack;
  const last = lastStatus;
  if (
    force === false && last !== null && last.active === active &&
    last.name === name && last.maxClients === svs.maxclients &&
    last.spawnCount === svs.spawncount &&
    last.activeClients === activeClients &&
    last.noclipAnglehack === noclipAnglehack
  ) return;
  const status: SWStatus = {
    active,
    name,
    maxClients: svs.maxclients,
    spawnCount: svs.spawncount,
    activeClients,
    noclipAnglehack,
  };
  lastStatus = status;
  post({ t: "status", id: requestId, status });
}

const TOCK: SWWorkerMessage = Object.freeze({ t: "tock" });

/** svSpawnServer is about to load `name`. */
function spawnNotice(name: string): void {
  // the client clears this at serverinfo, and no client runs here
  hostState.noclipAnglehack = false;
  // the page has taken the name below, so the next status is sent even if
  // nothing else changed (a spawn that fails)
  lastStatus = null;
  post({ t: "loading", name });
}

/** The "boxes" buffers the page has sent back */
const boxBuffers: ArrayBuffer[] = [];

/** While r_showbboxes is on, the server's boxes, for the page to draw. */
function sendBoxes(): void {
  const mode = Math.abs(Math.trunc(cvarVariableValue("r_showbboxes")));
  // the renderer draws none in a multiplayer game
  if (
    mode === 0 || svs.maxclients > 1 || sv.active !== true || driver === null
  ) return;
  const buffer = debugBoxesPack(
    svDebugServerView,
    mode,
    boxBuffers.pop() ?? null,
  );
  driver.postControl({ t: "boxes", buffer }, [buffer]);
}

/**
 * A frame, with the pending spawn's command. It is buffered only now, so a
 * shutdown or another spawn before the frame still replaces it.
 */
function runFrame(frametime: number): void {
  if (spawnPending !== null && spawnPending.text !== "") {
    // what the last game's QuakeC queued, or a `wait` held back, isn't for
    // this one. FTEQW would run it
    cbufDropLocalcmd();
    gameId = spawnPending.id;
    cbufAddText(spawnPending.text);
    spawnPending.text = ""; // once, if the frame throws
  }
  hostWorkerFrame(frametime);
}

/** The page's `ran` requests that wait for a frame */
const ranWaiting: number[] = [];

/** After a frame: the spawn its command buffer ran, then the state. */
function afterFrame(): void {
  if (ranWaiting.length > 0) {
    for (const id of ranWaiting) post({ t: "ran", id });
    ranWaiting.length = 0;
  }
  sendStatus(false);
  sendBoxes();
  const pending = spawnPending;
  if (pending !== null) {
    spawnPending = null;
    const ok = sv.active === true && svs.spawncount !== pending.spawnCount;
    post({ t: "spawned", id: pending.id, ok });
  }
}

/**
 * map or load: the BSP first, so the command runs at once in the next
 * frame (hostMapF would otherwise fetch it and queue itself again, with
 * nothing to say when it gave up).
 */
async function spawn(
  message: Extract<SWPageMessage, { t: "spawn" }>,
): Promise<void> {
  if (message.save !== null && saveMap !== null) {
    // the page's copy, which may be newer (imported) than the one sent in init
    saveMap.set(message.save.key, message.save.value);
  }
  const found = await comEnsureFile(message.mapfile);
  // a later spawn or shutdown replaces this one
  if (message.id !== requestId) return;
  if (found !== true) {
    printf("Couldn't find map: %s\n", message.mapfile);
    post({ t: "spawned", id: message.id, ok: false });
    return;
  }
  spawnPending = {
    id: message.id,
    text: message.text + "\n",
    spawnCount: svs.spawncount,
  };
}

/** The spawn in progress, resolved once its command is pending */
let spawning: Promise<void> = Promise.resolve();

function tick(message: Extract<SWPageMessage, { t: "tick" }>): void {
  setClient(message.client);
  // a room's frames run on its own clock (roomWake)
  if (isRoom() === false) {
    runFrame(message.frametime);
    afterFrame();
  }
  updateRoomClock();
  post(TOCK);
}

/** tick, outside onControl's catch */
function stepTick(message: Extract<SWPageMessage, { t: "tick" }>): void {
  try {
    tick(message);
  } catch (e) {
    printf("Server Worker: %s\n", e instanceof Error ? e.message : String(e));
    post(TOCK);
  }
}

function onControl(data: unknown): void {
  if (ready === false) {
    early.push(data);
    return;
  }
  const message = data as SWPageMessage;
  try {
    switch (message.t) {
      case "tick":
        if (message.step === false) tick(message);
        // a spawn still fetching its map runs in this tick, not one that the
        // fetch's timing picks
        else spawning.then(() => stepTick(message));
        return;
      case "rtc":
        if (relay !== null) relay.handle(message);
        return;
      case "boxesback":
        if (boxBuffers.length < 2) boxBuffers.push(message.buffer);
        return;
      case "tell":
        tellJoiners(message.text);
        return;
      case "cmd":
        cbufAddText(message.text + "\n");
        return;
      case "ran":
        ranWaiting.push(message.id);
        return;
      case "cvar":
        setCvar(message.name, message.value);
        return;
      case "cvars":
        for (const [name, value] of message.list) setCvar(name, value);
        return;
      case "spawn":
        requestId = message.id;
        spawnPending = null;
        spawning = spawn(message).catch(spawnFailed(message.id));
        return;
      case "shutdown":
        requestId = message.id;
        spawnPending = null;
        hostShutdownServer(message.crash);
        sendStatus(true);
        return;
      case "askloaded":
      case "fetched":
        calls.settle(message);
        return;
      // What the page's full storage did with a save: the copy here follows,
      // without the store, which would send it back
      case "unsaved": {
        const key = saveKey(message.name);
        if (message.kept === null) saveMap?.delete(key);
        else saveMap?.set(key, message.kept);
        svSaveNotStored(message.name);
        return;
      }
      case "invalidsave":
        svInvalidateSave(message.name);
        return;
      case "pruned":
        for (const name of message.names) {
          saveMap?.delete(saveKey(name));
        }
        svSavesPruned(message.names, message.by);
        return;
      case "autosave": {
        const saved = hostAutoSaveServer();
        post({
          t: "autosaved",
          id: message.id,
          map: saved !== null ? sv.name : null,
        });
        return;
      }
      case "probe": {
        const { id, name, args } = message;
        new Promise((resolve) => resolve(serverProbeRun(name, args)))
          .then((result) => post({ t: "probed", id, result }))
          // the probe's own error, or a result that can't be cloned
          .catch((e) => {
            const error = e instanceof Error ? e.message : String(e);
            post({ t: "probed", id, error });
          });
        return;
      }
      case "viewthing": {
        const thing = svViewthingFrame(
          message.step,
          message.value,
          message.numframes,
        );
        post({ t: "viewthing", id: message.id, thing });
        return;
      }
      default: {
        const _exhaustive: never = message;
        return _exhaustive;
      }
    }
  } catch (e) {
    // hostWorkerFrame catches the host's own errors; this is anything else
    printf("Server Worker: %s\n", e instanceof Error ? e.message : String(e));
    if (message.t === "tick") post(TOCK);
  }
}

function spawnFailed(id: number): (e: unknown) => void {
  return (e) => {
    printf("Server Worker: %s\n", e instanceof Error ? e.message : String(e));
    post({ t: "spawned", id, ok: false });
  };
}

scope.onmessage = (event: MessageEvent) => {
  const init = event.data as SWInit;
  if (init === null || typeof init !== "object" || init.t !== "init") return;
  if (driver !== null) return; // one init per Worker
  scope.onmessage = null;
  driver = createMsgPortDriver({
    side: "server",
    port: init.port,
    onControl,
  });
  netSetLocalDriver(driver);
  const port = driver;
  relay = rtcRelayWorker((message, transfer) =>
    port.postControl(message, transfer)
  );
  start(init).catch((e) => {
    post({
      t: "failed",
      message: e instanceof Error ? e.message : String(e),
    });
  });
};
