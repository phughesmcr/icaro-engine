// Origin: Icaro
/**
 * The local server in a module Worker (docs/design/server-worker.md): host.ts's
 * Host_Init with no client, over the paks the page mounted, connected to the
 * page's client by a MessagePort driver in loopback's place. The page drives
 * single player's clock with `tick`s; a room (maxplayers above 1) keeps its
 * own, and its WebRTC joiners, whose peer connections the page holds, come
 * through the relay (net_rtcrelay.ts). The page runs the server half of `map`,
 * `load` and the other server commands here (server_worker_link.ts); cvars,
 * console text and save slots cross as control messages
 * (server_worker_protocol.ts).
 *
 * Loads no client, renderer, sound or `three`:
 * server/tests/dedicated_server_graph_test.js walks its imports.
 *
 * @module
 */

import {
  COM_AddEnginePak,
  COM_AddGameDirectory,
  COM_AddPack,
  COM_AddPakSequence,
  COM_EnsureFile,
  COM_FetchPak,
  COM_OpenBlobPak,
  COM_SetLooseFileBasePaths,
  COM_SetUserFiles,
  COM_SetUserPaks,
} from "../core/pak/pak.ts";
import { comInitArgv, comSetContent } from "../core/common/com_args.ts";
import { conSetPrintFunctions } from "../core/common/con_print.ts";
import { sprintf } from "../core/console/sprintf.ts";
import { cbufAddText } from "../core/console/cmd.ts";
import {
  cvarCreate,
  cvarFindVar,
  cvarSet,
  cvarSetChangeListener,
  cvarVariableValue,
} from "../core/console/cvar.ts";
import { type Cvar } from "../core/console/cvar_registry.ts";
import {
  Host_Init,
  host_maxfps,
  HOST_NETINTERVAL,
  Host_SetShutdownNoWait,
  Host_ShutdownServer,
  Host_WorkerFrame,
} from "../core/host/host.ts";
import {
  Host_AutoSaveServer,
  Host_SetChangelevelFetch,
} from "../core/host/host_cmd.ts";
import { type LocalClient, setLocalClient } from "../core/host/local_client.ts";
import {
  type room_clock_t,
  Room_ClockStart,
  Room_NextTickIn,
  Room_TickLength,
  Room_TicksDue,
} from "../core/host/room_clock.ts";
import { msgWriteByte, msgWriteString } from "../core/common/common.ts";
import { svc_print } from "../core/common/protocol_defs.ts";
import { Mod_SetLoadClientAssets } from "../core/model/mod_shared.ts";
import {
  NET_SetBrowserTransports,
  NET_SetLocalDriver,
} from "../core/net/net_main.ts";
import { sv, svs } from "../core/server/server.ts";
import { svSetSpawnNotice } from "../core/server/sv_main.ts";
import {
  createMsgPortDriver,
  type MsgPortDriver,
} from "../platform/net/net_msgport.ts";
import {
  RTC_CanSendMessage,
  RTC_CanSendUnreliableMessage,
  RTC_CheckNewConnections,
  RTC_Close,
  RTC_Init,
  RTC_Listen,
  RTC_QGetMessage,
  RTC_QSendMessage,
  RTC_SendUnreliableMessage,
  RTC_Shutdown,
} from "../platform/browser/net/net_webrtc.ts";
import { RTCRelay_Worker } from "../platform/browser/net/net_rtcrelay.ts";
import {
  type SettingsStore,
  Storage_RegisterSettings,
} from "../platform/ports/storage_port.ts";
import { chooseGame, gameContent, type GameName, games } from "./games.ts";
import {
  type SW_ClientState,
  type SW_Init,
  SW_IsServerKey,
  type SW_Mount,
  type SW_PageMessage,
  type SW_Status,
  type SW_WorkerMessage,
} from "./server_worker_protocol.ts";

/** What the Worker's global scope offers here. */
interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  fetch: typeof fetch;
}

const scope = globalThis as unknown as WorkerScope;

