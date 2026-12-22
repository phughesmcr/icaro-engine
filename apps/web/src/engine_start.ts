// Origin: Icaro; WinQuake/sys_win.c
// The engine half of the browser entry point (main.ts): everything that runs
// once a person has passed the intro page. main.ts starts loading this module
// as soon as the page does, but awaits it only after introGate, so the intro
// page is drawn without waiting for the engine, three.js and the game modules
// to download, parse and run. Equivalent to the rest of
// WinQuake/sys_win.c WinMain() + main() after the arguments are known.

import {
  sysError,
  sysPrintf,
  sysSetPageContent,
} from "../../../src/platform/sys.ts";
import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../../../src/console/args.ts";
import { perfMark, perfMeasure } from "../../../src/platform/perf_marks.ts";
import { host_maxfps } from "../../../src/sim/rules_cvars.ts";
import { hostConfigKey, hostInit } from "../../../src/host/startup.ts";
import { hostSetConfigDoneCallback } from "../../../src/host/frame.ts";
import { hostSetGameSwitcher } from "../../../src/host/commands/game_switch.ts";
import {
  urlCfgGameServer,
  urlCfgGameSwitchSearch,
  urlCfgLobbyPrompt,
  urlCfgMapCommands,
  urlCfgParse,
} from "../../../src/platform/browser/url_config.ts";
import { cl_name } from "../../../src/client/connection.ts";
import { playerNameRandom } from "../../../src/console/player_args.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import type {
  ClientPic,
  GameChoice,
} from "../../../src/game-api/game_module.ts";
import { hostGuardCreate } from "./host_guard.ts";
import {
  cvarSetTransient,
  cvarWriteVariables,
} from "../../../src/console/cvar.ts";
import { conPrintf } from "../../../src/console/console.ts";
import {
  COM_ENGINE_PAK_URL,
  comAddEnginePak,
  comAddGameDirectory,
  comAddPakSequence,
  comFetchedPaks,
  comFindFile,
  comGameDirPathExists,
  comKeepModels,
  comLoadCsprogs,
  comSetLooseFileBasePaths,
  comSetOnDemandBlobs,
  comUserFiles,
  comUserPaks,
} from "../../../src/fs/game_files.ts";
import { comFirstMap } from "../../../src/fs/game_settings.ts";
import { BASE_PATH_ID } from "../../../src/fs/pak_format.ts";
import {
  autosaveParseMeta,
  autosaveReadMeta,
  autosaveReadSlot,
  autosaveUrlBlocksOffer,
} from "../../../src/platform/browser/autosave.ts";
import { web_autosave } from "../../../src/host/commands/save_page.ts";
import {
  storageGetSetting,
  storageSetSetting,
} from "../../../src/platform/ports/storage_port.ts";
import { saveKey, saveSetContent } from "../../../src/platform/save_names.ts";
import { pakDropPrefetched } from "../../../src/platform/pak_prefetch.ts";
import {
  serverWorkerPrintNotStarted,
  serverWorkerStart,
} from "../../../src/host/server_worker_link.ts";
import type { SWMount } from "../../../src/host/server_worker_protocol.ts";
import { scrSetA11yHook } from "../../../src/ui/screen/center_print.ts";
import { scrModalMessage } from "../../../src/ui/screen/modal.ts";
import { rtcLobbySetReloadOffer } from "../../../src/platform/browser/net/rtc_lobby.ts";
import {
  glAwaitWebGL2,
  glContextLossOnLeave,
  glDropLossResume,
  glReadLossResume,
  glResumeCommands,
} from "../../../src/platform/browser/context_loss.ts";
import { hostSkipContinueOffer } from "../../../src/host/commands/save_page.ts";
import { hostServerCmds } from "../../../src/host/commands/deps.ts";
import { lossHostAgain, lossLeave } from "./loss_resume.ts";
import { clSetPrintHook } from "../../../src/client/net/parse/svc.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import {
  keyModalActive,
  keyWriteBindings,
} from "../../../src/console/keys/keys.ts";
import { key_menu } from "../../../src/platform/key_codes.ts";
import {
  ca_connected,
  ca_disconnected,
  SIGNONS,
} from "../../../src/host/client_port.ts";
import {
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
} from "../../../src/sim/limits.ts";
import {
  a11yCenterPrint,
  a11yFrame,
  a11yInit,
  a11yPrompt,
  a11yServerPrint,
} from "../../../src/platform/browser/a11y_mirror.ts";
import type { A11yGame } from "../../../src/platform/browser/a11y_mirror.ts";
import {
  cbufAddText,
  cbufIsEmpty,
  cmdAddCommand,
} from "../../../src/console/cmd.ts";
import {
  netAcceptLobby,
  netLobbyJoinURL,
  netLobbyServer,
  netUnconfirmedLobby,
} from "../../../src/net/rooms.ts";
import { netSetOfficialServers } from "../../../src/net/official_servers.ts";
import { OFFICIAL_SERVERS } from "./official_servers.ts";
import { netFailConnect } from "../../../src/net/connect.ts";
import { cl, cls } from "../../../src/client/session.ts";
import {
  localServer,
  localServerLink,
} from "../../../src/host/local_server.ts";
import {
  vidStartFrameLoop,
  vidUncappedInterval,
} from "../../../src/platform/browser/vsync.ts";
import { drawCachePicFromPNG } from "../../../src/ui/pics.ts";
import { xrInit } from "../../../src/platform/browser/webxr.ts";
import { hostHiddenInit } from "../../../src/platform/browser/host_hidden.ts";
import { udMountPaks } from "../../../src/platform/browser/userdata.ts";
import { udInit } from "./game_data_panel.ts";
import { fontCanvasBackend } from "../../../src/platform/browser/font_canvas.ts";
import { csqcFontSetBackend } from "../../../src/client/csqc/font.ts";
import {
  cdAudioSetStoredTracks,
  cdAudioSetTrackURLProvider,
  cdAudioTrackURLs,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import {
  agentAttach,
  agentAttack,
  agentCleanText,
  agentCommand,
  agentDetach,
  agentGoto,
  agentHelp,
  agentKey,
  agentLockstep,
  agentMenu,
  agentMenuSelect,
  agentMode,
  agentNewGame,
  agentObserve,
  agentScreenRGBA,
  agentScreenshot,
  agentServerLink,
  agentStep,
  agentTurnTo,
  agentUse,
  agentViewBuffers,
} from "../../headless/agent/api.ts";
import { vidState } from "../../../src/platform/vid_state.ts";
import type { RendererLike } from "../../../src/platform/vid_state.ts";
import type { URLCfgConfig } from "../../../src/platform/browser/url_config.ts";
import { composePage, composePagePorts } from "./compose.ts";
import { pageGame } from "../../../src/host/page_server.ts";

// As the chunk loads, ahead of engineStart: see composePagePorts
composePagePorts();

declare global {
  interface Window {
    /** The agent API (agentAPI) */
    icaro: ReturnType<typeof agentAPI>;
    // Set for debugging from the browser's console (engineStart)
    Cbuf_AddText: typeof cbufAddText;
    cls: typeof cls;
    cl: typeof cl;
    localServer: typeof localServer;
    localServerLink: typeof localServerLink;
    scene: unknown;
  }
}

/** What engineStart needs from main.ts. */
interface EngineStartArgs {
  /** the game to run and its content */
  choice: GameChoice;
  /** urlCfgParse's result */
  urlCfg: URLCfgConfig;
  /** the page's URLSearchParams */
  urlParams: URLSearchParams;
  /** the content base the intro page chose */
  base: string | null;
  /** urlCfgBaseDirs(base) */
  basedir: string;
  id1dir: string;
  /** the engine's command line */
  argv: string[];
}

/**
 * ?agent's server Worker: server_worker.ts with the agent's probes. The
 * literal URL is what the builds find.
 */
function agentServerWorkerCreate(): Worker {
  return new Worker(
    new URL("../../headless/agent/server_worker_entry.ts", import.meta.url),
    { type: "module" },
  );
}

/** The renderer, which vidInit has made by the time anything asks. */
function engineRenderer(): RendererLike {
  if (vidState.renderer === null) throw new Error("no renderer yet");
  return vidState.renderer;
}

// The page's canvas: the browser's renderer is three's, whose domElement is
// one. The port types it without the DOM (vid_state.ts RendererLike)
function engineCanvas(): HTMLCanvasElement {
  return engineRenderer().domElement as HTMLCanvasElement;
}

/** Whether a game (not a demo) is running: what a PWA relaunch asks. */
export function engineIsPlaying(): boolean {
  return cls.state === ca_connected && cls.demoplayback === false;
}

/**
 * Not in any engine. Whether this visit should start Icaro's `start` map:
 * Icaro's base has no attract demos, so one that asks for nothing else would
 * be left at the console. Not for a URL that says what to play (?map=, ?room=,
 * ?connect=, ?agent=), other content, or a game directory over the base with
 * a quake.rc of its own (quakeRcPathId, comFindFile's, is then above the
 * base's). quake.rc can't do this: joins and links run the base's too.
 */
export function engineStartMapWanted(
  base: string | null,
  search: string,
  quakeRcPathId: number,
): boolean {
  return base === "icaro" && autosaveUrlBlocksOffer(search) === false &&
    quakeRcPathId <= BASE_PATH_ID;
}

/**
 * What to do about a wanted `start` map, asked after each frame until it isn't
 * "wait". "drop": something else has started or asked for a game, or none can
 * run. "wait": a command or a question is pending, or the "Continue your last
 * game?" offer (host/commands/save_page.ts) is still to come: a new game
 * would cancel it and, once spawned, discard its save.
 */
export function engineStartMapStep(): "wait" | "start" | "drop" {
  const link = localServerLink();
  // map, load, connect and disconnect set demonum -1; startdemos fills demos
  if (
    link === null || link.spawning === true || localServer().active ||
    cls.state !== ca_disconnected || cls.demonum === -1 || cls.demos[0] !== ""
  ) return "drop";
  if (keyModalActive() || cbufIsEmpty() === false) return "wait";
  const now = Date.now();
  if (
    web_autosave.value !== 0 &&
    autosaveParseMeta(autosaveReadMeta(), now) !== null &&
    storageGetSetting(saveKey(autosaveReadSlot(now))) !== null
  ) return "wait";
  return "start";
}

// What the accessibility mirror (src/platform/browser/a11y_mirror.ts) reads
const A11Y_NO_MENU = { name: "", cursor: -1, grab: false, rows: null };
const a11ySources = {
  menuOpen: () => keyState.keyDest === key_menu,
  // The menu port only (GameClient.menuState)
  menu: () => {
    const client = gameClientState.client;
    return client !== null ? client.menuState() : A11Y_NO_MENU;
  },
  game: (out: A11yGame) => {
    const inLevel = cls.state === ca_connected && cls.signon === SIGNONS &&
      cls.demoplayback === false;
    out.level = inLevel ? cl.worldmodel : null;
    out.title = cl.levelname;
    out.map = cl.worldmodel !== null ? cl.worldmodel.name : "";
    out.health = cl.stats[STAT_HEALTH];
    out.intermission = cl.intermission;
    out.kills = cl.stats[STAT_MONSTERS];
    out.monsters = cl.stats[STAT_TOTALMONSTERS];
    out.secrets = cl.stats[STAT_SECRETS];
    out.totalSecrets = cl.stats[STAT_TOTALSECRETS];
  },
  demo: () => cls.demoplayback === true,
  clean: agentCleanText,
};

// The screen reader's view of the game and menus. Set up before the first
// frame, so its live regions are in the page before anything is said
function a11yStart() {
  a11yInit(a11ySources);
  scrSetA11yHook((str, prompt) =>
    prompt ? a11yPrompt(str) : a11yCenterPrint(str)
  );
  clSetPrintHook(a11yServerPrint);
}

/**
 * Decodes a PNG in the mounted paks, for GameClient.loadPics. Null when there
 * is no such file or it can't be decoded.
 */
async function engineLoadPNGPic(path: string): Promise<ClientPic> {
  const file = comFindFile(path);
  // comAddEnginePak has already warned about a pak that didn't load
  if (file === null) return null;
  const url = URL.createObjectURL(
    // a pak file's own bytes, never a SharedArrayBuffer's
    new Blob([file.data as Uint8Array<ArrayBuffer>], { type: "image/png" }),
  );
  try {
    return await drawCachePicFromPNG(path, url);
  } catch {
    sysPrintf("Warning: Could not decode %s\n", path);
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const parms = {
  basedir: ".",
  argc: 0,
  argv: [] as string[],
};

// window.icaro: the agent API. Always present; it does nothing until called.
function agentAPI() {
  return Object.freeze({
    help: () => agentHelp(),
    attach: (mode = "lockstep") => agentAttach(mode),
    detach: () => agentDetach(),
    mode: () => agentMode(),
    new_game: (map = "lq_e1m1", skill = 1) => agentNewGame(map, skill),
    step: (action = {}, tics = 1, opts = {}) => agentStep(action, tics, opts),
    goto: (target: Parameters<typeof agentGoto>[0], opts = {}) =>
      agentGoto(target, opts),
    turn_to: (target: Parameters<typeof agentTurnTo>[0], opts = {}) =>
      agentTurnTo(target, opts),
    attack: (target: Parameters<typeof agentAttack>[0], opts = {}) =>
      agentAttack(target, opts),
    use: (target = null, opts = {}) => agentUse(target, opts),
    observe: (opts = {}) => agentObserve(opts),
    cmd: (text: unknown) => agentCommand(text),
    key: (name: string, count = 1) => agentKey(name, count),
    menu: (label: unknown) => agentMenuSelect(label),
    menu_rows: () => agentMenu(),
    screenshot: (width = 320) => agentScreenshot(engineCanvas(), width),
    view_buffers: (width = 84, height = 0) => agentViewBuffers(width, height),
    screen_rgba: (width = 84, height = 0, overlay = true) =>
      agentScreenRGBA(engineCanvas(), overlay === true, width, height),
  });
}

// Added to the loading screen while the reloaded page waits for WebGL2
function engineWaitingNotice(overlay: HTMLElement | null): void {
  if (overlay === null) return;
  const line = document.createElement("p");
  line.className = "loading-line";
  line.setAttribute("role", "status");
  line.textContent = "The graphics device was lost. Waiting for the browser " +
    "to give it back: this can take two minutes.";
  overlay.appendChild(line);
}

/**
 * urlCfgParse for the page. main.ts gets it from this chunk, so it can only
 * parse once composePagePorts, above, has added the menu's cvars to the ?cfg.
 * allowlist.
 */
export function engineParseURL(params: URLSearchParams): URLCfgConfig {
  return urlCfgParse(params);
}

/**
 * Starts the engine. main.ts has parsed the URL and waited for the intro
 * page; this loads the paks, starts the host and the frame loop.
 */
export async function engineStart(
  {
    choice,
    urlCfg,
    urlParams,
    base,
    basedir,
    id1dir,
    argv,
  }: EngineStartArgs,
): Promise<void> {
  // Time since navigation (module download and parse) is this mark's start
  perfMark("engine-start");
  parms.argv = argv;
  parms.argc = parms.argv.length;
  comSetContent(choice.content);
  comInitArgv(parms.argv);

  // a lost WebGPU device reloaded the page: what it carries on with
  const resume = glReadLossResume();
  const resumesGame = resume !== null && resume.kind !== "none";
  if (resumesGame) hostSkipContinueOffer();
  glContextLossOnLeave(lossLeave);

  // ?cfg.<cvar>= settings (transient, never saved) run once quake.rc and the
  // saved config have finished.
  if (urlCfg.cvars.length > 0) {
    hostSetConfigDoneCallback(() => {
      for (const [name, value] of urlCfg.cvars) {
        cvarSetTransient(name, value);
        conPrintf('Link set %s "%s" (not saved)\n', name, value);
      }
    });
  }

  sysSetPageContent(base ?? "id1", comGameDirArgs(parms.argv));
  saveSetContent(basedir);
  netSetOfficialServers(OFFICIAL_SERVERS);

  // The local server runs in a Worker, which loads its code meanwhile
  const serverWorker = serverWorkerStart(
    urlCfg.agent === null ? undefined : agentServerWorkerCreate,
  );

  // index.html's <progress>. Each pak reports its own fraction, 0 to 1.
  const loadingProgress = document.getElementById("loading-progress");
  const loadingOverlay = document.getElementById("loading");

  const setProgress = (value: number) => {
    if (loadingProgress instanceof HTMLProgressElement) {
      loadingProgress.value = value;
    }
  };

  // The player's own paks (id1's pak0.pak and pak1.pak, mission packs,
  // rerelease), copied into this browser's storage from the Game data
  // panel, load in place of the URL the game would fetch: the site serves
  // no pak of id's (see src/platform/browser/userdata.ts)
  // With the server in its Worker, the page needs a stored pak's sounds,
  // models and maps only while a level loads
  comSetOnDemandBlobs(typeof serverWorker !== "string");
  await udMountPaks(cdAudioSetStoredTracks);
  perfMark("paks-start");

  // Icaro's own files, below every game's (a missing one only warns)
  await comAddEnginePak(COM_ENGINE_PAK_URL);

  // Load id1's pak0.pak, then pak1.pak (registered) and so on if present.
  // LibreQuake (?base=librequake) has no paks, only loose files.
  sysPrintf("Loading pak files...\n");
  const pakCount = await comAddPakSequence(
    id1dir + "/pak0.pak",
    setProgress,
  );
  if (pakCount > 0) {
    sysPrintf(pakCount + " pak file(s) loaded\n");
  } else {
    if (base === "icaro") {
      sysPrintf(
        "Warning: Icaro's base pak (" + id1dir + "/pak0.pak) did not load\n",
      );
    } else if (base !== "librequake") {
      sysPrintf(
        "Warning: id's pak0.pak is not in this browser - add it in " +
          "Options, Game data\n",
      );
    }
  }

  // common.c COM_InitFilesystem: the mission pack's or -game directory
  // after id1, so its progs.dat, gfx.wad and maps are found first. Taken
  // from the arguments, not Quake's flags: -quoth sets the hipnotic flag but
  // mounts only quoth. A directory needs no pak0.pak (Quakespasm-Spiked
  // comAddGameDirectory), but HTTP has no directory listing, so it must
  // answer a pak0.pak, its listing of loose files or a progs.dat: a mistyped
  // name doesn't quietly play id1 (Ironwail stops on a missing directory
  // too).
  const gameDirs = [];
  for (const dir of comGameDirArgs(parms.argv)) {
    const path = basedir + "/" + dir;
    if (
      await comAddGameDirectory(path, setProgress) === 0 &&
      await comGameDirPathExists(path) === false
    ) {
      sysError(
        path + " not found. The game directory " + dir +
          " needs a pak0.pak, a progs.dat or maps there.",
      );
    }
    gameDirs.push(path);
  }

  // what the launcher fetched and this launch didn't use (another base)
  pakDropPrefetched();
  perfMeasure("paks", "paks-start");
  const chosen = choice.choose();
  const game = pageGame(chosen);

  // Where a loose file in no pak is asked for: the game directories, then
  // id1's (each mounted with its loose files above its paks, as listed by
  // the web server), then static/ where this port has always kept custom
  // maps, below every pak
  const looseDirs = [...gameDirs, id1dir].map((dir) => dir + "/");
  if (id1dir !== "static") looseDirs.push("static/");
  comSetLooseFileBasePaths(looseDirs);

  // CD tracks play from music/trackNN.<ext> (QuakeSpasm/Ironwail
  // BGM_PlayCDtrack), looked up in the game directory first, then in
  // id1's (static/, or static/rerelease/id1)
  const musicDirs = [...gameDirs, id1dir];
  cdAudioSetTrackURLProvider((track) => cdAudioTrackURLs(track, musicDirs));

  // its CSQC precaches models the server's lists don't name
  if (comLoadCsprogs() !== null) await comKeepModels();

  // The Worker mounts what this page did.
  const mounts: SWMount[] = [
    { kind: "engine", url: COM_ENGINE_PAK_URL },
    { kind: "sequence", url: id1dir + "/pak0.pak" },
  ];
  for (const path of gameDirs) mounts.push({ kind: "gamedir", path });
  if (typeof serverWorker !== "string") {
    serverWorker.install({
      baseURL: location.href,
      basedir,
      argv: parms.argv,
      game: game.manifest.name,
      mounts,
      paks: comFetchedPaks(),
      userPaks: comUserPaks(),
      userFiles: comUserFiles(),
      looseDirs,
    });
    // the harness steps and probes it (?agent)
    if (urlCfg.agent !== null) agentServerLink(serverWorker);
  }

  const { browserRenderer, clhost } = composePage(chosen);
  // composePage passed in the page's server, which a Worker leaves empty
  if (typeof serverWorker !== "string") {
    browserRenderer.renderer.session.setDebugServer(serverWorker.debugView);
  }

  // `game <dir>` reloads the page (host/commands/game_switch.ts hostGameF).
  hostSetGameSwitcher((dirs) => {
    location.assign(urlCfgGameSwitchSearch(location.search, base, dirs));
  });

  // the reloaded page may have to wait for the browser to give WebGL2 back
  if (
    resume !== null &&
    await glAwaitWebGL2(() => engineWaitingNotice(loadingOverlay)) === false
  ) {
    sysError("The browser won't give the page WebGL2 yet.");
  }
  perfMark("host-init-start");
  // A new player's name: the value the cvar registers with, so a stored or
  // saved one replaces it, and the config then keeps it. The dev harness
  // (?agent) keeps "player"
  if (urlCfg.agent === null) cl_name.string = playerNameRandom();
  await hostInit(parms, game, clhost);
  // a host's mark stays until its room is back (loss_resume.ts)
  if (resume?.kind !== "host") glDropLossResume();
  if (typeof serverWorker !== "string") serverWorker.afterHostInit();
  else serverWorkerPrintNotStarted(serverWorker);
  // quake.rc ends in startdemos. As with C's +map, a player's ?map= link starts
  // no demo, whose level a slow device would load first
  const roomId = urlParams.get("room");
  const gameServer = urlParams.get("connect");
  const linkJoins = roomId !== null || gameServer !== null;
  const playerMap = urlCfg.agent === null && linkJoins === false ?
    urlCfg.map :
    null;
  if (playerMap !== null || resumesGame) cls.demonum = -1;
  perfMeasure("host-init", "host-init-start");
  udInit({
    addCommand: cmdAddCommand,
    conPrintf,
    addText: cbufAddText,
    menuOpen: () => keyState.keyDest === key_menu,
    saveConfig: () => {
      // what hostWriteConfiguration keeps (host/startup.ts)
      const text = keyWriteBindings() + cvarWriteVariables();
      storageSetSetting(hostConfigKey(), text);
      return text;
    },
    invalidateSave: (slot) => hostServerCmds.invalidateSave(slot),
  });
  csqcFontSetBackend(fontCanvasBackend); // CSQC's loadfont

  // Remove loading overlay
  if (loadingOverlay) {
    loadingOverlay.remove();
  }

  const gameClient = gameClientState.client;
  if (gameClient !== null) await gameClient.loadPics(engineLoadPNGPic);

  // Check URL parameters for auto-join
  const autoJoin = (): void => {
    // this page's own room, whose address it has
    if (resume?.kind === "host") {
      lossHostAgain(resume);
      return;
    }
    if (!roomId) {
      if (gameServer !== null) joinGameServer(gameServer);
      return;
    }
    // Through ?server= or the default lobby. netLobbyServer checks the lobby
    // and netLobbyJoinURL the room code, so a crafted link can't end the
    // quoted argument and run commands.
    const connectUrl = netLobbyJoinURL(netLobbyServer(), roomId);
    if (connectUrl !== null) {
      sysPrintf("Auto-joining room: %s\n", roomId);
      cbufAddText('connect "' + connectUrl + '"\n');
    } else {
      sysPrintf(
        "Not auto-joining: not a room code, or ?server= is not a ws:// or wss:// lobby address\n",
      );
    }
  };

  // ?connect=: urlCfgGameServer's address can't end the quoted argument either
  const joinGameServer = (raw: string): void => {
    const server = urlCfgGameServer(
      raw,
      location.hostname,
      OFFICIAL_SERVERS.map((official) => official.address),
    );
    if (server !== null) {
      cbufAddText('connect "' + server + '"\n');
    } else {
      netFailConnect("Unknown server in this link", false, true);
    }
  };

  // A room on a newer build: offered after the failed connect has set the menu
  rtcLobbySetReloadOffer((url) =>
    setTimeout(() =>
      scrModalMessage(
        "This room runs a newer Icaro.\nReload the page to join it?",
        (yes) => {
          if (yes === true) location.replace(url);
        },
      )
    )
  );

  // A link's own lobby is asked about first; until a yes, netLobbyServer
  // refuses it, to the menus too
  const linkLobby = netUnconfirmedLobby();
  if (linkLobby === null) {
    autoJoin();
  } else {
    scrModalMessage(urlCfgLobbyPrompt(linkLobby), (yes) => {
      if (yes !== true) {
        conPrintf("Not using the link's lobby; reload to be asked again\n");
        return;
      }
      netAcceptLobby(linkLobby);
      autoJoin();
    });
  }

  // Initialize WebXR (creates rig, offers VR session — must be after hostInit)
  xrInit(browserRenderer.scene);

  window.icaro = agentAPI();
  a11yStart();
  if (urlCfg.agent !== null) agentAttach(urlCfg.agent);
  if (resume !== null) {
    conPrintf(
      "The graphics device was lost: now drawing with WebGL2.\n" +
        "Options, Video changes it back.\n",
    );
  }
  if (resume?.kind === "single") {
    cbufAddText(glResumeCommands(resume));
  } else if (resume?.kind !== "host" && urlCfg.map !== null && !linkJoins) {
    // agentNewGame attaches the agent API, and a game an agent drives neither
    // autosaves nor pauses when the page is hidden: a player's link starts
    // its map from the console instead
    if (playerMap !== null) {
      cbufAddText(
        urlCfgMapCommands(playerMap, urlCfg.skill, urlCfg.listen !== null),
      );
    } else {
      agentNewGame(urlCfg.map, urlCfg.skill, urlCfg.listen !== null)
        .catch((e) => console.error(e));
    }
  }

  // Expose for debugging
  window.Cbuf_AddText = cbufAddText;
  window.cls = cls;
  window.cl = cl;
  window.localServer = localServer;
  window.localServerLink = localServerLink;
  window.scene = browserRenderer.scene;
  Object.defineProperty(window, "camera", {
    get: () => browserRenderer.camera,
  });
  Object.defineProperty(window, "renderer", {
    get: () => vidState.renderer,
  });

  const quakeRc = comFindFile("quake.rc");
  let startMapPending = engineStartMapWanted(
    base,
    location.search,
    quakeRc !== null ? quakeRc.pathId : BASE_PATH_ID,
  );
  // as the menu's New Game does; ?listen= keeps the game's mode, as with ?map=
  const startMapCommands =
    (urlCfg.listen === null ? "maxplayers 1\ndeathmatch 0\ncoop 0\n" : "") +
    "map " + comFirstMap() + "\n";

  let oldtime = performance.now() / 1000;

  // The browser's frame loop (agent lockstep runs its own tics, and its
  // callers get their errors). vidStartFrameLoop
  // drives it from renderer.setAnimationLoop (requestAnimationFrame, which
  // Three.js swaps for the XR session's during WebXR) or, with vid_vsync 0,
  // from an uncapped loop (src/platform/browser/vsync.ts). While a room's
  // host tab is hidden, or its animation frames stall,
  // src/platform/browser/host_hidden.ts runs the same function from a Worker's
  // ticks, so all of them share one clock.
  // timestamp is in ms; returns false when it ran no frame. host_guard.ts
  // keeps a throw from ending any of them.
  const guardedHostFrame = hostGuardCreate();
  const frame = function (timestamp: number) {
    const newtime = timestamp / 1000;
    const time = newtime - oldtime;
    // A frame's timestamp can be older than the last hidden tick, and a
    // switch between the vsync loops can hand over one a little older than
    // the last frame. Not false: the uncapped loop carries on.
    if (time < 0) return true;
    oldtime = newtime;

    // Before the lockstep check: the menu is mirrored while an agent drives
    a11yFrame(timestamp);

    // In lockstep the agent runs the frames
    // (apps/headless/agent/observe.ts agentStep)
    if (agentLockstep()) return false;

    const ran = guardedHostFrame(time);
    // after a frame, so quake.rc and the saved config have run
    if (startMapPending && ran !== false) {
      const step = engineStartMapStep();
      if (step === "start") cbufAddText(startMapCommands);
      startMapPending = step === "wait";
    }
    return ran;
  };
  const loopFrame = hostHiddenInit(frame);
  vidStartFrameLoop(
    engineRenderer(),
    loopFrame,
    () => vidUncappedInterval(host_maxfps.value, cls.timedemo === true),
  );
}