let driver: MsgPortDriver | null = null;
/** The room's joiners, whose channels the page holds */
let relay: ReturnType<typeof RTCRelay_Worker> | null = null;
let ready = false;
// the page's last spawn or shutdown request: a status says which it follows
let requestId = 0;
// a spawn whose command is in the buffer, answered after the next frame
let spawnPending: { id: number; spawnCount: number } | null = null;
// while a change from the page is applied: not sent back
let mirroring = false;
let lastStatus: SW_Status | null = null;

/** The page's player, as the last tick described them (local_client.ts) */
const pageClient: { -readonly [K in keyof LocalClient]: LocalClient[K] } = {
  present: true,
  inGame: false,
  signedOn: false,
  intermission: 0,
  levelName: "",
  killedMonsters: 0,
  totalMonsters: 0,
};

function post(message: SW_WorkerMessage): void {
  if (driver !== null) driver.postControl(message);
}

function print(text: string): void {
  post({ t: "print", text });
}

/** Con_Printf here: to the page's console. */
function printf(fmt: string, ...args: unknown[]): void {
  print(sprintf(fmt, ...args));
}

/** Con_DPrintf here: the developer cvar is the page's, mirrored. */
function dprintf(fmt: string, ...args: unknown[]): void {
  if (cvarVariableValue("developer") !== 0) print(sprintf(fmt, ...args));
}

/**
 * The settings store: a Map, since a Worker has no localStorage. Save slots
 * and QuakeC's data files (SW_IsServerKey) go to the page, which keeps them,
 * and come with `init`; the archived cvars the server sets stay
 * here, since the page saves its own (it hears of each change).
 */
function createStore(saves: readonly (readonly [string, string])[]) {
  const map = new Map<string, string>(saves);
  const store: SettingsStore = {
    get: (key) => map.get(key) ?? null,
    set(key, value) {
      map.set(key, value);
      if (SW_IsServerKey(key)) {
        post({ t: "storage", key, value });
      }
    },
    remove(key) {
      map.delete(key);
      if (SW_IsServerKey(key)) {
        post({ t: "storage", key, value: null });
      }
    },
    keys: () => [...map.keys()],
  };
  return { map, store };
}

let saveMap: Map<string, string> | null = null;

async function mount(step: SW_Mount): Promise<void> {
  switch (step.kind) {
    case "engine":
      await COM_AddEnginePak(step.url);
      return;
    case "sequence":
      await COM_AddPakSequence(step.url);
      return;
    case "pak": {
      const name = step.url.slice(step.url.lastIndexOf("/") + 1);
      const pack = await COM_FetchPak(step.url, name);
      if (pack === null) throw new Error(step.url + " didn't load");
      COM_AddPack(pack);
      return;
    }
    case "blob": {
      const pack = await COM_OpenBlobPak(step.blob, step.name);
      if (pack === null) throw new Error(step.name + " didn't open");
      COM_AddPack(pack);
      return;
    }
    case "gamedir":
      await COM_AddGameDirectory(step.path);
      return;
  }
}

function isGameName(name: string): name is GameName {
  return Object.hasOwn(games, name);
}

async function start(init: SW_Init): Promise<void> {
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
  COM_SetUserPaks(new Map(init.userPaks));
  COM_SetUserFiles(new Map(init.userFiles));
  for (const step of init.mounts) await mount(step);
  COM_SetLooseFileBasePaths([...init.looseDirs]);
  const game = games[isGameName(init.game) ? init.game : chooseGame()];

  const { map, store } = createStore(init.saves);
  saveMap = map;
  Storage_RegisterSettings(store);
  // As the dedicated server: no draw data, skins or .lit
  Mod_SetLoadClientAssets(false);
  setLocalClient(pageClient);
  // Acks come only between frames, so a shutdown can't wait for them
  Host_SetShutdownNoWait(true);
  Host_SetChangelevelFetch(changelevelFetch);
  svSetSpawnNotice(() => post(LOADING));
  registerRoomDriver();

  await Host_Init(
    { argv, argc: argv.length, basedir: "" },
    game,
    null,
    { startupConfigs: false },
  );

  // After Host_Init, which installs the console's own
  conSetPrintFunctions(printf, dprintf);
  cvarSetChangeListener(cvarChanged);
  ready = true;
  post({ t: "ready" });
}

/** Matches no room code: this server never connects out. */
const NO_ROOM_CODE = /(?!)/;

/**
 * The WebRTC driver for a room's joiners, with no peer connections of its
 * own (RTC_Init's `peers` false): the page holds those and relays their
 * channels (net_rtcrelay.ts), and RTCRelay_Worker adopts each here. No
 * lobby: the page registers the room.
 */
function registerRoomDriver(): void {
  NET_SetBrowserTransports({
    rtc: {
      available: () => true,
      driver: {
        name: "WebRTC",
        initialized: false,
        Init: (level: number) => RTC_Init(level, false),
        Listen: RTC_Listen,
        SearchForHosts: () => {},
        Connect: () => null,
        CheckNewConnections: RTC_CheckNewConnections,
        QGetMessage: RTC_QGetMessage,
        QSendMessage: RTC_QSendMessage,
        SendUnreliableMessage: RTC_SendUnreliableMessage,
        CanSendMessage: RTC_CanSendMessage,
        CanSendUnreliableMessage: RTC_CanSendUnreliableMessage,
        Close: RTC_Close,
        Shutdown: RTC_Shutdown,
      },
      isRoomAddress: () => false,
      initLobby: () => {},
      canHost: () => false,
      hostRoom: () => Promise.reject(new Error("no lobby in a server Worker")),
      roomCodePattern: NO_ROOM_CODE,
    },
  });
}

/**
 * svc_print to every spawned joiner, not the host's own player (the
 * MessagePort connection, driver 0): host_hidden.ts's HostHidden_TellJoiners,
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
 * server does (server/game_server.ts runServerLoop), so a hidden or stalled
 * page doesn't stop it; single player runs on the page's ticks, as the
 * listen server it replaces did. Each tick is as long as the page's own
 * server frame would be: HOST_NETINTERVAL (1/72 s) when host_maxfps (the
 * page's, mirrored) turns renderer/network isolation on, else 1/host_maxfps
 * clamped to 10 or more, as _Host_FilterTime caps frames. The Worker has no
 * renderer, so its own host_netinterval stays 0.
 */
const room_clock: room_clock_t = { start: 0, step: 0, n: 0, dropped: 0 };
let roomTimer: ReturnType<typeof setTimeout> | null = null;

function roomStep(): number {
  const maxfps = host_maxfps.value;
  if (maxfps > 72 || maxfps <= 0) return HOST_NETINTERVAL;
  return Room_TickLength(1 / Math.max(10, maxfps));
}

function isRoom(): boolean {
  return svs.maxclients > 1;
}

/** Starts or stops the room's clock as maxplayers says, after any frame. */
function updateRoomClock(): void {
  if (isRoom() === true) {
    if (roomTimer !== null) return;
    Room_ClockStart(room_clock, performance.now() / 1000, roomStep());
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
  const due = Room_TicksDue(room_clock, performance.now() / 1000, step);
  for (let i = 0; i < due; i++) {
    try {
      Host_WorkerFrame(step);
    } catch (e) {
      // Host_WorkerFrame catches the host's own errors; this is anything else
      printf("Server Worker: %s\n", e instanceof Error ? e.message : String(e));
    }
    afterFrame();
    if (isRoom() === false) break;
  }
  if (isRoom() === false) return;
  // Timers take whole milliseconds: round up, so the wake isn't early
  const delay = Math.ceil(
    Room_NextTickIn(room_clock, performance.now() / 1000) * 1000,
  );
  roomTimer = setTimeout(roomWake, delay);
}

/** The page's answers to `fetch`, by id. */
const fetches = new Map<number, (ok: boolean) => void>();
let nextFetchId = 1;

/**
 * A changelevel's missing map, fetched here and on the page: the page's
 * client, reconnecting, loads it from its own files, and without it would
 * leave to fetch it, ending this game (cl_parse.ts).
 */
function changelevelFetch(filename: string): Promise<boolean> {
  const id = nextFetchId++;
  const page = new Promise<boolean>((resolve) => fetches.set(id, resolve));
  post({ t: "fetch", id, file: filename });
  return Promise.all([COM_EnsureFile(filename), page]).then(([here, there]) =>
    here === true && there === true
  );
}

function cvarChanged(variable: Cvar): void {
  if (mirroring === false) {
    post({ t: "cvar", name: variable.name, value: variable.string });
  }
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

function setClient(client: SW_ClientState): void {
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
  const last = lastStatus;
  if (
    force === false && last !== null && last.active === active &&
    last.name === name && last.maxClients === svs.maxclients &&
    last.maxClientsLimit === svs.maxclientslimit &&
    last.spawnCount === svs.spawncount && last.activeClients === activeClients
  ) return;
  const status: SW_Status = {
    active,
    name,
    maxClients: svs.maxclients,
    maxClientsLimit: svs.maxclientslimit,
    spawnCount: svs.spawncount,
    activeClients,
  };
  lastStatus = status;
  post({ t: "status", id: requestId, status });
}

const TOCK: SW_WorkerMessage = Object.freeze({ t: "tock" });
const LOADING: SW_WorkerMessage = Object.freeze({ t: "loading" });

/** After a frame: the spawn its command buffer ran, then the state. */
function afterFrame(): void {
  sendStatus(false);
  const pending = spawnPending;
  if (pending !== null) {
    spawnPending = null;
    const ok = sv.active === true && svs.spawncount !== pending.spawnCount;
    post({ t: "spawned", id: pending.id, ok });
  }
}

/**
 * map or load: the BSP first, so the command runs at once in the next
 * frame (Host_Map_f would otherwise fetch it and queue itself again, with
 * nothing to say when it gave up).
 */
async function spawn(
  message: Extract<SW_PageMessage, { t: "spawn" }>,
): Promise<void> {
  if (message.save !== null && saveMap !== null) {
    // the page's copy, which may be newer (imported) than the one sent in init
    saveMap.set(message.save.key, message.save.value);
  }
  const found = await COM_EnsureFile(message.mapfile);
  // a later spawn or shutdown replaces this one
  if (message.id !== requestId) return;
  if (found !== true) {
    printf("Couldn't find map: %s\n", message.mapfile);
    post({ t: "spawned", id: message.id, ok: false });
    return;
  }
  cbufAddText(message.text + "\n");
  spawnPending = { id: message.id, spawnCount: svs.spawncount };
}

function onControl(data: unknown): void {
  if (ready === false) return;
  const message = data as SW_PageMessage;
  try {
    switch (message.t) {
      case "tick":
        setClient(message.client);
        // a room's frames run on its own clock (roomWake)
        if (isRoom() === false) {
          Host_WorkerFrame(message.frametime);
          afterFrame();
        }
        updateRoomClock();
        post(TOCK);
        return;
      case "rtc":
        if (relay !== null) relay.handle(message);
        return;
      case "tell":
        tellJoiners(message.text);
        return;
      case "cmd":
        cbufAddText(message.text + "\n");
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
        spawn(message).catch(spawnFailed(message.id));
        return;
      case "shutdown":
        requestId = message.id;
        spawnPending = null;
        Host_ShutdownServer(message.crash);
        sendStatus(true);
        return;
      case "fetched": {
        const done = fetches.get(message.id);
        if (done !== undefined) {
          fetches.delete(message.id);
          done(message.ok);
        }
        return;
      }
      case "autosave": {
        const saved = Host_AutoSaveServer();
        post({
          t: "autosaved",
          id: message.id,
          map: saved !== null ? sv.name : null,
        });
        return;
      }
    }
  } catch (e) {
    // Host_WorkerFrame catches the host's own errors; this is anything else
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
  const init = event.data as SW_Init;
  if (init === null || typeof init !== "object" || init.t !== "init") return;
  if (driver !== null) return; // one init per Worker
  scope.onmessage = null;
  driver = createMsgPortDriver({
    side: "server",
    port: init.port,
    onControl,
  });
  NET_SetLocalDriver(driver);
  const port = driver;
  relay = RTCRelay_Worker((message, transfer) =>
    port.postControl(message, transfer)
  );
  start(init).catch((e) => {
    post({
      t: "failed",
      message: e instanceof Error ? e.message : String(e),
    });
  });
};
