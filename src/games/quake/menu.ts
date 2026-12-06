// Ported from: WinQuake/menu.c, WinQuake/menu.h -- menu system
// The Levels and Mods menus are Ironwail's (Quake/menu.c, 3fa96fe): see LEVELS
// AND MODS MENUS.

import { URL_SAFE } from "../../platform/trust.ts";
import { Cbuf_AddText } from "../../core/cmd.ts";
import { Storage_GetSetting } from "../../platform/storage_port.ts";
import {
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_Exists,
} from "../../core/cmd.ts";
import { Con_Printf, Con_ToggleConsole_f } from "../../core/console.ts";
import {
  K_BACKSPACE,
  K_DEL,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_RIGHTARROW,
  K_UPARROW,
  key_console,
  Key_Event,
  key_game,
  Key_KeynumToString,
  key_menu,
  Key_ModalActive,
  Key_SetBinding,
  Key_SetModalYes,
  keybindings,
} from "../../core/keys.ts";
import { cl_alwaysrun, cl_forwardspeed } from "../../core/client/cl_input.ts";
import {
  cl_color,
  cl_name,
  CL_NextDemo,
  lookspring,
  lookstrafe,
  m_pitch,
  sensitivity,
} from "../../core/client/cl_main.ts";
import { bgmvolume, volume } from "../../core/client/sound.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_Reset,
  Cvar_SetValue,
  type cvar_t,
  Cvar_VariableValue,
} from "../../core/cvar.ts";
import {
  advancedPages,
  M_CvarItem_Format,
  M_CvarItem_Fraction,
  M_CvarItem_FromFraction,
  M_CvarItem_IsSlider,
  M_CvarItem_Step,
  M_CvarWhen_Applies,
  type MenuCvarItem,
} from "./menu_cvars.ts";
import {
  SCR_BeginLoadingPlaque,
  SCR_CenterPrint,
  SCR_DrawYesNo,
  SCR_EndLoadingPlaque,
  SCR_ModalMessage,
  SCR_ModalYesNoAt,
  SCR_YesNoHit,
} from "../../core/client/gl_screen.ts";
import { v_gamma } from "../../core/client/view.ts";
import { GL_LINEAR } from "../../core/gl_texfilter.ts";
import { coop, skill, sv, svs, teamplay } from "../../core/server/server.ts";
import {
  INPUT_RegisterPort,
  Touch_ExitFullscreen,
  Touch_MenuShown,
  Turnstile_Cancel,
} from "../../platform/input_port.ts";
import {
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_SetCanvasScale,
} from "../../core/client/gl_draw.ts";
import { SAVEGAME_COMMENT_LENGTH } from "./quakedef.ts";
import {
  COM_FileExists,
  COM_FindFile,
  COM_ListGameDirs,
  COM_ListMaps,
} from "../../core/pak.ts";
import {
  Host_ClientMapName,
  Host_GameName,
  Host_GameSwitchRefusal,
} from "../../core/host_cmd.ts";
import {
  M_List_CenterCursor,
  M_List_Char,
  M_List_ClearSearch,
  M_List_GetScrollbar,
  M_List_KeepSearchVisible,
  M_List_Key,
  M_List_New,
  M_List_Scroll,
  M_List_SelectNextActive,
  m_list_thumb,
  M_List_Update,
  M_List_UseScrollbar,
  M_Ticker_Init,
  M_Ticker_Key,
  M_Ticker_Update,
  type menulist_t,
  type menuticker_t,
} from "./menu_list.ts";
import { Sys_PageURL } from "../../platform/sys.ts";
import { NET_RegisterPort } from "../../platform/net_framing.ts";
import { Room_ExitRuleValues } from "./room_rules.ts";
import { gl_texfilter } from "../../core/gl_texfilter_state.ts";
import { key_state } from "../../core/key_state.ts";
import { M_RegisterMenuCalls, menu_calls, menu_state } from "./menu_state.ts";
import { scr_state, scr_viewsize } from "../../core/client/scr_state.ts";
import { cl, cls } from "../../core/client/client.ts";
import { host_timing } from "../../core/host_state.ts";
import { qc_services } from "./qc_services.ts";
import { com_args_state } from "../../core/com_args_state.ts";
import type { ClientPic } from "../../core/game_module.ts";
import type { net_room_t } from "../../core/net/net_main.ts";

// MENU STATES

export const m_none = 0;
export const m_main = 1;
export const m_singleplayer = 2;
export const m_load = 3;
export const m_save = 4;
export const m_multiplayer = 5;
export const m_setup = 6;
export const m_net = 7;
export const m_options = 8;
export const m_video = 9;
export const m_keys = 10;
export const m_help = 11;
export const m_quit = 12;
export const m_serialconfig = 13;
export const m_modemconfig = 14;
export const m_lanconfig = 15;
export const m_gameoptions = 16;
export const m_search = 17;
export const m_slist = 18;
export const m_credits = 19;
export const m_touch = 20;
export const m_advanced = 21; // web-only: the Advanced page list
export const m_advpage = 22; // web-only: one Advanced page
export const m_maps = 23; // Ironwail's Levels menu
export const m_mods = 24; // Ironwail's Mods menu

/** A value of menu_state.m_state. */
export type m_state_t =
  | typeof m_none
  | typeof m_main
  | typeof m_singleplayer
  | typeof m_load
  | typeof m_save
  | typeof m_multiplayer
  | typeof m_setup
  | typeof m_net
  | typeof m_options
  | typeof m_video
  | typeof m_keys
  | typeof m_help
  | typeof m_quit
  | typeof m_serialconfig
  | typeof m_modemconfig
  | typeof m_lanconfig
  | typeof m_gameoptions
  | typeof m_search
  | typeof m_slist
  | typeof m_credits
  | typeof m_touch
  | typeof m_advanced
  | typeof m_advpage
  | typeof m_maps
  | typeof m_mods;

let m_recursiveDraw = false;

let m_return_state: m_state_t = m_none;
let m_return_onerror = false;
let m_return_reason = "";

let m_save_demonum = 0;

// LAN CONFIG MENU (Join Game)

// The lobby comes from qc_services.NET_LobbyServer (the page's ?server= parameter, or the
// transport's default), which is null when ?server= is not a valid address.
const M_BAD_LOBBY_REASON = "?server= refused";

/** A lobby room in the Join Game list (M_ValidRooms) */
interface MenuRoom {
  id: string;
  name: string;
  map: string;
  playerCount: number;
  maxPlayers: number;
  transport?: string;
}

// Room list state
let slist_rooms: MenuRoom[] = [];
let slist_cursor = 0;
let slist_fetching = false;
let slist_error = "";
// Bumped by each fetch; a reply from an older fetch is dropped, so a slow
// early reply can't replace a newer list or end "Searching..." early.
let slist_generation = 0;
// Web addition: a room code typed in Join Game, joined instead of the list's
// selection when it isn't empty
let slist_code = "";
const SLIST_CODE_MAX = 8; // browser-hosted rooms' codes; lobby rooms' have 6

/**
 * Fetch room list from the lobby (WebTransport or WebSocket)
 */
async function M_FetchRooms() {
  const generation = ++slist_generation;
  slist_fetching = true;
  slist_error = "";
  slist_rooms = [];

  // Check that the browser has a remote transport before attempting
  if (
    qc_services.NET_MultiplayerAvailable === null ||
    qc_services.NET_MultiplayerAvailable() === false
  ) {
    slist_fetching = false;
    alert(
      "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
    );
    M_Menu_Main_f();
    return;
  }

  let reply = null;
  let error = null;

  try {
    if (
      qc_services.NET_QueryRooms === null ||
      qc_services.NET_LobbyServer === null
    ) {
      throw new Error("Multiplayer not available");
    }

    const serverUrl = qc_services.NET_LobbyServer();
    if (serverUrl === null) {
      throw new Error(M_BAD_LOBBY_REASON);
    }

    reply = await qc_services.NET_QueryRooms(serverUrl);
  } catch (e) {
    error = e;
  }

  // A newer fetch has started: its reply decides the list.
  if (generation !== slist_generation) return;

  if (error !== null) {
    slist_error = (error instanceof Error && error.message) ?
      error.message :
      "Failed to fetch rooms";
    Con_Printf("Room fetch error: %s\n", slist_error);
  } else {
    slist_rooms = M_ValidRooms(reply);
  }

  // The list may be shorter than the one the cursor was on.
  if (slist_cursor >= slist_rooms.length) {
    slist_cursor = Math.max(0, slist_rooms.length - 1);
  }
  slist_fetching = false;
}

// Keep the room entries M_LanConfig_Draw and Join can use; the lobby reply is
// parsed JSON, so anything else (null, a string, a missing field) is skipped.
function M_ValidRooms(reply: unknown): MenuRoom[] {
  const valid: MenuRoom[] = [];
  if (Array.isArray(reply) === false) return valid;

  for (const room of reply) {
    if (room === null || typeof room !== "object") continue;
    if (typeof room.id !== "string" || typeof room.map !== "string") continue;
    if (room.transport === "rtc") {
      // A room hosted in a browser (lobby/lobby_rtc.ts) counts
      // "players" and names its "hostName"
      if (
        Number.isFinite(room.players) === false ||
        Number.isFinite(room.maxPlayers) === false
      ) continue;
      valid.push({
        id: room.id,
        map: room.map,
        playerCount: room.players,
        maxPlayers: room.maxPlayers,
        name: typeof room.hostName === "string" ? room.hostName : "",
        transport: "rtc",
      });
      continue;
    }

    if (
      Number.isFinite(room.playerCount) === false ||
      Number.isFinite(room.maxPlayers) === false
    ) continue;
    valid.push(room);
  }

  return valid;
}

// GAME OPTIONS MENU (New Game)

let gameoptions_cursor = 0;
// Web addition: the last two rows, Host on and Listed
const gameoptions_cursor_table = [
  40,
  56,
  64,
  72,
  80,
  88,
  96,
  112,
  120,
  136,
  144,
];
const NUM_GAMEOPTIONS = 11;
// Web addition: Start Game hosts the room in this browser over WebRTC
// (src/platform/browser/net_rtclobby.ts) instead of on the lobby server, listed
// or private
let m_host_in_browser = false;
// Host on takes the page's default (NET_DefaultHostInBrowser) the first time
// Start Game opens, then keeps the player's choice
let m_host_default_pending = true;
let m_host_public = false;
const M_HOST_HERE_REASON = "Hosting here needs a WebSocket lobby";

let maxplayers = 4;
let startepisode = 0;

// Start Game's room request (web only). Enter is ignored while one is in
// flight, and a reply is acted on only if its token is still current and the
// player is still on this menu: leaving the menu bumps the token.
let m_createroom_pending = false;
let m_createroom_token = 0;
let startlevel = 0;

// Level data (menu.c levels[]): the shareware Episode 1, then registered
const levels = [
  { name: "start", description: "Entrance" }, // 0

  { name: "e1m1", description: "Slipgate Complex" }, // 1
  { name: "e1m2", description: "Castle of the Damned" },
  { name: "e1m3", description: "The Necropolis" },
  { name: "e1m4", description: "The Grisly Grotto" },
  { name: "e1m5", description: "Gloom Keep" },
  { name: "e1m6", description: "The Door To Chthon" },
  { name: "e1m7", description: "The House of Chthon" },
  { name: "e1m8", description: "Ziggurat Vertigo" },

  // Registered id1 levels (menu.c levels[]), offered when registered
  { name: "e2m1", description: "The Installation" }, // 9
  { name: "e2m2", description: "Ogre Citadel" },
  { name: "e2m3", description: "Crypt of Decay" },
  { name: "e2m4", description: "The Ebon Fortress" },
  { name: "e2m5", description: "The Wizard's Manse" },
  { name: "e2m6", description: "The Dismal Oubliette" },
  { name: "e2m7", description: "Underearth" },

  { name: "e3m1", description: "Termination Central" }, // 16
  { name: "e3m2", description: "The Vaults of Zin" },
  { name: "e3m3", description: "The Tomb of Terror" },
  { name: "e3m4", description: "Satan's Dark Delight" },
  { name: "e3m5", description: "Wind Tunnels" },
  { name: "e3m6", description: "Chambers of Torment" },
  { name: "e3m7", description: "The Haunted Halls" },

  { name: "e4m1", description: "The Sewage System" }, // 23
  { name: "e4m2", description: "The Tower of Despair" },
  { name: "e4m3", description: "The Elder God Shrine" },
  { name: "e4m4", description: "The Palace of Hate" },
  { name: "e4m5", description: "Hell's Atrium" },
  { name: "e4m6", description: "The Pain Maze" },
  { name: "e4m7", description: "Azure Agony" },
  { name: "e4m8", description: "The Nameless City" },

  { name: "end", description: "Shub-Niggurath's Pit" }, // 31

  { name: "dm1", description: "Place of Two Deaths" }, // 32
  { name: "dm2", description: "Claustrophobopolis" },
  { name: "dm3", description: "The Abandoned Base" },
  { name: "dm4", description: "The Bad Place" },
  { name: "dm5", description: "The Cistern" },
  { name: "dm6", description: "The Dark Zone" },
];

const episodes = [
  { description: "Welcome to Quake", firstLevel: 0, levels: 1 },
  { description: "Doomed Dimension", firstLevel: 1, levels: 8 },

  // registered only (menu.c episodes[]); see M_NumEpisodes
  { description: "Realm of Black Magic", firstLevel: 9, levels: 7 },
  { description: "Netherworld", firstLevel: 16, levels: 7 },
  { description: "The Elder World", firstLevel: 23, levels: 8 },
  { description: "Final Level", firstLevel: 31, levels: 1 },
  { description: "id1 Deathmatch", firstLevel: 32, levels: 6 },
];

// The episodes before these are in the shareware pak
const SHAREWARE_EPISODES = 2;

//MED 01/06/97 added hipnotic levels
const hipnoticlevels = [
  { name: "start", description: "Command HQ" }, // 0

  { name: "hip1m1", description: "The Pumping Station" }, // 1
  { name: "hip1m2", description: "Storage Facility" },
  { name: "hip1m3", description: "The Lost Mine" },
  { name: "hip1m4", description: "Research Facility" },
  { name: "hip1m5", description: "Military Complex" },

  { name: "hip2m1", description: "Ancient Realms" }, // 6
  { name: "hip2m2", description: "The Black Cathedral" },
  { name: "hip2m3", description: "The Catacombs" },
  { name: "hip2m4", description: "The Crypt" },
  { name: "hip2m5", description: "Mortum's Keep" },
  { name: "hip2m6", description: "The Gremlin's Domain" },

  { name: "hip3m1", description: "Tur Torment" }, // 12
  { name: "hip3m2", description: "Pandemonium" },
  { name: "hip3m3", description: "Limbo" },
  { name: "hip3m4", description: "The Gauntlet" },

  { name: "hipend", description: "Armagon's Lair" }, // 16

  { name: "hipdm1", description: "The Edge of Oblivion" }, // 17
];

//PGM 01/07/97 added rogue levels
//PGM 03/02/97 added dmatch level
const roguelevels = [
  { name: "start", description: "Split Decision" },
  { name: "r1m1", description: "Deviant's Domain" },
  { name: "r1m2", description: "Dread Portal" },
  { name: "r1m3", description: "Judgement Call" },
  { name: "r1m4", description: "Cave of Death" },
  { name: "r1m5", description: "Towers of Wrath" },
  { name: "r1m6", description: "Temple of Pain" },
  { name: "r1m7", description: "Tomb of the Overlord" },
  { name: "r2m1", description: "Tempus Fugit" },
  { name: "r2m2", description: "Elemental Fury I" },
  { name: "r2m3", description: "Elemental Fury II" },
  { name: "r2m4", description: "Curse of Osiris" },
  { name: "r2m5", description: "Wizard's Keep" },
  { name: "r2m6", description: "Blood Sacrifice" },
  { name: "r2m7", description: "Last Bastion" },
  { name: "r2m8", description: "Source of Evil" },
  { name: "ctf1", description: "Division of Change" },
];

//MED 01/06/97  added hipnotic episodes
const hipnoticepisodes = [
  { description: "Scourge of Armagon", firstLevel: 0, levels: 1 },
  { description: "Fortress of the Dead", firstLevel: 1, levels: 5 },
  { description: "Dominion of Darkness", firstLevel: 6, levels: 6 },
  { description: "The Rift", firstLevel: 12, levels: 4 },
  { description: "Final Level", firstLevel: 16, levels: 1 },
  { description: "Deathmatch Arena", firstLevel: 17, levels: 1 },
];

//PGM 01/07/97 added rogue episodes
//PGM 03/02/97 added dmatch episode
const rogueepisodes = [
  { description: "Introduction", firstLevel: 0, levels: 1 },
  { description: "Hell's Fortress", firstLevel: 1, levels: 7 },
  { description: "Corridors of Time", firstLevel: 8, levels: 8 },
  { description: "Deathmatch Arena", firstLevel: 16, levels: 1 },
];

// LibreQuake's levels. An Icaro addition: no reference port has this table.
// The game options menu offers it when LibreQuake is the mounted data (the
// id1 table's e1m1 and the rest don't exist there). Titles are the maps'
// worldspawn "message" keys, from LibreQuake v0.09-beta. The stub maps
// without a title or monsters (lq_e1m6, lq_e2m1, lq_e2m6, lq_e2m7, lq_e3m5,
// lq_e3m7, lq_e4m2, lq_e4m6 to lq_e4m8 and lq_end) are left out.
const LQ_EPISODES = [
  {
    description: "Start",
    levels: [["start", "Episode Select"]],
  },
  {
    description: "Episode 0",
    levels: [
      ["lq_e0m1", "Baseless Base Banter"],
      ["lq_e0m2", "Cruel Cave Conundrum"],
      ["lq_e0m3", "Mountainous Mining Menace"],
      ["lq_e0m4", "Feint-free funtime"],
      ["lq_e0m5", "Adequate Aquatic Adventure"],
      ["lq_e0m6", "Great Greek Grinder"],
      ["lq_e0m7", "Beyond Baneful Boundaries"],
      ["lq_e0m8", "Satan's Smelly Spawn"],
    ],
  },
  {
    description: "Episode 1",
    levels: [
      ["lq_e1m1", "Rats Behind Bars"],
      ["lq_e1m2", "The Feudal Anomaly"],
      ["lq_e1m3", "Rogue's Passage"],
      ["lq_e1m4", "Dismal Shores"],
      ["lq_e1m5", "Gloomliths"],
      ["lq_e1m7", "Raging Core"],
      ["lq_e1m8", "That's my Ex, Calibur!"],
    ],
  },
  {
    description: "Episode 2",
    levels: [
      ["lq_e2m2", "Dirge of the Depths"],
      ["lq_e2m3", "Corpse army"],
      ["lq_e2m4", "Earth's Reclaiming"],
      ["lq_e2m5", "Meeting of The Parasites"],
    ],
  },
  {
    description: "Episode 3",
    levels: [
      ["lq_e3m1", "Rampant Reactor Rage"],
      ["lq_e3m2", "Ghastly Greek Gorge"],
      ["lq_e3m3", "Deep Myst"],
      ["lq_e3m4", "Hounds of The Depths"],
      ["lq_e3m6", "Holy Bloated Corpse"],
    ],
  },
  {
    description: "Episode 4",
    levels: [
      ["lq_e4m1", "Damnation Station"],
      ["lq_e4m3", "Will of the Machine"],
      ["lq_e4m4", "Steel Forest"],
      ["lq_e4m5", "Copper Citadel"],
    ],
  },
  {
    description: "LibreQuake Deathmatch",
    levels: [
      ["lqdm1", "Solstice"],
      ["lqdm2", "Torture Pit"],
      ["lqdm3", "Hyperborea"],
      ["lqdm4", "Psychofuge"],
      ["lqdm5", "Transport Tubes"],
      ["lqdm6", "Ghost Quarter"],
      ["lqdm7", "Boomstick Basement"],
      ["lqdm8", "Alichar Sector"],
      ["lqdm9", "The Outlands"],
      ["lqdm10", "Lucifer's Gambit"],
      ["lqdm11", "The Wicked Night"],
      ["lqdm12", "Javelin"],
      ["lqdm13", "Death Provides No Return"],
    ],
  },
];

/** A level of the game options menu (menu.c level_t) */
interface MenuLevel {
  name: string;
  description: string;
}

/** An episode of the game options menu (menu.c episode_t) */
interface MenuEpisode {
  description: string;
  firstLevel: number;
  levels: number;
}

// The levels and episodes (in the shapes of levels[] and episodes[]) of the
// LibreQuake that is mounted, or null while it is not. Maps in its paks are
// checked by name, so the lite release (the start map and episode 0) offers
// only those. The deathmatch maps are loose files that the search path can't
// list, so they are offered with the full release, which is the one that has
// lq_e1m1. Both answers are kept until the game options menu opens again
// (M_Menu_GameOptions_f), since the menu draws ask every frame and
// COM_FileExists walks every pak's directory.
let m_lq: { levels: MenuLevel[]; episodes: MenuEpisode[] } | null = null;
let m_lq_checked = false;

/** Makes M_LibreQuake look again: the mounted data may have changed. */
function M_LibreQuake_Recheck() {
  m_lq_checked = false;
}

function M_LibreQuake() {
  if (m_lq_checked) return m_lq;
  m_lq_checked = true;
  m_lq = null;
  if (COM_FileExists("maps/lq_e0m1.bsp") < 0) return null;

  const full = COM_FileExists("maps/lq_e1m1.bsp") >= 0;
  const lqlevels: MenuLevel[] = [];
  const lqepisodes: MenuEpisode[] = [];
  for (const group of LQ_EPISODES) {
    const firstLevel = lqlevels.length;
    for (const [name, description] of group.levels) {
      const there = name.startsWith("lqdm") ?
        full :
        COM_FileExists("maps/" + name + ".bsp") >= 0;
      if (there) lqlevels.push({ name: name, description: description });
    }
    const count = lqlevels.length - firstLevel;
    if (count > 0) {
      lqepisodes.push({
        description: group.description,
        firstLevel: firstLevel,
        levels: count,
      });
    }
  }
  m_lq = { levels: lqlevels, episodes: lqepisodes };
  return m_lq;
}

// M_GameEpisodes / M_StartLevel
//
// The episode list for the running game (menu.c picks hipnotic, then rogue,
// then id1 at each use; Icaro adds LibreQuake before id1), and the level the
// game options menu points at.
function M_GameEpisodes() {
  if (com_args_state.hipnotic) return hipnoticepisodes;
  if (com_args_state.rogue) return rogueepisodes;
  const lq = M_LibreQuake();
  if (lq !== null) return lq.episodes;
  return episodes;
}

export function M_StartLevel() {
  const lq = com_args_state.hipnotic || com_args_state.rogue ?
    null :
    M_LibreQuake();
  const list = com_args_state.hipnotic ?
    hipnoticlevels :
    com_args_state.rogue ?
    roguelevels :
    lq !== null ?
    lq.levels :
    levels;
  return list[M_GameEpisodes()[startepisode].firstLevel + startlevel];
}

/**
 * menu.c M_NetStart_Change: 6 for hipnotic, 4 for rogue, 7 when registered
 * and 2 for shareware.
 */
export function M_NumEpisodes() {
  if (com_args_state.hipnotic || com_args_state.rogue) {
    return M_GameEpisodes().length;
  }
  if (M_LibreQuake() !== null) return M_GameEpisodes().length;
  return com_args_state.registered !== null &&
      com_args_state.registered.value !== 0 ?
    episodes.length :
    SHAREWARE_EPISODES;
}

// CONNECTION ERROR HANDLING

/**
 * Called when a connection attempt fails.
 * If m_return_onerror is set, returns to the saved menu state with error message.
 * Otherwise falls back to the Multiplayer menu (e.g., for URL-based joins).
 */
export function M_ConnectionError(reason: string) {
  m_return_reason = reason || "Connection failed";

  if (m_return_onerror) {
    // Return to the menu we came from
    menu_state.m_state = m_return_state;
    m_return_onerror = false;
  } else {
    // Fall back to Multiplayer menu (for URL-based joins that bypass menu)
    menu_state.m_state = m_multiplayer;
  }
}

/**
 * A connection was accepted: a later failure, such as a console `connect`,
 * no longer returns to the menu Join came from. The C clears
 * m_return_onerror in _Datagram_Connect (net_dgrm.c) once the server
 * accepts; the port calls this from the WebTransport driver's equivalent.
 */
export function M_ClearReturnOnError() {
  m_return_onerror = false;
}

NET_RegisterPort({
  clearReturnOnError: M_ClearReturnOnError,
  connectionError: M_ConnectionError,
  openMainMenu: M_Menu_Main_f,
});

INPUT_RegisterPort({
  mMouseButton: M_MouseButton,
  mMousemove: M_Mousemove,
  mTouchInput: M_TouchInput,
});

/**
 * Check if we should return to menu on connection error.
 */
export function M_ShouldReturnOnError() {
  return m_return_onerror;
}

// EXTERNAL REFERENCES

// The virtual screen the menus are laid out on (the UI canvas)
const _vid = {
  get width() {
    return Draw_GetVirtualWidth();
  },
  get height() {
    return Draw_GetVirtualHeight();
  },
};

// Ironwail (gl_screen.c) menu scale, in physical pixels per 320x200 pixel.
// Deviation: Ironwail defaults it to 1; 0 here keeps the automatic UI
// scale, as scr_sbarscale and scr_conscale do (gl_screen.ts).
export const scr_menuscale = {
  name: "scr_menuscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Ironwail GL_SetCanvas( CANVAS_MENU ): CLAMP( 1, scr_menuscale, the most
 * that fits 320x200 ), for Draw_SetCanvasScale. 0 is the automatic scale.
 *
 * Deviation (web-only, docs/mobile-roadmap.md B3): while the menu takes
 * taps (Touch_MenuShown), the automatic scale is the most that fits rather
 * than the whole-number UI scale. A 740x360 phone at DPR 2 gets 3.6
 * instead of 3, so menu rows are a fifth taller under the finger.
 */
function M_MenuCanvasScale() {
  const touchFit = !(scr_menuscale.value > 0);
  if (touchFit && !Touch_MenuShown()) {
    return 0;
  }

  // scale 1: the virtual screen is the physical one
  Draw_SetCanvasScale(1);
  const max = Math.min(
    Draw_GetVirtualWidth() / 320,
    Draw_GetVirtualHeight() / 200,
  );
  Draw_SetCanvasScale(0);

  const s = touchFit ? max : scr_menuscale.value;
  return s < 1 ? 1 : (s > max ? max : s);
}
function getKeyDest() {
  return key_state.key_dest;
}

function setKeyDest(val: number) {
  key_state.key_dest = val;
}

// DRAWING HELPERS

/** Draws one solid graphics character */
function M_DrawCharacter(cx: number, line: number, num: number) {
  qc_services.Draw_Character(
    cx + ((_vid.width - 320) >> 1),
    line + ((_vid.height - 200) >> 1),
    num,
  );
}

function M_Print(cx: number, cy: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    M_DrawCharacter(cx, cy, str.charCodeAt(i) + 128);
    cx += 8;
  }
}

function M_PrintWhite(cx: number, cy: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    M_DrawCharacter(cx, cy, str.charCodeAt(i));
    cx += 8;
  }
}

function M_DrawTransPic(x: number, y: number, pic: ClientPic) {
  if (pic) {
    qc_services.Draw_TransPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

function M_DrawSubPic(
  x: number,
  y: number,
  pic: ClientPic,
  srcY: number,
  srcH: number,
) {
  if (pic) {
    qc_services.Draw_SubPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      srcY,
      srcH,
    );
  }
}

function M_DrawPic(x: number, y: number, pic: ClientPic) {
  if (pic) {
    qc_services.Draw_Pic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

function M_DrawTransPicTranslate(x: number, y: number, pic: ClientPic) {
  if (pic != null) {
    qc_services.Draw_TransPicTranslate(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      translationTable,
    );
  }
}

function M_DrawTextBox(x: number, y: number, width: number, lines: number) {
  let cx, cy, n;
  let p;

  // draw left side
  cx = x;
  cy = y;
  p = qc_services.Draw_CachePic("gfx/box_tl.lmp");
  M_DrawTransPic(cx, cy, p);
  p = qc_services.Draw_CachePic("gfx/box_ml.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    M_DrawTransPic(cx, cy, p);
  }

  p = qc_services.Draw_CachePic("gfx/box_bl.lmp");
  M_DrawTransPic(cx, cy + 8, p);

  // draw middle
  cx += 8;
  while (width > 0) {
    cy = y;
    p = qc_services.Draw_CachePic("gfx/box_tm.lmp");
    M_DrawTransPic(cx, cy, p);
    p = qc_services.Draw_CachePic("gfx/box_mm.lmp");
    for (n = 0; n < lines; n++) {
      cy += 8;
      if (n === 1) {
        p = qc_services.Draw_CachePic("gfx/box_mm2.lmp");
      }
      M_DrawTransPic(cx, cy, p);
    }

    p = qc_services.Draw_CachePic("gfx/box_bm.lmp");
    M_DrawTransPic(cx, cy + 8, p);
    width -= 2;
    cx += 16;
  }

  // draw right side
  cy = y;
  p = qc_services.Draw_CachePic("gfx/box_tr.lmp");
  M_DrawTransPic(cx, cy, p);
  p = qc_services.Draw_CachePic("gfx/box_mr.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    M_DrawTransPic(cx, cy, p);
  }

  p = qc_services.Draw_CachePic("gfx/box_br.lmp");
  M_DrawTransPic(cx, cy + 8, p);
}

// TRANSLATION TABLE (for player color)

const TOP_RANGE = 16;
const BOTTOM_RANGE = 96;

const identityTable = new Uint8Array(256);
const translationTable = new Uint8Array(256);

function M_BuildTranslationTable(top: number, bottom: number) {
  for (let j = 0; j < 256; j++) {
    identityTable[j] = j;
  }

  translationTable.set(identityTable);

  if (top < 128) {
    for (let j = 0; j < 16; j++) {
      translationTable[TOP_RANGE + j] = identityTable[top + j];
    }
  } else {
    for (let j = 0; j < 16; j++) {
      translationTable[TOP_RANGE + j] = identityTable[top + 15 - j];
    }
  }

  if (bottom < 128) {
    for (let j = 0; j < 16; j++) {
      translationTable[BOTTOM_RANGE + j] = identityTable[bottom + j];
    }
  } else {
    for (let j = 0; j < 16; j++) {
      translationTable[BOTTOM_RANGE + j] = identityTable[bottom + 15 - j];
    }
  }
}

export function M_ToggleMenu_f() {
  menu_state.m_entersound = true;

  if (getKeyDest() === key_menu) {
    if (menu_state.m_state !== m_main) {
      M_Menu_Main_f();
      return;
    }

    setKeyDest(key_game);
    menu_state.m_state = m_none;
    return;
  }

  if (getKeyDest() === key_console) {
    Con_ToggleConsole_f();
  } else {
    M_Menu_Main_f();
  }
}

// MAIN MENU

let m_main_cursor = 0;
// Ironwail's order, with Mods between Options and Help
const MAIN_ITEMS = 6;
// mainmenu.lmp's rows above the Mods row, in pixels
const MAIN_SPLIT = 60;
// Not in C: a Launcher row below Quit, where the app registers menu_launcher
// (platform/browser/userdata.ts: the browser and desktop app, not the headless
// host or a dedicated server), so the rows above keep their places
const LAUNCHER_COMMAND = "menu_launcher";

// The main menu's rows below Continue
function M_Main_Count() {
  return Cmd_Exists(LAUNCHER_COMMAND) ? MAIN_ITEMS + 1 : MAIN_ITEMS;
}
// Whether the content has the two rows Ironwail adds (M_CheckMods)
let m_main_modsgfx = false;

/** The Continue row's picture, in Icaro's engine pak */
export const M_CONTINUE_PIC = "icaro/menu/continue.png";
// decoded by the app (engine_start.ts); null without the engine pak
let m_continue_pic: ClientPic = null;

/** Not in C: sets the picture of the main menu's Continue row. */
export function M_SetContinuePic(pic: ClientPic): void {
  m_continue_pic = pic;
}
let m_singleplayer_mapsgfx = false;

/**
 * Ironwail M_CheckCustomGfx, without its hashes of id's pictures: whether
 * path comes from the pak of the picture it extends, or a later one.
 *
 * Deviation: Ironwail hides the Mods or Maps row when it doesn't (ironwail.pak
 * supplies them); here the row stays, as text.
 */
function M_CheckCustomGfx(path: string, basepath: string) {
  const custom = COM_FindFile(path);
  if (custom === null) return false;
  const base = COM_FindFile(basepath);
  return base === null || custom.path_id >= base.path_id;
}

// Check if we're currently playing (not watching demos)
function M_InGame() {
  // ca_connected = 2 in client.ts
  // Don't show Continue during demo playback - only when actually playing
  if (cls.demoplayback) {
    return false;
  }

  return sv.active || cls.state === 2;
}

export function M_Menu_Main_f() {
  if (getKeyDest() !== key_menu) {
    m_save_demonum = cls.demonum;
    cls.demonum = -1;
  }

  setKeyDest(key_menu);
  menu_state.m_state = m_main;
  menu_state.m_entersound = true;
  m_main_modsgfx = M_CheckCustomGfx("gfx/menumods.lmp", "gfx/mainmenu.lmp");
}

// mainmenu.lmp with the Mods row in the middle (Ironwail M_Main_Draw)
function M_Main_DrawRows(y: number, mainPic: ClientPic) {
  if (mainPic !== null) M_DrawSubPic(72, y, mainPic, 0, MAIN_SPLIT);
  if (m_main_modsgfx) {
    M_DrawTransPic(
      72,
      y + MAIN_SPLIT,
      qc_services.Draw_CachePic("gfx/menumods.lmp"),
    );
  } else {
    M_Print(74, y + MAIN_SPLIT + 6, "MODS");
  }
  // a short strip (no PAK pictures) has no rows below the split
  if (mainPic !== null && mainPic.height > MAIN_SPLIT) {
    M_DrawSubPic(
      72,
      y + MAIN_SPLIT + 20,
      mainPic,
      MAIN_SPLIT,
      mainPic.height - MAIN_SPLIT,
    );
  }
}

function M_Main_Draw() {
  const inGame = M_InGame();

  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/ttl_main.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  // menu.c M_Main_Draw draws gfx/mainmenu.lmp. The port adds a Continue row
  // above it while in a game. Only that row comes from Icaro's engine pak
  // (M_CONTINUE_PIC, 21 px of Icaro's own plain lettering, since neither id1
  // nor LibreQuake has a Continue graphic), as text without it; the five C
  // rows always come from the game's data, whose fourth row reads HELP,
  // because it opens M_Menu_Help_f. Ironwail's Mods row splits them after the
  // third.
  const mainPic = qc_services.Draw_CachePic("gfx/mainmenu.lmp");

  if (inGame) {
    if (m_continue_pic !== null) {
      M_DrawSubPic(72, 32, m_continue_pic, 0, 21);
    } else {
      M_Print(74, 32 + 6, "CONTINUE");
    }
    M_Main_DrawRows(52, mainPic);
  } else {
    M_Main_DrawRows(32, mainPic);
  }

  if (Cmd_Exists(LAUNCHER_COMMAND)) {
    M_Print(74, (inGame ? 52 : 32) + MAIN_ITEMS * 20 + 6, "LAUNCHER");
  }

  const f = Math.floor(host_timing.host_time * 10) % 6;
  M_DrawTransPic(
    54,
    32 + m_main_cursor * 20,
    qc_services.Draw_CachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

function M_Main_Key(key: number) {
  const inGame = M_InGame();
  const itemCount = M_Main_Count() + (inGame ? 1 : 0);

  switch (key) {
    case K_ESCAPE:
      setKeyDest(key_game);
      menu_state.m_state = m_none;
      cls.demonum = m_save_demonum;
      if (cls.demonum !== -1 && !cls.demoplayback && cls.state !== 2) { // ca_connected
        CL_NextDemo();
      }
      break;

    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (++m_main_cursor >= itemCount) {
        m_main_cursor = 0;
      }
      break;

    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (--m_main_cursor < 0) {
        m_main_cursor = itemCount - 1;
      }
      break;

    case K_ENTER: {
      menu_state.m_entersound = true;

      // Adjust cursor for menu action - if in-game, cursor 0 is Continue
      const actionCursor = inGame ? m_main_cursor - 1 : m_main_cursor;

      if (inGame && m_main_cursor === 0) {
        // Continue - return to game
        setKeyDest(key_game);
        menu_state.m_state = m_none;
        break;
      }

      switch (actionCursor) {
        case 0:
          M_Menu_SinglePlayer_f();
          break;
        case 1:
          M_Menu_MultiPlayer_f();
          break;
        case 2:
          M_Menu_Options_f();
          break;
        case 3:
          M_Menu_Mods_f();
          break;
        case 4:
          M_Menu_Help_f();
          break;
        case 5:
          // Exit fullscreen when entering quit menu
          Touch_ExitFullscreen();
          M_Menu_Quit_f();
          break;
        case 6:
          // a game in progress is asked about first, as Quit does
          if (inGame) {
            M_Menu_Quit_f();
            m_quit_launcher = true;
          } else {
            Cbuf_AddText(LAUNCHER_COMMAND + "\n");
          }
          break;
      }

      break;
    }
  }
}

// SINGLE PLAYER MENU

let m_singleplayer_cursor = 0;
const SINGLEPLAYER_ITEMS = 4; // Ironwail: the fourth is Maps

function M_Menu_SinglePlayer_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_singleplayer;
  menu_state.m_entersound = true;
  m_singleplayer_mapsgfx = M_CheckCustomGfx(
    "gfx/sp_maps.lmp",
    "gfx/sp_menu.lmp",
  );
}

function M_SinglePlayer_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/ttl_sgl.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);
  M_DrawTransPic(72, 32, qc_services.Draw_CachePic("gfx/sp_menu.lmp"));
  if (m_singleplayer_mapsgfx) {
    M_DrawTransPic(72, 92, qc_services.Draw_CachePic("gfx/sp_maps.lmp"));
  } else {
    M_Print(74, 98, "MAPS");
  }

  const f = Math.floor(host_timing.host_time * 10) % 6;
  M_DrawTransPic(
    54,
    32 + m_singleplayer_cursor * 20,
    qc_services.Draw_CachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

// when the last yes/no prompt (SCR_ModalMessage, the quit menu) opened,
// for M_TouchInput and M_Quit_Touch
let m_modal_time = 0;
const MODAL_TOUCH_DELAY = 0.5; // seconds

function M_SinglePlayer_NewGame() {
  setKeyDest(key_game);
  qc_services.IN_RequestPointerLock();
  if (sv.active) {
    Cbuf_AddText("disconnect\n");
  }
  Cbuf_AddText("maxplayers 1\n");
  Cbuf_AddText("map start\n");
}

function M_SinglePlayer_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Main_f();
      break;

    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (++m_singleplayer_cursor >= SINGLEPLAYER_ITEMS) {
        m_singleplayer_cursor = 0;
      }
      break;

    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (--m_singleplayer_cursor < 0) {
        m_singleplayer_cursor = SINGLEPLAYER_ITEMS - 1;
      }
      break;

    case K_ENTER:
      menu_state.m_entersound = true;

      switch (m_singleplayer_cursor) {
        case 0:
          if (sv.active) {
            m_modal_time = host_timing.realtime;
            SCR_ModalMessage(
              "Are you sure you want to\nstart a new game?\n",
              function (yes) {
                if (yes) {
                  M_SinglePlayer_NewGame();
                }
              },
            );
            break;
          }

          M_SinglePlayer_NewGame();
          break;
        case 1:
          M_Menu_Load_f();
          break;
        case 2:
          M_Menu_Save_f();
          break;
        case 3:
          M_Menu_Maps_f();
          break;
      }

      break;
  }
}

// LOAD/SAVE MENU

let load_cursor = 0;
const MAX_SAVEGAMES = 12;
const SAVE_STORAGE_PREFIX = "quake_save_";

const m_filenames: string[] = [];
const loadable: boolean[] = [];
for (let i = 0; i < MAX_SAVEGAMES; i++) {
  m_filenames[i] = "--- UNUSED SLOT ---";
  loadable[i] = false;
}

function M_ScanSaves() {
  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    m_filenames[i] = "--- UNUSED SLOT ---";
    loadable[i] = false;
  }

  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    const saveData = Storage_GetSetting(SAVE_STORAGE_PREFIX + "s" + i);
    if (saveData === null) continue;

    const lines = saveData.split("\n", 2);
    if (lines.length < 2) continue;

    m_filenames[i] = lines[1].substring(0, SAVEGAME_COMMENT_LENGTH).replace(
      /_/g,
      " ",
    );
    loadable[i] = true;
  }
}

function M_Menu_Load_f() {
  menu_state.m_entersound = true;
  menu_state.m_state = m_load;
  setKeyDest(key_menu);
  M_ScanSaves();
}

function M_Menu_Save_f() {
  if (!sv.active) {
    return;
  }
  if (cl.intermission) {
    return;
  }
  if (svs.maxclients !== 1) {
    return;
  }

  menu_state.m_entersound = true;
  menu_state.m_state = m_save;
  setKeyDest(key_menu);
  M_ScanSaves();
}

function M_Load_Draw() {
  const p = qc_services.Draw_CachePic("gfx/p_load.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    M_Print(16, 32 + 8 * i, m_filenames[i]);
  }

  // line cursor
  M_DrawCharacter(
    8,
    32 + load_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Save_Draw() {
  const p = qc_services.Draw_CachePic("gfx/p_save.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    M_Print(16, 32 + 8 * i, m_filenames[i]);
  }

  M_DrawCharacter(
    8,
    32 + load_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Load_Key(k: number) {
  switch (k) {
    case K_ESCAPE:
      M_Menu_SinglePlayer_f();
      break;
    case K_ENTER:
      qc_services.S_LocalSound("misc/menu2.wav");
      if (!loadable[load_cursor]) {
        return;
      }
      menu_state.m_state = m_none;
      setKeyDest(key_game);
      qc_services.IN_RequestPointerLock();
      SCR_BeginLoadingPlaque();
      Cbuf_AddText("load s" + load_cursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      load_cursor--;
      if (load_cursor < 0) {
        load_cursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      load_cursor++;
      if (load_cursor >= MAX_SAVEGAMES) {
        load_cursor = 0;
      }
      break;
  }
}

function M_Save_Key(k: number) {
  switch (k) {
    case K_ESCAPE:
      M_Menu_SinglePlayer_f();
      break;
    case K_ENTER:
      menu_state.m_state = m_none;
      setKeyDest(key_game);
      Cbuf_AddText("save s" + load_cursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      load_cursor--;
      if (load_cursor < 0) {
        load_cursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      load_cursor++;
      if (load_cursor >= MAX_SAVEGAMES) {
        load_cursor = 0;
      }
      break;
  }
}

// MULTIPLAYER MENU

let m_multiplayer_cursor = 0;
const MULTIPLAYER_ITEMS = 3;

function M_Menu_MultiPlayer_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_multiplayer;
  menu_state.m_entersound = true;
  m_return_reason = "";
}

function M_MultiPlayer_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_multi.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);
  M_DrawTransPic(72, 32, qc_services.Draw_CachePic("gfx/mp_menu.lmp"));

  const f = Math.floor(host_timing.host_time * 10) % 6;
  M_DrawTransPic(
    54,
    32 + m_multiplayer_cursor * 20,
    qc_services.Draw_CachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );

  // Error message from connection attempt
  if (m_return_reason) {
    M_PrintWhite(72, 97, m_return_reason);
  }
}

function M_MultiPlayer_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Main_f();
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (++m_multiplayer_cursor >= MULTIPLAYER_ITEMS) {
        m_multiplayer_cursor = 0;
      }
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      if (--m_multiplayer_cursor < 0) {
        m_multiplayer_cursor = MULTIPLAYER_ITEMS - 1;
      }
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      switch (m_multiplayer_cursor) {
        case 0:
          // Join Game -> LAN Config (room list)
          M_Menu_LanConfig_f();
          break;
        case 1:
          // New Game -> Game Options
          M_Menu_GameOptions_f();
          break;
        case 2:
          M_Menu_Setup_f();
          break;
      }

      break;
  }
}

// LAN CONFIG MENU (Join Game via WebTransport or WebSocket)

function M_Menu_LanConfig_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_lanconfig;
  menu_state.m_entersound = true;

  slist_cursor = 0;
  slist_code = "";
  m_return_onerror = false;
  m_return_reason = "";

  // Fetch room list
  M_FetchRooms();
}

function M_LanConfig_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_multi.lmp");
  const basex = (320 - (p ? p.width : 0)) / 2;
  M_DrawPic(basex, 4, p);

  M_Print(basex, 32, "Join Game");

  if (slist_fetching) {
    M_Print(basex, 52, "Searching for games...");
  } else if (slist_error) {
    M_Print(basex, 52, "Error: " + slist_error.substring(0, 30));
    M_Print(basex, 68, "Press SPACE to retry");
  } else if (slist_rooms.length === 0) {
    M_Print(basex, 52, "No games found");
    M_Print(basex, 68, "Press SPACE to refresh");
  } else {
    // Draw room list
    const maxVisible = 8;
    const startIdx = Math.max(0, slist_cursor - maxVisible + 1);

    for (
      let i = 0;
      i < maxVisible && (startIdx + i) < slist_rooms.length;
      i++
    ) {
      const room = slist_rooms[startIdx + i];
      const y = 52 + i * 12;

      // Room name and map
      const info = room.map + " (" + room.playerCount + "/" + room.maxPlayers +
        ")";
      M_Print(basex, y, info);

      // Room ID
      M_PrintWhite(basex + 180, y, room.id);
    }

    // Draw cursor
    const cursorY = 52 + (slist_cursor - startIdx) * 12;
    M_DrawCharacter(
      basex - 8,
      cursorY,
      12 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }

  // Web addition: join by code
  M_Print(basex, 152, "Room code:");
  M_PrintWhite(basex + 88, 152, slist_code);
  if (slist_code.length < SLIST_CODE_MAX) {
    M_DrawCharacter(
      basex + 88 + slist_code.length * 8,
      152,
      10 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }

  // Error message from connection attempt
  if (m_return_reason) {
    M_PrintWhite(basex, 170, m_return_reason);
  }
}

function M_LanConfig_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_MultiPlayer_f();
      break;

    case K_UPARROW:
      if (slist_rooms.length > 0) {
        qc_services.S_LocalSound("misc/menu1.wav");
        slist_cursor--;
        if (slist_cursor < 0) {
          slist_cursor = slist_rooms.length - 1;
        }
      }

      break;

    case K_DOWNARROW:
      if (slist_rooms.length > 0) {
        qc_services.S_LocalSound("misc/menu1.wav");
        slist_cursor++;
        if (slist_cursor >= slist_rooms.length) {
          slist_cursor = 0;
        }
      }

      break;

    case K_ENTER:
      if (slist_code.length > 0) {
        M_LanConfig_JoinCode();
        break;
      }

      M_LanConfig_JoinSelected();
      break;

    case K_BACKSPACE:
      if (slist_code.length > 0) {
        slist_code = slist_code.substring(0, slist_code.length - 1);
      }
      break;

    case 32: // SPACE - refresh
      M_FetchRooms();
      break;

    default:
      // Web addition: letters and digits type a room code
      if (
        slist_code.length < SLIST_CODE_MAX &&
        /^[0-9A-Za-z]$/.test(String.fromCharCode(key))
      ) {
        slist_code += String.fromCharCode(key).toUpperCase();
      }
      break;
  }
}

function M_LanConfig_JoinSelected() {
  if (slist_rooms.length === 0 || slist_cursor >= slist_rooms.length) return;

  const room = slist_rooms[slist_cursor];

  // Don't allow joining full rooms
  if (room.playerCount >= room.maxPlayers) {
    qc_services.S_LocalSound("misc/menu2.wav");
    m_return_reason = "Room is full (" + room.playerCount + "/" +
      room.maxPlayers + " players)";
    return;
  }

  M_LanConfig_Join(room.id);
}

// Web addition: lobby rooms have 6-character codes and rooms hosted in
// browsers 8 (lobby/lobby_rtc.ts)
function M_LanConfig_JoinCode() {
  if (slist_code.length !== 6 && slist_code.length !== 8) {
    qc_services.S_LocalSound("misc/menu2.wav");
    m_return_reason = "A room code has 6 or 8 characters";
    return;
  }

  M_LanConfig_Join(slist_code);
}

function M_LanConfig_Join(roomId: string) {
  // Always join through the lobby using room ID.
  // This avoids connecting to stale room-port data from an old room list.
  // NET_LobbyJoinURL checks the lobby and encodes the id, so neither
  // can end the quoted connect argument. A browser-hosted room's code
  // becomes an rtc: address for the WebRTC driver.
  const connectUrl = qc_services.NET_LobbyServer !== null &&
      qc_services.NET_LobbyJoinURL !== null ?
    qc_services.NET_LobbyJoinURL(qc_services.NET_LobbyServer(), roomId) :
    null;
  if (connectUrl === null) {
    qc_services.S_LocalSound("misc/menu2.wav");
    m_return_reason = M_BAD_LOBBY_REASON;
    return;
  }

  // Join selected room
  menu_state.m_entersound = true;

  // Update browser URL so user can share it
  history.replaceState(null, "", Sys_PageURL(roomId));

  // Set up error return
  m_return_state = menu_state.m_state;
  m_return_onerror = true;

  // Close menu and connect
  setKeyDest(key_game);
  menu_state.m_state = m_none;
  Cbuf_AddText('connect "' + connectUrl + '"\n');
}

// GAME OPTIONS MENU (New Game / Host)

function M_Menu_GameOptions_f() {
  M_CancelCreateRoom();
  M_LibreQuake_Recheck();
  // so may the episode list: keep the selection inside it
  const gameEpisodes = M_GameEpisodes();
  if (startepisode >= gameEpisodes.length) {
    startepisode = 0;
    startlevel = 0;
  } else if (startlevel >= gameEpisodes[startepisode].levels) {
    startlevel = 0;
  }
  m_return_reason = "";
  setKeyDest(key_menu);
  menu_state.m_state = m_gameoptions;
  menu_state.m_entersound = true;

  if (maxplayers === 0) {
    maxplayers = svs.maxclients;
  }
  if (maxplayers < 2) {
    maxplayers = svs.maxclientslimit;
  }

  if (
    m_host_default_pending === true &&
    qc_services.NET_DefaultHostInBrowser !== null
  ) {
    m_host_default_pending = false;
    m_host_in_browser = qc_services.NET_DefaultHostInBrowser();
  }
}

// Start Game sends Game Type, Teamplay, Skill, Frag Limit and Time Limit in
// the room request (M_GameOptions_Key sets these cvars before "map" in C);
// the lobby clamps them and the room process applies them before its map
// spawns.
function M_GameOptions_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_multi.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  // Begin game button
  M_DrawTextBox(152, 32, 10, 1);
  M_Print(160, 40, "begin game");

  // Max players
  M_Print(0, 56, "      Max players");
  M_Print(160, 56, String(maxplayers));

  // Game type
  M_Print(0, 64, "        Game Type");
  if (coop.value) {
    M_Print(160, 64, "Cooperative");
  } else {
    M_Print(160, 64, "Deathmatch");
  }

  // Teamplay
  M_Print(0, 72, "         Teamplay");
  let teamplayMsg;
  switch (Math.floor(teamplay.value)) {
    case 1:
      teamplayMsg = "No Friendly Fire";
      break;
    case 2:
      teamplayMsg = "Friendly Fire";
      break;
    default:
      teamplayMsg = "Off";
      break;
  }

  if (com_args_state.rogue) {
    switch (Math.floor(teamplay.value)) {
      case 3:
        teamplayMsg = "Tag";
        break;
      case 4:
        teamplayMsg = "Capture the Flag";
        break;
      case 5:
        teamplayMsg = "One Flag CTF";
        break;
      case 6:
        teamplayMsg = "Three Team CTF";
        break;
    }
  }

  M_Print(160, 72, teamplayMsg);

  // Skill
  M_Print(0, 80, "            Skill");
  let skillMsg;
  if (skill.value === 0) {
    skillMsg = "Easy difficulty";
  } else if (skill.value === 1) {
    skillMsg = "Normal difficulty";
  } else if (skill.value === 2) {
    skillMsg = "Hard difficulty";
  } else {
    skillMsg = "Nightmare difficulty";
  }
  M_Print(160, 80, skillMsg);

  // Frag limit and time limit. The engine reads these cvars only here;
  // QuakeC reads them with cvar(). Like Game Type, Teamplay and Skill, they
  // set the local cvars: the room request carries only map and maxplayers.
  const fraglimit = Cvar_VariableValue("fraglimit");
  M_Print(0, 88, "       Frag Limit");
  if (fraglimit === 0) {
    M_Print(160, 88, "none");
  } else {
    M_Print(160, 88, Math.trunc(fraglimit) + " frags");
  }

  const timelimit = Cvar_VariableValue("timelimit");
  M_Print(0, 96, "       Time Limit");
  if (timelimit === 0) {
    M_Print(160, 96, "none");
  } else {
    M_Print(160, 96, Math.trunc(timelimit) + " minutes");
  }

  // Episode
  M_Print(0, 112, "         Episode");
  M_Print(160, 112, M_GameEpisodes()[startepisode].description);

  // Level
  M_Print(0, 120, "           Level");
  const level = M_StartLevel();
  M_Print(160, 120, level.description);
  M_Print(160, 128, level.name);

  // Web addition: where the room runs, and whether the lobby lists it
  M_Print(0, 136, "          Host on");
  M_Print(160, 136, m_host_in_browser ? "This browser" : "Lobby server");
  M_Print(0, 144, "           Listed");
  if (m_host_in_browser) {
    M_Print(160, 144, m_host_public ? "Public" : "Private (code)");
  } else {
    M_Print(160, 144, "Public");
  }

  // Start Game's room request: progress, or why it failed
  if (m_createroom_pending === true) {
    M_PrintWhite(0, 160, "Creating room...");
  } else if (m_return_reason) {
    M_PrintWhite(0, 160, m_return_reason.substring(0, 40));
  } else if (m_host_in_browser) {
    // Web addition: a hidden tab slows or stops the room (host_hidden.ts)
    M_Print(0, 160, "Keep this tab in front and the screen on");
    M_Print(0, 168, "while you host, or the game stalls.");
  }

  // Cursor
  M_DrawCharacter(
    144,
    gameoptions_cursor_table[gameoptions_cursor],
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_NetStart_Change(dir: number) {
  switch (gameoptions_cursor) {
    case 1: // Max players
      // menu.c also shows a "see techinfo.txt" box when the cap is hit.
      // It points at command-line parms the browser has no way to pass,
      // so it is left out.
      maxplayers += dir;
      if (maxplayers > svs.maxclientslimit) {
        maxplayers = svs.maxclientslimit;
      }
      if (maxplayers < 2) {
        maxplayers = 2;
      }
      break;

    case 2: // Game type (coop/deathmatch)
      Cvar_SetValue("coop", coop.value ? 0 : 1);
      break;

    case 3: { // Teamplay
      const count = com_args_state.rogue ? 6 : 2;

      Cvar_SetValue("teamplay", teamplay.value + dir);
      if (teamplay.value > count) {
        Cvar_SetValue("teamplay", 0);
      } else if (teamplay.value < 0) {
        Cvar_SetValue("teamplay", count);
      }
      break;
    }

    case 4: // Skill
      Cvar_SetValue("skill", skill.value + dir);
      if (skill.value > 3) {
        Cvar_SetValue("skill", 0);
      }
      if (skill.value < 0) {
        Cvar_SetValue("skill", 3);
      }
      break;

    case 5: // Frag limit
      Cvar_SetValue("fraglimit", Cvar_VariableValue("fraglimit") + dir * 10);
      if (Cvar_VariableValue("fraglimit") > 100) {
        Cvar_SetValue("fraglimit", 0);
      }
      if (Cvar_VariableValue("fraglimit") < 0) {
        Cvar_SetValue("fraglimit", 100);
      }
      break;

    case 6: // Time limit
      Cvar_SetValue("timelimit", Cvar_VariableValue("timelimit") + dir * 5);
      if (Cvar_VariableValue("timelimit") > 60) {
        Cvar_SetValue("timelimit", 0);
      }
      if (Cvar_VariableValue("timelimit") < 0) {
        Cvar_SetValue("timelimit", 60);
      }
      break;

    case 7: { // Episode
      startepisode += dir;

      const numEpisodes = M_NumEpisodes();
      if (startepisode < 0) {
        startepisode = numEpisodes - 1;
      }
      if (startepisode >= numEpisodes) {
        startepisode = 0;
      }

      startlevel = 0;
      break;
    }

    case 8: { // Level
      startlevel += dir;
      const count = M_GameEpisodes()[startepisode].levels;
      if (startlevel < 0) {
        startlevel = count - 1;
      }
      if (startlevel >= count) {
        startlevel = 0;
      }
      break;
    }

    case 9: // Web addition: Host on
      if (m_host_in_browser === false && M_CanHostInBrowser() === false) {
        m_return_reason = M_HOST_HERE_REASON;
        break;
      }

      m_host_in_browser = !m_host_in_browser;
      m_return_reason = "";
      break;

    case 10: // Web addition: Listed (rooms on the lobby server always are)
      if (m_host_in_browser) {
        m_host_public = !m_host_public;
      }
      break;
  }
}

function M_CanHostInBrowser() {
  return qc_services.NET_CanHostInBrowser !== null &&
    qc_services.NET_HostRoom !== null &&
    qc_services.NET_CanHostInBrowser() === true;
}

// The room options Start Game sends, from the menu's cvars
function M_GameOptionValues() {
  return {
    coop: coop.value ? 1 : 0,
    teamplay: Math.trunc(teamplay.value),
    skill: Math.trunc(skill.value),
    fraglimit: Math.trunc(Cvar_VariableValue("fraglimit")),
    timelimit: Math.trunc(Cvar_VariableValue("timelimit")),
  };
}

/** net_rtclobby.ts rejects a host with an Error that may be cancelled */
interface HostRoomError extends Error {
  cancelled?: boolean;
}

/**
 * Web addition: Start Game with Host on "This browser". Starts a listen server
 * as menu.c's begin game does, with listen 1 and the room's exit rules
 * (room_rules.ts) before the map, then registers the room with the lobby once
 * the map is up (src/platform/browser/net_rtclobby.ts), which resets the exit
 * rules when the
 * room ends.
 */
function M_HostInBrowser(mapName: string) {
  if (M_CanHostInBrowser() === false) {
    m_return_reason = M_HOST_HERE_REASON;
    return;
  }

  m_return_reason = "";
  const options = M_GameOptionValues();
  const rules = Room_ExitRuleValues(options);
  const spawnCount = svs.spawncount;

  if (sv.active) {
    Cbuf_AddText("disconnect\n");
  }

  Cbuf_AddText("maxplayers " + maxplayers + "\n");
  Cbuf_AddText("listen 1\n");
  Cbuf_AddText("noexit " + rules.noexit + "\n");
  Cbuf_AddText("samelevel " + rules.samelevel + "\n");

  SCR_BeginLoadingPlaque();

  Cbuf_AddText("map " + mapName + "\n");

  setKeyDest(key_game);
  menu_state.m_state = m_none;

  // M_CanHostInBrowser checked NET_HostRoom above
  qc_services.NET_HostRoom!(
    {
      map: mapName,
      hostName: cl_name.string,
      public: m_host_public,
      options,
    },
    spawnCount,
    true,
  ).then((reply) => {
    const room = reply as net_room_t & { id: string; public?: boolean };
    Con_Printf(
      "Room code: %s (%s)\n",
      room.id,
      room.public === true ? "listed" : "private",
    );
    SCR_CenterPrint("Room code: " + room.id);
    // The address to share
    history.replaceState(null, "", Sys_PageURL(room.id));
  }).catch((e: HostRoomError) => {
    // A newer Start Game, or the game ending first, isn't a failure
    if (e instanceof Error && e.cancelled === true) return;
    Con_Printf(
      "Hosting failed: %s\n",
      e instanceof Error ? e.message : String(e),
    );
  });
}

/**
 * Drop a Start Game room request in flight, so its reply is ignored. The lobby
 * still creates the room; it is reaped when it stays empty. A Turnstile widget
 * the request is waiting on is removed.
 */
function M_CancelCreateRoom() {
  if (m_createroom_pending === false) {
    return;
  }

  m_createroom_pending = false;
  m_createroom_token++;
  Turnstile_Cancel();
  SCR_EndLoadingPlaque();
}

// True when the reply for token should still be acted on.
function M_CreateRoomCurrent(token: number) {
  return m_createroom_pending === true && token === m_createroom_token &&
    menu_state.m_state === m_gameoptions && getKeyDest() !== key_game;
}

// A reply that came after the player left the menu by a path that didn't
// cancel the request (the console, another menu command): release Enter.
function M_CreateRoomStale(token: number) {
  if (token === m_createroom_token) {
    m_createroom_pending = false;
    SCR_EndLoadingPlaque();
  }
}

function M_CreateRoomFailed(reason: string) {
  Con_Printf("Failed to create room: " + reason + "\n");
  m_createroom_pending = false;
  m_return_reason = reason;
  // No map is coming to take the plaque down, and it hides the menu
  SCR_EndLoadingPlaque();
  // A lobby that only lists rooms hosted in browsers refuses with this
  // (lobby/worker/src/lobby_core.js): choose the way that works there
  if (reason.includes("can't start rooms") && M_CanHostInBrowser()) {
    m_host_in_browser = true;
    // Lobby server rooms are listed, as the Listed row said
    m_host_public = true;
    m_return_reason = "Press begin to host in this browser";
  }
}

function M_GameOptions_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_CancelCreateRoom();
      M_Menu_MultiPlayer_f();
      break;

    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      gameoptions_cursor--;
      if (gameoptions_cursor < 0) {
        gameoptions_cursor = NUM_GAMEOPTIONS - 1;
      }
      break;

    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      gameoptions_cursor++;
      if (gameoptions_cursor >= NUM_GAMEOPTIONS) {
        gameoptions_cursor = 0;
      }
      break;

    case K_LEFTARROW:
      if (gameoptions_cursor === 0) {
        break;
      }
      qc_services.S_LocalSound("misc/menu3.wav");
      M_NetStart_Change(-1);
      break;

    case K_RIGHTARROW:
      if (gameoptions_cursor === 0) {
        break;
      }
      qc_services.S_LocalSound("misc/menu3.wav");
      M_NetStart_Change(1);
      break;

    case K_ENTER:
      // A room request is already in flight: a second Enter would
      // create a second room.
      if (gameoptions_cursor === 0 && m_createroom_pending === true) {
        break;
      }
      qc_services.S_LocalSound("misc/menu2.wav");
      if (gameoptions_cursor === 0) {
        // Begin game - create room on server first
        const mapName = M_StartLevel().name;

        if (m_host_in_browser === true) {
          M_HostInBrowser(mapName);
          return;
        }

        // Create room on the lobby server and connect as client
        if (qc_services.NET_CreateRoom !== null) {
          // Check that the browser has a remote transport before attempting
          if (
            qc_services.NET_MultiplayerAvailable === null ||
            qc_services.NET_MultiplayerAvailable() === false
          ) {
            alert(
              "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
            );
            M_Menu_Main_f();
            return;
          }

          const serverUrl = qc_services.NET_LobbyServer !== null ?
            qc_services.NET_LobbyServer() :
            null;
          if (serverUrl === null) {
            m_return_reason = M_BAD_LOBBY_REASON;
            return;
          }

          m_return_reason = "";
          m_createroom_pending = true;
          const token = ++m_createroom_token;

          SCR_BeginLoadingPlaque();

          qc_services.NET_CreateRoom(serverUrl, {
            map: mapName,
            maxPlayers: maxplayers,
            hostName: cl_name.string,
            options: M_GameOptionValues(),
          }).then((reply) => {
            const room = reply as net_room_t | null | undefined;
            if (M_CreateRoomCurrent(token) === false) {
              // The player left Start Game; don't pull them into the room.
              Con_Printf("Ignoring room created after Start Game was left\n");
              M_CreateRoomStale(token);
              return;
            }

            if (
              room == null || typeof room.id !== "string" ||
              room.id.length === 0
            ) {
              M_CreateRoomFailed("Invalid room response from server");
              return;
            }

            // Connect to the room server on its own port
            // (WebTransport), through the lobby's proxy path for it
            // (WebSocket), or through the lobby by room id.
            // NET_RoomURL encodes the id and checks the port, so
            // neither can end the quoted connect argument.
            const connectUrl = qc_services.NET_RoomURL !== null ?
              qc_services.NET_RoomURL(serverUrl, room) :
              null;
            if (connectUrl === null) {
              M_CreateRoomFailed("Invalid room response from server");
              return;
            }

            m_createroom_pending = false;

            let roomInfo = room.id;
            if (room.port != null) {
              roomInfo += " on port " + room.port;
            }

            Con_Printf("Room created: " + roomInfo + "\n");
            // Update browser URL so user can share it
            history.replaceState(null, "", Sys_PageURL(room.id));

            // Dismiss the menu before connecting (like original Quake)
            setKeyDest(key_game);
            menu_state.m_state = m_none;

            // Connect to the remote server as a client (not local game)
            // The remote server is the authoritative game server
            Cbuf_AddText('connect "' + connectUrl + '"\n');
          }).catch((e) => {
            const reason = e instanceof Error ? e.message : String(e);
            if (M_CreateRoomCurrent(token) === false) {
              Con_Printf("Failed to create room: " + reason + "\n");
              M_CreateRoomStale(token);
              return;
            }

            M_CreateRoomFailed(reason);
          });

          return;
        }

        // Fallback: no lobby functions - start local game
        if (sv.active) {
          Cbuf_AddText("disconnect\n");
        }

        Cbuf_AddText("listen 0\n");
        Cbuf_AddText("maxplayers " + maxplayers + "\n");

        SCR_BeginLoadingPlaque();

        Cbuf_AddText("map " + mapName + "\n");
        return;
      }

      M_NetStart_Change(1);
      break;
  }
}

// OPTIONS MENU HELPERS

const SLIDER_RANGE = 10;

function M_DrawSlider(x: number, y: number, range: number) {
  if (range < 0) {
    range = 0;
  }
  if (range > 1) {
    range = 1;
  }

  M_DrawCharacter(x - 8, y, 128);
  for (let i = 0; i < SLIDER_RANGE; i++) {
    M_DrawCharacter(x + i * 8, y, 129);
  }
  M_DrawCharacter(x + SLIDER_RANGE * 8, y, 130);
  M_DrawCharacter(x + Math.floor((SLIDER_RANGE - 1) * 8 * range), y, 131);
}

function M_DrawCheckbox(x: number, y: number, on: number | boolean) {
  if (on) {
    M_Print(x, y, "on");
  } else {
    M_Print(x, y, "off");
  }
}

function M_AdjustSliders(dir: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  switch (m_options_cursor) {
    case 3: // texture filtering (port addition): flips the gl_texturemode
      // command between GLQuake's default and a nearest-texel mode
      Cbuf_AddText(
        gl_texfilter.gl_filter_max === GL_LINEAR ?
          "gl_texturemode GL_NEAREST_MIPMAP_LINEAR\n" :
          "gl_texturemode GL_LINEAR_MIPMAP_NEAREST\n",
      );
      break;

    case 4: // screen size
      Cvar_SetValue("viewsize", scr_viewsize.value + dir * 10);
      if (scr_viewsize.value < 30) {
        Cvar_SetValue("viewsize", 30);
      }
      if (scr_viewsize.value > 120) {
        Cvar_SetValue("viewsize", 120);
      }
      break;

    case 5: // gamma
      Cvar_SetValue("gamma", v_gamma.value - dir * 0.05);
      if (v_gamma.value < 0.5) {
        Cvar_SetValue("gamma", 0.5);
      }
      if (v_gamma.value > 1) {
        Cvar_SetValue("gamma", 1);
      }
      break;

    case 6: // mouse speed
      Cvar_SetValue("sensitivity", sensitivity.value + dir * 0.5);
      if (sensitivity.value < 1) {
        Cvar_SetValue("sensitivity", 1);
      }
      if (sensitivity.value > 11) {
        Cvar_SetValue("sensitivity", 11);
      }
      break;

    case 7: // music volume
      Cvar_SetValue("bgmvolume", bgmvolume.value + dir * 0.1);
      if (bgmvolume.value < 0) {
        Cvar_SetValue("bgmvolume", 0);
      }
      if (bgmvolume.value > 1) {
        Cvar_SetValue("bgmvolume", 1);
      }
      break;

    case 8: // sfx volume
      Cvar_SetValue("volume", volume.value + dir * 0.1);
      if (volume.value < 0) {
        Cvar_SetValue("volume", 0);
      }
      if (volume.value > 1) {
        Cvar_SetValue("volume", 1);
      }
      break;

    case 9: // always run
      // QuakeSpasm's cl_alwaysrun also counts as on, and turning off clears it
      if (cl_forwardspeed.value > 200 || cl_alwaysrun.value !== 0) {
        Cvar_SetValue("cl_alwaysrun", 0);
        Cvar_SetValue("cl_forwardspeed", 200);
        Cvar_SetValue("cl_backspeed", 200);
      } else {
        Cvar_SetValue("cl_forwardspeed", 400);
        Cvar_SetValue("cl_backspeed", 400);
      }

      break;

    case 10: // invert mouse
      Cvar_SetValue("m_pitch", -m_pitch.value);
      break;

    case 11: // lookspring
      Cvar_SetValue("lookspring", !lookspring.value ? 1 : 0);
      break;

    case 12: // lookstrafe
      Cvar_SetValue("lookstrafe", !lookstrafe.value ? 1 : 0);
      break;

    case 13: // crosshair
      Cvar_SetValue("crosshair", Cvar_VariableValue("crosshair") !== 0 ? 0 : 1);
      break;
  }
}

// OPTIONS MENU

/**
 * An options row: its stable id (web-only, M_MenuRows), the text as drawn
 * (M_Options_Draw pads it to line up) and, for a row with a value, how to read
 * it. The rows are in cursor order (M_Options_Key and M_AdjustSliders go by
 * index).
 */
interface OptionsRow {
  readonly id: string;
  readonly label: string;
  /** a toggle's state */
  readonly on?: () => boolean;
  /** a slider's position, 0 to 1 (M_DrawSlider clamps it) */
  readonly slider?: () => number;
}

const optionsRows: readonly OptionsRow[] = [
  { id: "options.controls", label: "    Customize controls" },
  { id: "options.console", label: "         Go to console" },
  { id: "options.reset", label: "     Reset to defaults" },
  {
    id: "options.texture_filtering",
    label: "     Texture Filtering",
    on: () => gl_texfilter.gl_filter_max === GL_LINEAR,
  },
  {
    id: "options.screen_size",
    label: "           Screen size",
    slider: () => (scr_viewsize.value - 30) / (120 - 30),
  },
  {
    id: "options.brightness",
    label: "            Brightness",
    slider: () => (1.0 - v_gamma.value) / 0.5,
  },
  {
    id: "options.mouse_speed",
    label: "           Mouse Speed",
    slider: () => (sensitivity.value - 1) / 10,
  },
  {
    id: "options.music_volume",
    label: "       CD Music Volume",
    slider: () => bgmvolume.value,
  },
  {
    id: "options.sound_volume",
    label: "          Sound Volume",
    slider: () => volume.value,
  },
  {
    id: "options.always_run",
    label: "            Always Run",
    on: () => cl_forwardspeed.value > 200 || cl_alwaysrun.value !== 0,
  },
  {
    id: "options.invert_mouse",
    label: "          Invert Mouse",
    on: () => m_pitch.value < 0,
  },
  {
    id: "options.lookspring",
    label: "            Lookspring",
    on: () => lookspring.value !== 0,
  },
  {
    id: "options.lookstrafe",
    label: "            Lookstrafe",
    on: () => lookstrafe.value !== 0,
  },
  {
    id: "options.crosshair",
    label: "             Crosshair",
    on: () => Cvar_VariableValue("crosshair") !== 0,
  },
  { id: "options.touch", label: "        Touch controls" },
  // Web-only: the Advanced pages (M_Advanced_*) for cvars that phone and
  // tablet players could otherwise only set from the console
  { id: "options.advanced", label: "              Advanced" },
  // Web-only: the Game data panel (src/platform/browser/userdata.ts), where a
  // player adds
  // their own registered or mission-pack paks and moves saves and demos
  { id: "options.game_data", label: "             Game data" },
  // Port addition: the main menu's Help row is C's Help again, so the
  // credits screen (attribution and source link) is reached from here,
  // which mouse and touch players can use without the console.
  { id: "options.credits", label: "               Credits" },
];
const OPTIONS_ITEMS = optionsRows.length;
let m_options_cursor = 0;

function M_Menu_Options_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_options;
  menu_state.m_entersound = true;
}

function M_Options_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_option.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  for (let i = 0; i < OPTIONS_ITEMS; i++) {
    const row = optionsRows[i];
    const y = 32 + i * 8;
    M_Print(16, y, row.label);
    if (row.slider !== undefined) M_DrawSlider(220, y, row.slider());
    else if (row.on !== undefined) M_DrawCheckbox(220, y, row.on());
  }

  // cursor
  M_DrawCharacter(
    200,
    32 + m_options_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

// QuakeSpasm menu.c OPT_DEFAULTS: asks, then resets the archived cvars and
// runs default.cfg, which unbinds all. exec adds the web defaults as at first
// run (host.ts Host_ExecFilter). C's prompt also gives up after 15 s.
function M_Options_ResetDefaults() {
  m_modal_time = host_timing.realtime;
  SCR_ModalMessage(
    "This will reset all controls\nand stored cvars. Continue? (y/n)\n",
    function (yes) {
      if (yes) {
        Cbuf_AddText("resetcfg\n");
        Cbuf_AddText("exec default.cfg\n");
      }
    },
  );
}

function M_Options_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Main_f();
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      switch (m_options_cursor) {
        case 0:
          M_Menu_Keys_f();
          break;
        case 1:
          menu_state.m_state = m_none;
          Con_ToggleConsole_f();
          break;
        case 14:
          M_Menu_Touch_f();
          break;
        case 15:
          M_Menu_Advanced_f();
          break;
        case 16:
          Cbuf_AddText("menu_gamedata\n");
          break;
        case 17:
          M_Menu_Credits_f();
          break;
        case 2:
          M_Options_ResetDefaults();
          break;
        default:
          M_AdjustSliders(1);
          break;
      }

      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_options_cursor--;
      if (m_options_cursor < 0) {
        m_options_cursor = OPTIONS_ITEMS - 1;
      }
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_options_cursor++;
      if (m_options_cursor >= OPTIONS_ITEMS) {
        m_options_cursor = 0;
      }
      break;
    case K_LEFTARROW:
      M_AdjustSliders(-1);
      break;
    case K_RIGHTARROW:
      M_AdjustSliders(1);
      break;
  }
}

// TOUCH CONTROLS MENU

/** A Touch Controls slider: cvar, range and step */
interface TouchSlider {
  id?: undefined;
  label: string;
  cvar: string;
  min: number;
  max: number;
  step: number;
  names?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls choice: the cvar steps through the names, wrapping */
interface TouchChoice {
  id?: undefined;
  label: string;
  cvar: string;
  names: readonly string[];
  min?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls toggle: the cvar flips between 0 and 1 */
interface TouchToggle {
  id?: undefined;
  label: string;
  cvar: string;
  min?: undefined;
  names?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls toggle stored another way than a cvar */
interface TouchSetting {
  /** the row's M_MenuRows id, there being no cvar to name it by */
  id: string;
  label: string;
  cvar?: undefined;
  min?: undefined;
  names?: undefined;
  get: () => boolean;
  set: () => void;
  link?: undefined;
}

/** A Touch Controls row that opens something: no value */
interface TouchLink {
  id: string;
  label: string;
  cvar?: undefined;
  min?: undefined;
  names?: undefined;
  get?: undefined;
  set: () => void;
  link: true;
}

type TouchItem =
  | TouchSlider
  | TouchChoice
  | TouchToggle
  | TouchSetting
  | TouchLink;

// Sliders: cvar, range and step. Toggles: cvar flipped between 0 and 1, or
// get/set for settings stored another way.
const touchItems = [
  {
    label: "            Look Speed",
    cvar: "touch_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  {
    label: "           Gyro Aiming",
    cvar: "touch_gyro",
    names: ["off", "always", "touching", "firing"],
  },
  {
    label: "            Gyro Speed",
    cvar: "touch_gyro_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  {
    label: "        Gyro Dead Zone",
    cvar: "touch_gyro_deadzone",
    min: 0,
    max: 5,
    step: 0.5,
  },
  {
    label: "        Gyro Smoothing",
    cvar: "touch_gyro_smooth",
    min: 0,
    max: 0.1,
    step: 0.02,
  },
  {
    id: "invert_look",
    label: "           Invert Look",
    get: () => m_pitch.value < 0,
    set: () => Cvar_SetValue("m_pitch", -m_pitch.value),
  },
  { label: "           Left-Handed", cvar: "touch_lefthanded" },
  { label: "      Look Screen-Size", cvar: "touch_look_screen" },
  {
    label: "     Look Acceleration",
    cvar: "touch_look_accel",
    min: 0,
    max: 2,
    step: 0.25,
  },
  {
    label: "           Button Size",
    cvar: "touch_size",
    min: 0.6,
    max: 2,
    step: 0.1,
  },
  {
    label: "        Button Opacity",
    cvar: "touch_opacity",
    min: 0.2,
    max: 1,
    step: 0.1,
  },
  // Web-only: opens the layout editor (touch_editor.ts)
  {
    id: "edit_layout",
    label: "           Edit Layout",
    set: () => Cbuf_AddText("touch_editlayout\n"),
    link: true,
  },
  { label: "             Vibration", cvar: "touch_haptics" },
  // Web-only: the autoaim cone of this browser's own server (touch.ts)
  {
    label: "            Aim Assist",
    cvar: "touch_aimassist",
    min: 0,
    max: 4,
    step: 1,
  },
] satisfies TouchItem[];
const TOUCH_ITEMS = touchItems.length;

/** The Touch Controls row that sets cvar, or -1 (for tests). */
export function M_TouchRow(cvar: string) {
  return touchItems.findIndex((item) => item.cvar === cvar);
}
const TOUCH_TOP = 48;
let m_touch_cursor = 0;

function M_Menu_Touch_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_touch;
  menu_state.m_entersound = true;
}

function M_TouchItem_IsSlider(item: TouchItem): item is TouchSlider {
  return item.min !== undefined;
}

function M_TouchItem_Fraction(item: TouchSlider): number {
  return (Cvar_VariableValue(item.cvar) - item.min) / (item.max - item.min);
}

// Set a slider to a fraction of its range, snapped to its step
function M_TouchItem_SetFraction(item: TouchSlider, r: number) {
  r = Math.min(Math.max(r, 0), 1);
  const steps = Math.round(r * (item.max - item.min) / item.step);
  const v = item.min + steps * item.step;
  Cvar_SetValue(item.cvar, Math.round(v * 100) / 100);
}

function M_TouchItem_Adjust(item: TouchItem, dir: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  if (M_TouchItem_IsSlider(item)) {
    const v = Cvar_VariableValue(item.cvar) + dir * item.step;
    M_TouchItem_SetFraction(item, (v - item.min) / (item.max - item.min));
  } else if (item.set) {
    item.set();
  } else if (item.names !== undefined) {
    // a choice: step through the names, wrapping
    const n = item.names.length;
    const v = Math.trunc(Cvar_VariableValue(item.cvar));
    Cvar_SetValue(item.cvar, (((v + dir) % n) + n) % n);
  } else {
    Cvar_SetValue(item.cvar, Cvar_VariableValue(item.cvar) ? 0 : 1);
  }
}

function M_Touch_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_option.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  M_PrintWhite(112, 32, "Touch Controls");

  for (let i = 0; i < TOUCH_ITEMS; i++) {
    const item = touchItems[i];
    const y = TOUCH_TOP + i * 8;
    M_Print(16, y, item.label);

    if (M_TouchItem_IsSlider(item)) {
      M_DrawSlider(220, y, M_TouchItem_Fraction(item));
    } else if (item.names !== undefined) {
      const v = Math.trunc(Cvar_VariableValue(item.cvar));
      M_Print(220, y, item.names[v] !== undefined ? item.names[v] : String(v));
    } else {
      if (item.link === true) continue; // opens something: no value
      M_DrawCheckbox(
        220,
        y,
        item.get ? item.get() : Cvar_VariableValue(item.cvar),
      );
    }
  }

  M_DrawCharacter(
    200,
    TOUCH_TOP + m_touch_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Touch_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      menu_calls.M_Menu_Options_f();
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], 1);
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_touch_cursor = (m_touch_cursor + TOUCH_ITEMS - 1) % TOUCH_ITEMS;
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_touch_cursor = (m_touch_cursor + 1) % TOUCH_ITEMS;
      break;
    case K_LEFTARROW:
      // Arrows don't open a link row; Enter does (as in M_Options_Key)
      if (touchItems[m_touch_cursor].link === true) break;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], -1);
      break;
    case K_RIGHTARROW:
      if (touchItems[m_touch_cursor].link === true) break;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], 1);
      break;
  }
}

// The Touch Controls menu in menuScreens
const touchScreen = M_Screen({
  draw: M_Touch_Draw,
  key: M_Touch_Key,
  rowAt: (vy, slack) => M_RowAt(vy, TOUCH_TOP, 8, TOUCH_ITEMS, slack),
  hover: (row) => {
    m_touch_cursor = row;
  },
  click: (row, vx) => M_Touch_Touch(vx, row),
  cursor: () => m_touch_cursor,
  dense: true,
  rows: () => touchItems.map(M_TouchMenuRow),
});

// ADVANCED MENU
//
// Web-only addition, no Quake equivalent. Phone and tablet players have no
// console, so Options > Advanced lists pages of the player-facing cvars
// (menu_cvars.ts) that they could otherwise only set there. Each row shows the
// cvar's value; changes go through Cvar_SetValue like a console change, so the
// archived ones are saved with the config. Long pages scroll like the Keys
// menu, with "more" rows that a tap pages.

const ADV_TOP = 48;
const ADV_VIEWSIZE = 17; // rows 48 to 183; the "more" row below is at 184
const ADV_LABEL_RIGHT = 136; // labels are right-aligned to here
const ADV_CURSOR_X = 144;
const ADV_VALUE_X = 156; // up to 6 characters, clear of the slider at 212
const ADV_RESET_LABEL = "Reset defaults";

// The pages that apply now (M_CvarWhen_Applies), as indexes into
// advancedPages. m_advanced_cursor indexes this list.
const adv_page_list = new Int32Array(advancedPages.length);
let adv_page_count = 0;
let m_advanced_cursor = 0;

// The open page's rows: its registered cvars, then null for the reset row.
// Filled when the page opens, so drawing doesn't look the cvars up.
let ADV_MAX = 0;
for (const page of advancedPages) {
  ADV_MAX = Math.max(ADV_MAX, page.items.length + 1);
}
const adv_items: (MenuCvarItem | null)[] = new Array(ADV_MAX).fill(null);
const adv_vars: (cvar_t | null)[] = new Array(ADV_MAX).fill(null);
// The value each row's text was made for, so the text is made only on a change
const adv_shown_value = new Float64Array(ADV_MAX);
const adv_shown_text: string[] = new Array(ADV_MAX).fill("");
let adv_count = 0;
let adv_page = 0;
let adv_cursor = 0;
let adv_scroll = 0;

// Connected to an online server: not this browser's server, nor a demo
function M_Advanced_Remote() {
  return cls.state === 2 && cls.demoplayback !== true && sv.active !== true; // ca_connected
}

function M_Advanced_Multiplayer() {
  return cls.state === 2 && cl.maxclients !== undefined && cl.maxclients > 1; // ca_connected
}

// Rebuilds the page list, keeping the cursor on the page it was on
function M_Advanced_ListPages() {
  const current = adv_page_count > 0 ? adv_page_list[m_advanced_cursor] : 0;
  const remote = M_Advanced_Remote();
  const multiplayer = M_Advanced_Multiplayer();

  adv_page_count = 0;
  m_advanced_cursor = 0;
  for (let i = 0; i < advancedPages.length; i++) {
    if (
      M_CvarWhen_Applies(advancedPages[i].when, remote, multiplayer) === false
    ) {
      continue;
    }
    if (i <= current) {
      m_advanced_cursor = adv_page_count;
    }
    adv_page_list[adv_page_count] = i;
    adv_page_count++;
  }
}

function M_Menu_Advanced_f() {
  M_Advanced_ListPages();
  setKeyDest(key_menu);
  menu_state.m_state = m_advanced;
  menu_state.m_entersound = true;
}

// The pages leave out the Quake plaque, as the Keys menu does: their
// labels reach x 16, where the plaque is drawn
function M_Advanced_DrawHeader(title: string, plaque: boolean) {
  if (plaque === true) {
    M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  }
  const p = qc_services.Draw_CachePic("gfx/p_option.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);
  M_PrintWhite((320 - title.length * 8) >> 1, 32, title);
}

function M_Advanced_Draw() {
  M_Advanced_DrawHeader("Advanced", true);

  for (let i = 0; i < adv_page_count; i++) {
    const title = advancedPages[adv_page_list[i]].title;
    M_Print(ADV_LABEL_RIGHT - title.length * 8, ADV_TOP + i * 8, title);
  }

  M_DrawCharacter(
    ADV_CURSOR_X,
    ADV_TOP + m_advanced_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Advanced_Key(key: number) {
  const count = adv_page_count;

  switch (key) {
    case K_ESCAPE:
      menu_calls.M_Menu_Options_f();
      break;
    case K_ENTER:
    case K_RIGHTARROW:
      M_AdvPage_Open(adv_page_list[m_advanced_cursor]);
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_advanced_cursor = (m_advanced_cursor + count - 1) % count;
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_advanced_cursor = (m_advanced_cursor + 1) % count;
      break;
  }
}

// Opens page i with the rows whose cvars are registered (in_web.ts's are
// only registered in the browser) and that apply now
function M_AdvPage_Open(i: number) {
  const items = advancedPages[i].items;
  const remote = M_Advanced_Remote();
  const multiplayer = M_Advanced_Multiplayer();
  adv_page = i;
  adv_count = 0;
  for (let j = 0; j < items.length; j++) {
    if (M_CvarWhen_Applies(items[j].when, remote, multiplayer) === false) {
      continue;
    }
    const v = Cvar_FindVar(items[j].cvar);
    if (v === null) {
      continue;
    }
    adv_items[adv_count] = items[j];
    adv_vars[adv_count] = v;
    adv_count++;
  }

  adv_items[adv_count] = null; // Reset defaults
  adv_vars[adv_count] = null;
  adv_count++;

  adv_shown_value.fill(NaN);
  adv_cursor = 0;
  adv_scroll = 0;

  setKeyDest(key_menu);
  menu_state.m_state = m_advpage;
  menu_state.m_entersound = true;
}

// Keep the cursor row on screen (as M_Keys_AutoScroll)
function M_AdvPage_AutoScroll() {
  if (adv_cursor < adv_scroll) {
    adv_scroll = adv_cursor;
  } else if (adv_cursor >= adv_scroll + ADV_VIEWSIZE) {
    adv_scroll = adv_cursor - ADV_VIEWSIZE + 1;
  }
}

// Scroll by rows, keeping the cursor on screen (as M_Keys_Scroll)
function M_AdvPage_Scroll(rows: number) {
  adv_scroll = Math.min(
    Math.max(adv_scroll + rows, 0),
    Math.max(adv_count - ADV_VIEWSIZE, 0),
  );
  menu_calls.M_UpdateHover();
  if (adv_cursor < adv_scroll) {
    adv_cursor = adv_scroll;
  } else if (adv_cursor >= adv_scroll + ADV_VIEWSIZE) {
    adv_cursor = adv_scroll + ADV_VIEWSIZE - 1;
  }
}

function M_AdvPage_Draw() {
  const page = advancedPages[adv_page];
  M_Advanced_DrawHeader(page.title, false);

  // The page's note sits where the "more" row above goes when scrolled
  if (adv_scroll > 0) {
    M_DrawEllipsisBar(0, ADV_TOP - 8, 40);
  } else if (page.note !== undefined) {
    M_Print((320 - page.note.length * 8) >> 1, ADV_TOP - 8, page.note);
  }
  if (adv_scroll + ADV_VIEWSIZE < adv_count) {
    M_DrawEllipsisBar(0, ADV_TOP + ADV_VIEWSIZE * 8, 40);
  }

  for (let row = 0; row < ADV_VIEWSIZE && adv_scroll + row < adv_count; row++) {
    const i = adv_scroll + row;
    const y = ADV_TOP + row * 8;
    const item = adv_items[i];

    if (item === null) {
      M_Print(ADV_LABEL_RIGHT - ADV_RESET_LABEL.length * 8, y, ADV_RESET_LABEL);
      continue;
    }

    M_Print(ADV_LABEL_RIGHT - item.label.length * 8, y, item.label);

    const value = adv_vars[i]!.value; // a row with an item has its cvar
    if (adv_shown_value[i] !== value) {
      adv_shown_value[i] = value;
      adv_shown_text[i] = M_CvarItem_Format(item, value);
    }

    M_PrintWhite(ADV_VALUE_X, y, adv_shown_text[i]);

    if (M_CvarItem_IsSlider(item)) {
      M_DrawSlider(220, y, M_CvarItem_Fraction(item, value));
    }
  }

  M_DrawCharacter(
    ADV_CURSOR_X,
    ADV_TOP + (adv_cursor - adv_scroll) * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );

  // The cursor row's console name, for players who also use the console
  const v = adv_vars[adv_cursor];
  if (v !== null) {
    M_Print(
      (320 - v.name.length * 8) >> 1,
      ADV_TOP + (ADV_VIEWSIZE + 1) * 8,
      v.name,
    );
  }
}

function M_AdvPage_Adjust(dir: number) {
  const item = adv_items[adv_cursor];
  if (item === null) {
    return;
  }

  qc_services.S_LocalSound("misc/menu3.wav");
  Cvar_SetValue(
    item.cvar,
    M_CvarItem_Step(item, adv_vars[adv_cursor]!.value, dir), // as item
  );
}

// Reset defaults: this page's cvars only (resetall would also reset the
// player's name, colours and the server cvars)
function M_AdvPage_Reset() {
  qc_services.S_LocalSound("misc/menu3.wav");
  for (let i = 0; i < adv_count; i++) {
    if (adv_vars[i] !== null) {
      Cvar_Reset(adv_vars[i]!.name); // checked above
    }
  }
}

function M_AdvPage_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Advanced_f();
      break;
    case K_ENTER:
      if (adv_items[adv_cursor] === null) {
        M_AdvPage_Reset();
      } else {
        M_AdvPage_Adjust(1);
      }
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      adv_cursor = (adv_cursor + adv_count - 1) % adv_count;
      M_AdvPage_AutoScroll();
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      adv_cursor = (adv_cursor + 1) % adv_count;
      M_AdvPage_AutoScroll();
      break;
    case K_LEFTARROW:
      M_AdvPage_Adjust(-1);
      break;
    case K_RIGHTARROW:
      M_AdvPage_Adjust(1);
      break;
  }
}

// Advanced page: tap or click on row i. A tap on a slider sets it there;
// elsewhere on the row it acts as Enter (sliders step up, choices and
// toggles step and wrap, the last row resets the page).
function M_AdvPage_Touch(vx: number, i: number) {
  const item = adv_items[i];
  adv_cursor = i;

  if (item !== null && M_CvarItem_IsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qc_services.S_LocalSound("misc/menu3.wav");
    Cvar_SetValue(
      item.cvar,
      M_CvarItem_FromFraction(item, M_SliderTapFraction(vx)),
    );
  } else {
    M_AdvPage_Key(K_ENTER);
  }
}

// The Advanced list and its pages in menuScreens
const advancedScreen = M_Screen({
  draw: M_Advanced_Draw,
  key: M_Advanced_Key,
  rowAt: (vy, slack) => M_RowAt(vy, ADV_TOP, 8, adv_page_count, slack),
  hover: (row) => {
    m_advanced_cursor = row;
  },
  click: (row) => {
    m_advanced_cursor = row;
    M_Advanced_Key(K_ENTER);
  },
  cursor: () => m_advanced_cursor,
  dense: true,
  rows: M_AdvancedRows,
});

const advPageScreen = M_Screen({
  draw: M_AdvPage_Draw,
  key: M_AdvPage_Key,
  rowAt: (vy, slack) => {
    const row = M_RowAt(
      vy,
      ADV_TOP,
      8,
      Math.min(ADV_VIEWSIZE, adv_count - adv_scroll),
      slack,
    );
    return row < 0 ? -1 : adv_scroll + row;
  },
  hover: (row) => {
    adv_cursor = row;
  },
  click: (row, vx) => M_AdvPage_Touch(vx, row),
  cursor: () => adv_cursor,
  dense: true,
  rows: M_AdvPageRows,
});

// KEYS MENU (key binding)

let m_keys_cursor = 0;
let m_keys_scroll = 0; // first row shown
let bind_grab = false;
let bind_grab_key = -1; // the key the last grab bound; its autorepeats are dropped

// QS/Ironwail add the previous-weapon row (impulse 12) and Ironwail the
// weapon rows (impulse 1-8) to id's list. Labels stop before the cursor at
// x 130, so the launchers are shortened.
const bindnames = [
  ["+attack", "attack"],
  ["impulse 10", "next weapon"],
  ["impulse 12", "prev weapon"],
  ["impulse 1", "axe"],
  ["impulse 2", "shotgun"],
  ["impulse 3", "super shotgun"],
  ["impulse 4", "nailgun"],
  ["impulse 5", "super nailgun"],
  ["impulse 6", "grenades"],
  ["impulse 7", "rockets"],
  ["impulse 8", "thunderbolt"],
  ["+jump", "jump / swim up"],
  ["+forward", "walk forward"],
  ["+back", "backpedal"],
  ["+left", "turn left"],
  ["+right", "turn right"],
  ["+speed", "run"],
  ["+moveleft", "step left"],
  ["+moveright", "step right"],
  ["+strafe", "sidestep"],
  ["+lookup", "look up"],
  ["+lookdown", "look down"],
  ["centerview", "center view"],
  // Ironwail's zoom rows. Deviation: its "toggle zoom" row binds zoom_in, an
  // alias only its embedded default.cfg defines (to togglezoom); LibreQuake's
  // default.cfg has none and id's makes it an F11-only fov script, so the row
  // binds the command itself.
  ["togglezoom", "toggle zoom"],
  ["+zoom", "quick zoom"],
  ["+mlook", "mouse look"],
  ["+klook", "keyboard look"],
  ["+moveup", "swim up"],
  ["+movedown", "swim down"],
];

const NUMCOMMANDS = bindnames.length;

// Rows from y 48 to 192 fit the 320x200 menu, with room for the "more"
// rows above (y 40) and below (y 192) the list. Ironwail sizes its list to
// the screen; the port keeps the menu inside 320x200 like the other menus.
const KEYS_TOP = 48;
const KEYS_VIEWSIZE = 18;

/**
 * Finds up to two keys bound to a command. id compares the first strlen
 * (command) characters, so "impulse 1" would also find "impulse 10" and
 * "impulse 12"; Ironwail (Key_GetKeysForCommand) compares the whole binding.
 */
function M_FindKeysForCommand(command: string) {
  const twokeys = [-1, -1];
  let count = 0;

  for (let j = 0; j < 256; j++) {
    const b = keybindings[j];
    if (b == null) {
      continue;
    }
    if (b === command) {
      twokeys[count] = j;
      count++;
      if (count === 2) {
        break;
      }
    }
  }

  return twokeys;
}

/** Unbinds all keys for a command (whole-binding match, as in Ironwail) */
function M_UnbindCommand(command: string) {
  for (let j = 0; j < 256; j++) {
    const b = keybindings[j];
    if (b == null) {
      continue;
    }
    if (b === command) {
      Key_SetBinding(j, "");
    }
  }
}

function M_Menu_Keys_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_keys;
  menu_state.m_entersound = true;
}

// Ironwail M_List_AutoScroll: keep the cursor row on screen
function M_Keys_AutoScroll() {
  if (m_keys_cursor < m_keys_scroll) {
    m_keys_scroll = m_keys_cursor;
  } else if (m_keys_cursor >= m_keys_scroll + KEYS_VIEWSIZE) {
    m_keys_scroll = m_keys_cursor - KEYS_VIEWSIZE + 1;
  }
}

// Ironwail M_List_Key wheel scrolling (3 rows) and M_List_UpdateMouseSelection:
// the row under the mouse takes the cursor, else the cursor stays on screen
function M_Keys_Scroll(rows: number) {
  m_keys_scroll = Math.min(
    Math.max(m_keys_scroll + rows, 0),
    NUMCOMMANDS - KEYS_VIEWSIZE,
  );
  M_UpdateHover();
  if (m_keys_cursor < m_keys_scroll) {
    m_keys_cursor = m_keys_scroll;
  } else if (m_keys_cursor >= m_keys_scroll + KEYS_VIEWSIZE) {
    m_keys_cursor = m_keys_scroll + KEYS_VIEWSIZE - 1;
  }
}

function M_Keys_Draw() {
  const p = qc_services.Draw_CachePic("gfx/ttl_cstm.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  if (bind_grab) {
    M_Print(12, 32, "Press a key or button for this action");
  } else {
    M_Print(18, 32, "Enter to change, backspace to clear");
  }

  // Ironwail M_DrawEllipsisBar: more rows above or below
  if (m_keys_scroll > 0) {
    M_DrawEllipsisBar(0, KEYS_TOP - 8, 40);
  }
  if (m_keys_scroll + KEYS_VIEWSIZE < NUMCOMMANDS) {
    M_DrawEllipsisBar(0, KEYS_TOP + KEYS_VIEWSIZE * 8, 40);
  }

  for (
    let row = 0;
    row < KEYS_VIEWSIZE && m_keys_scroll + row < NUMCOMMANDS;
    row++
  ) {
    const i = m_keys_scroll + row;
    const y = KEYS_TOP + 8 * row;
    M_Print(16, y, bindnames[i][1]);

    // Find keys bound to this command
    const keys = M_FindKeysForCommand(bindnames[i][0]);

    if (keys[0] === -1) {
      M_Print(140, y, "???");
    } else {
      const name = Key_KeynumToString(keys[0]);
      M_Print(140, y, name);
      const x = name.length * 8;
      if (keys[1] !== -1) {
        M_Print(140 + x + 8, y, "or");
        M_Print(140 + x + 32, y, Key_KeynumToString(keys[1]));
      }
    }
  }

  // cursor
  const cursorY = KEYS_TOP + (m_keys_cursor - m_keys_scroll) * 8;
  if (bind_grab) {
    M_DrawCharacter(130, cursorY, 61); // '='
  } else {
    M_DrawCharacter(
      130,
      cursorY,
      12 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }
}

function M_DrawEllipsisBar(x: number, y: number, cols: number) {
  while (cols > 0) {
    M_DrawCharacter(x, y, 46 | 128); // '.'
    cols -= 2;
    x += 16;
  }
}

function M_Keys_Key(key: number) {
  if (bind_grab) {
    // Grabbed a key
    bind_grab_key = key;
    qc_services.S_LocalSound("misc/menu1.wav");
    if (key === K_ESCAPE) {
      bind_grab = false;
    } else if (key !== 96) { // '`'
      // Set the binding via Cbuf
      Cbuf_AddText(
        'bind "' + Key_KeynumToString(key) + '" "' +
          bindnames[m_keys_cursor][0] + '"\n',
      );
    }

    bind_grab = false;
    return;
  }

  switch (key) {
    case K_ESCAPE:
      M_Menu_Options_f();
      break;
    case K_LEFTARROW:
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_keys_cursor--;
      if (m_keys_cursor < 0) {
        m_keys_cursor = NUMCOMMANDS - 1;
      }
      M_Keys_AutoScroll();
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_keys_cursor++;
      if (m_keys_cursor >= NUMCOMMANDS) {
        m_keys_cursor = 0;
      }
      M_Keys_AutoScroll();
      break;
    case K_MWHEELUP:
      M_Keys_Scroll(-3);
      break;
    case K_MWHEELDOWN:
      M_Keys_Scroll(3);
      break;
    case K_ENTER: {
      const keys = M_FindKeysForCommand(bindnames[m_keys_cursor][0]);
      qc_services.S_LocalSound("misc/menu2.wav");
      if (keys[1] !== -1) {
        M_UnbindCommand(bindnames[m_keys_cursor][0]);
      }
      bind_grab = true;
      break;
    }
    case K_BACKSPACE:
    case K_DEL:
      qc_services.S_LocalSound("misc/menu2.wav");
      M_UnbindCommand(bindnames[m_keys_cursor][0]);
      break;
  }
}

// SETUP MENU

let setup_cursor = 3;
const setup_cursor_table = [40, 64, 88, 124];
let setup_myname = "player";
let setup_oldtop = 0;
let setup_oldbottom = 0;
let setup_top = 0;
let setup_bottom = 0;
// Deliberate deviation (MENU-4): C's setup menu has a Hostname row first
// (NUM_SETUP_CMDS 5, menu.c M_Setup_Draw). The browser can't host a network
// server: Start Game's room request sends cl_name as the host name, and the
// hostname cvar never leaves this browser. So the row is left out, and the
// cursor table, Accept and the mouse hit-test use 4 rows.
const NUM_SETUP_CMDS = 4;

function M_Menu_Setup_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_setup;
  menu_state.m_entersound = true;

  // Initialize from current values
  setup_myname = cl_name.string;
  setup_top = setup_oldtop = (cl_color.value | 0) >> 4;
  setup_bottom = setup_oldbottom = (cl_color.value | 0) & 15;
}

function M_Setup_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic("gfx/qplaque.lmp"));
  const p = qc_services.Draw_CachePic("gfx/p_multi.lmp");
  M_DrawPic((320 - (p ? p.width : 0)) / 2, 4, p);

  M_Print(64, 40, "Your name");
  M_DrawTextBox(160, 32, 16, 1);
  M_Print(168, 40, setup_myname);

  M_Print(64, 64, "Shirt color");
  M_Print(64, 88, "Pants color");

  M_DrawTextBox(64, 116, 14, 1);
  M_Print(72, 124, "Accept Changes");

  // Draw player color preview (bigbox + menuplyr with color translation)
  const bigbox = qc_services.Draw_CachePic("gfx/bigbox.lmp");
  M_DrawTransPic(160, 48, bigbox);
  const menuplyr = qc_services.Draw_CachePic("gfx/menuplyr.lmp");
  M_BuildTranslationTable(setup_top * 16, setup_bottom * 16);
  M_DrawTransPicTranslate(172, 56, menuplyr);

  M_DrawCharacter(
    56,
    setup_cursor_table[setup_cursor],
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );

  // Draw blinking cursor on text field
  if (setup_cursor === 0) {
    M_DrawCharacter(
      168 + 8 * setup_myname.length,
      setup_cursor_table[setup_cursor],
      10 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }
}

function M_Setup_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_MultiPlayer_f();
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      setup_cursor--;
      if (setup_cursor < 0) {
        setup_cursor = NUM_SETUP_CMDS - 1;
      }
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      setup_cursor++;
      if (setup_cursor >= NUM_SETUP_CMDS) {
        setup_cursor = 0;
      }
      break;
    case K_LEFTARROW:
      if (setup_cursor < 1) {
        return;
      }
      qc_services.S_LocalSound("misc/menu3.wav");
      if (setup_cursor === 1) {
        setup_top = setup_top - 1;
      }
      if (setup_cursor === 2) {
        setup_bottom = setup_bottom - 1;
      }
      break;
    case K_RIGHTARROW:
      if (setup_cursor < 1) {
        return;
      }
      qc_services.S_LocalSound("misc/menu3.wav");
      if (setup_cursor === 1) {
        setup_top = setup_top + 1;
      }
      if (setup_cursor === 2) {
        setup_bottom = setup_bottom + 1;
      }
      break;
    case K_ENTER:
      if (setup_cursor === 0) {
        return;
      }

      if (setup_cursor === 1 || setup_cursor === 2) {
        // ENTER on color items acts as RIGHT arrow (goto forward in C)
        qc_services.S_LocalSound("misc/menu3.wav");
        if (setup_cursor === 1) {
          setup_top = setup_top + 1;
        }
        if (setup_cursor === 2) {
          setup_bottom = setup_bottom + 1;
        }
        break;
      }

      // setup_cursor == 3 (Accept). As in C, send name only when it
      // changed (menu.c M_Setup_Key).
      if (cl_name.string !== setup_myname) {
        Cbuf_AddText('name "' + setup_myname + '"\n');
      }
      if (setup_top !== setup_oldtop || setup_bottom !== setup_oldbottom) {
        Cbuf_AddText("color " + setup_top + " " + setup_bottom + "\n");
      }
      menu_state.m_entersound = true;
      M_Menu_MultiPlayer_f();

      break;

    case K_BACKSPACE:
      if (setup_cursor === 0) {
        if (setup_myname.length > 0) {
          setup_myname = setup_myname.substring(0, setup_myname.length - 1);
        }
      }

      break;

    default:
      // Character input for text fields
      if (key < 32 || key > 127) {
        break;
      }

      if (setup_cursor === 0) {
        if (setup_myname.length < 15) {
          setup_myname = setup_myname + String.fromCharCode(key);
        }
      }

      break;
  }

  if (setup_top > 13) {
    setup_top = 0;
  }
  if (setup_top < 0) {
    setup_top = 13;
  }
  if (setup_bottom > 13) {
    setup_bottom = 0;
  }
  if (setup_bottom < 0) {
    setup_bottom = 13;
  }
}

// HELP MENU

// menu.c M_Menu_Help_f / M_Help_Draw / M_Help_Key: pages through
// gfx/help0.lmp-help5.lmp. The port's credits screen stays reachable with
// the menu_credits command.
let help_page = 0;
const NUM_HELP_PAGES = 6;

function M_Menu_Help_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_help;
  menu_state.m_entersound = true;
  help_page = 0;
}

function M_Help_Draw() {
  M_DrawPic(0, 0, qc_services.Draw_CachePic("gfx/help" + help_page + ".lmp"));
}

function M_Help_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Main_f();
      break;

    case K_UPARROW:
    case K_RIGHTARROW:
      menu_state.m_entersound = true;
      if (++help_page >= NUM_HELP_PAGES) {
        help_page = 0;
      }
      break;

    case K_DOWNARROW:
    case K_LEFTARROW:
      menu_state.m_entersound = true;
      if (--help_page < 0) {
        help_page = NUM_HELP_PAGES - 1;
      }
      break;
  }
}

// CREDITS MENU

const CREDITS_SOURCE_URL = "https://github.com/phughesmcr/icaro-engine";

function M_OpenCreditsSource() {
  if (typeof window !== "undefined") {
    window.open(CREDITS_SOURCE_URL, "_blank");
  }
}

function M_Menu_Credits_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_credits;
  menu_state.m_entersound = true;
}

function M_Credits_Draw() {
  M_DrawTextBox(0, 0, 38, 23);
  M_PrintWhite(16, 12, "  Quake version 1.09 by id Software\n");
  M_PrintWhite(16, 28, "Programming        Art \n");
  M_Print(16, 36, " John Carmack       Adrian Carmack\n");
  M_Print(16, 44, " Michael Abrash     Kevin Cloud\n");
  M_Print(16, 52, " John Cash          Paul Steed\n");
  M_Print(16, 60, " Dave 'Zoid' Kirsch\n");
  M_PrintWhite(16, 76, "Design             Biz\n");
  M_Print(16, 84, " John Romero        Jay Wilbur\n");
  M_Print(16, 92, " Sandy Petersen     Mike Wilson\n");
  M_Print(16, 100, " American McGee     Donna Jackson\n");
  M_Print(16, 108, " Tim Willits        Todd Hollenshead\n");
  M_PrintWhite(16, 124, "Support            Id Mom\n");
  M_Print(16, 132, " Barrett Alexander  Shawn Green\n");
  M_PrintWhite(16, 148, "Icaro Engine\n");
  M_Print(16, 156, " Based on three-quake by mrdoob\n");
  M_PrintWhite(16, 172, "Source code\n");
  M_Print(16, 180, " github.com/phughesmcr/icaro-engine\n");
}

function M_Credits_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Options_f(); // reached from the Options menu
      break;
    case K_ENTER:
      M_OpenCreditsSource();
      break;
  }
}

function M_Credits_Touch(_vx: number, vy: number) {
  if (vy >= 172) {
    M_OpenCreditsSource();
    return;
  }

  M_Credits_Key(K_ESCAPE);
}

// QUIT MENU

// Deliberate deviation (web-only input): the quit prompt offers a YES / NO
// choice like SCR_ModalMessage's (see keys.ts Key_BeginModal), so a gamepad
// or touch can answer it. It starts on NO.
let m_quit_yes = false;
const QUIT_YESNO_X = 160; // centre and top of the choice, in menu space
const QUIT_YESNO_Y = 108; // the text box's last line

// Not in C: the quit box was opened by the Launcher row, and asks about that
let m_quit_launcher = false;

function M_Menu_Quit_f() {
  m_quit_launcher = false;
  setKeyDest(key_menu);
  menu_state.m_state = m_quit;
  menu_state.m_entersound = true;
  m_quit_yes = false;
  m_modal_time = host_timing.realtime;
}

function M_Quit_Draw() {
  M_DrawTextBox(56, 76, 24, 4);
  if (m_quit_launcher) {
    M_Print(64, 84, "  Leave this game for");
    M_Print(64, 92, "  the launcher? (Y/N)");
  } else {
    M_Print(64, 84, "  Are you sure you want");
    M_Print(64, 92, "  to quit? (Y/N)");
  }
  SCR_DrawYesNo(
    QUIT_YESNO_X + ((_vid.width - 320) >> 1),
    QUIT_YESNO_Y + ((_vid.height - 200) >> 1),
    m_quit_yes,
  );
}

/**
 * C's M_Quit_Key runs Host_Quit_f, which shuts the engine down. A page can't
 * quit, so this is a deliberate deviation: leave the game (disconnect, which
 * also shuts down a local server) and go back to the main menu. The title
 * screen's demo loop is not a game, so it keeps playing.
 */
function M_Quit_Yes() {
  if (m_quit_launcher) {
    // the page loads again, which ends the game
    Cbuf_AddText(LAUNCHER_COMMAND + "\n");
    M_Menu_Main_f();
    return;
  }
  if (sv.active || (cls.state === 2 && cls.demoplayback === false)) { // ca_connected
    Cbuf_AddText("disconnect\n");
  }
  M_Menu_Main_f();
}

function M_Quit_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
    case 110: // 'n'
    case 78: // 'N'
      M_Menu_Main_f();
      break;

    case 121: // 'y'
    case 89: // 'Y'
      M_Quit_Yes();
      break;

    // the YES / NO choice
    case K_LEFTARROW:
    case K_RIGHTARROW:
    case K_UPARROW:
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_quit_yes = !m_quit_yes;
      break;

    case K_ENTER:
      if (m_quit_yes) {
        M_Quit_Yes();
      } else {
        M_Menu_Main_f();
      }
      break;
  }
}

// LEVELS AND MODS MENUS
//
// Ironwail menu.c M_Menu_Maps_f, M_Menu_Mods_f and their M_List_ boxes
// (menu_list.ts), over the lists of the maps and mods commands (pak.ts).
//
// Deviations: both are laid out inside the 320x200 menu (at most 38 columns
// and 19 rows), where taps outside it go back; Ironwail uses the whole screen.
// There is no Skill menu, so choosing a map starts it at the current skill.
// Level titles come from the tables above, not each map's worldspawn message,
// and the dots between a name and its title are left out. Mods can't be
// downloaded.
//
// Web-only: while the menu takes taps (Touch_MenuShown) the rows are twice as
// far apart, so fewer show, and the "x-y of n" counter follows the title: at
// the right, the touch Back button covers it.

/** A row of a list menu; a heading, message or blank line isn't selectable */
interface MenuListItem {
  name: string;
  description: string;
  selectable: boolean;
  /** the running map or game, drawn in the other colour */
  active: boolean;
  /** how many selectable rows are above it */
  index: number;
}

interface ListMenu {
  title: string;
  items: MenuListItem[];
  list: menulist_t;
  ticker: menuticker_t;
  prev_cursor: number;
  /** columns for the name, its padding included */
  namecols: number;
  /** selectable rows */
  count: number;
  /** pixels from one row to the next (M_ListMenu_Layout); 0 until set */
  rowheight: number;
}

const LIST_OFS = 32; // pixels from the top of the box to the first row
const LIST_COLS = 38;
const LIST_X = (320 - LIST_COLS * 8) / 2;
const QBAR = "\x1d\x1e\x1f";
const LIST_HEIGHT = 200 - LIST_OFS - 16; // pixels the rows can take
const LIST_ROW = 8;
// For a finger: 24 CSS pixels or more on a landscape phone 300 or more tall.
// A portrait phone's width limits the menu's scale to about 1, so 16 there
const LIST_TOUCH_ROW = 16;

function M_ListMenu_New(title: string, namecols: number): ListMenu {
  const menu: ListMenu = {
    title,
    items: [],
    list: M_List_New(
      (i) => menu.items[i].selectable,
      (i, text) =>
        menu.items[i].name.toLowerCase().includes(text) ||
        menu.items[i].description.toLowerCase().includes(text),
    ),
    ticker: { scroll_time: 0, scroll_wait_time: 1 },
    prev_cursor: 0,
    namecols,
    count: 0,
    rowheight: 0,
  };
  return menu;
}

const mapsmenu = M_ListMenu_New("Levels", 14);
const modsmenu = M_ListMenu_New("Mods", 16);
let m_mods_prevmenu: m_state_t = m_none;
let m_list_realtime = 0;

/** The list menu that is up (Levels or Mods) */
function M_ListMenu() {
  return menu_state.m_state === m_mods ? modsmenu : mapsmenu;
}

function M_ListMenu_Clear(menu: ListMenu) {
  menu.items.length = 0;
  menu.count = 0;
  M_List_ClearSearch(menu.list);
}

function M_ListMenu_Add(
  menu: ListMenu,
  name: string,
  description: string,
  active: boolean,
) {
  menu.items.push({
    name,
    description,
    selectable: true,
    active,
    index: menu.count++,
  });
}

function M_ListMenu_AddDecoration(menu: ListMenu, text: string) {
  menu.items.push({
    name: text,
    description: "",
    selectable: false,
    active: false,
    index: -1,
  });
}

// Puts the box's size and the cursor in order once the items are in
function M_ListMenu_Start(menu: ListMenu, cursor: number) {
  const list = menu.list;
  list.numitems = menu.items.length;
  list.cursor = cursor;
  list.scroll = 0;
  if (cursor < 0) {
    list.cursor = 0;
    M_List_SelectNextActive(list, 0, 1, false);
  }
  menu.rowheight = 0;
  M_ListMenu_Layout(menu);
  menu.prev_cursor = list.cursor;
  M_Ticker_Init(menu.ticker);
  m_list_realtime = host_timing.realtime;
}

// Sizes the box for how it is being used, which can change while it is up
// (the touch overlay appears a frame after a command opens the menu)
function M_ListMenu_Layout(menu: ListMenu) {
  const rowheight = Touch_MenuShown() ? LIST_TOUCH_ROW : LIST_ROW;
  if (rowheight === menu.rowheight) return;

  const list = menu.list;
  menu.rowheight = rowheight;
  list.viewsize = Math.min(
    list.numitems,
    Math.floor(LIST_HEIGHT / rowheight),
  );
  M_List_CenterCursor(list);
}

// The scrollbar's height in 8 pixel cells
function M_ListMenu_Track(menu: ListMenu) {
  return menu.list.viewsize * menu.rowheight / 8;
}

// The box's top, centred in the 320x200 menu
function M_ListMenu_Top(menu: ListMenu) {
  const height = menu.list.viewsize * menu.rowheight + LIST_OFS + 16;
  return ((200 - height) >> 1) & ~7;
}

function M_ListMenu_RowAt(vy: number, slack: number) {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  const row = M_RowAt(
    vy,
    M_ListMenu_Top(menu) + LIST_OFS,
    menu.rowheight,
    Math.min(list.viewsize, list.numitems - list.scroll),
    slack,
  );
  if (row < 0 || !menu.items[list.scroll + row].selectable) return -1;
  return list.scroll + row;
}

// A click or tap on the scrollbar jumps there; one on the dots above or below
// the rows scrolls a page (touch has no wheel)
function M_ListMenu_ClickScroll(vx: number, vy: number) {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  if (list.numitems <= list.viewsize) return false;

  // the bands that page are as tall as a row
  const band = menu.rowheight;
  const top = M_ListMenu_Top(menu) + LIST_OFS;
  const bottom = top + list.viewsize * band;
  if (vy >= top - band && vy < top && list.scroll > 0) {
    M_List_Scroll(list, -list.viewsize);
  } else if (
    vy >= bottom && vy < bottom + band &&
    list.scroll + list.viewsize < list.numitems
  ) {
    M_List_Scroll(list, list.viewsize);
  } else if (vx >= LIST_X + (LIST_COLS - 1) * 8 && vy >= top && vy < bottom) {
    M_List_UseScrollbar(list, vy - top, M_ListMenu_Track(menu));
  } else {
    return false;
  }

  qc_services.S_LocalSound("misc/menu1.wav");
  return true;
}

// Ironwail M_PrintScroll: text too long for width characters goes round
function M_PrintScroll(
  x: number,
  y: number,
  width: number,
  str: string,
  time: number,
  match: string,
) {
  const len = str.length;
  const found = match === "" ? -1 : str.toLowerCase().indexOf(match);
  const scrolling = len > width;
  let ofs = 0;
  if (scrolling) {
    ofs = Math.floor(time * 4) % (len + 5);
    if (ofs < 0) ofs += len + 5;
  }

  for (let i = 0; i < (scrolling ? width : len); i++) {
    const c = ofs < len ? str.charCodeAt(ofs) : " /// ".charCodeAt(ofs - len);
    // the search's match is drawn white (COM_TintSubstring)
    const tint = found >= 0 && ofs >= found && ofs < found + match.length;
    M_DrawCharacter(x + i * 8, y, tint ? c : c | 128);
    if (++ofs >= len + 5) ofs = 0;
  }
}

function M_ListMenu_Draw() {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  const rowheight = menu.rowheight;
  const frametime = Math.max(0, host_timing.realtime - m_list_realtime);
  m_list_realtime = host_timing.realtime;

  M_List_Update(list, frametime);
  if (menu.prev_cursor !== list.cursor) {
    menu.prev_cursor = list.cursor;
    M_Ticker_Init(menu.ticker);
  } else {
    M_Ticker_Update(menu.ticker, frametime);
  }

  const namecols = menu.namecols;
  const desccols = LIST_COLS - 1 - namecols;
  const top = M_ListMenu_Top(menu);
  const y = top + LIST_OFS;
  const bottom = y + list.viewsize * rowheight;
  const match = list.search.toLowerCase();

  M_PrintWhite(LIST_X, top + 8, menu.title);
  M_DrawQuakeBar(LIST_X - 8, top + 16, namecols + 1);
  M_DrawQuakeBar(LIST_X + namecols * 8, top + 16, LIST_COLS + 1 - namecols);

  let first = -1;
  let visible = 0;
  const end = Math.min(list.scroll + list.viewsize, list.numitems);
  for (let idx = list.scroll; idx < end; idx++) {
    const item = menu.items[idx];
    // the text is in the middle of its row
    const iy = y + (idx - list.scroll) * rowheight + ((rowheight - 8) >> 1);

    if (!item.selectable) {
      M_PrintWhite(
        LIST_X + ((LIST_COLS - item.name.length) >> 1) * 8,
        iy,
        item.name,
      );
      continue;
    }

    if (first < 0) first = item.index;
    visible++;

    const mask = item.active ? 128 : 0;
    const found = match === "" ? -1 : item.name.toLowerCase().indexOf(match);
    for (let j = 0; j < namecols - 2 && j < item.name.length; j++) {
      const tint = found >= 0 && j >= found && j < found + match.length;
      M_DrawCharacter(
        LIST_X + j * 8,
        iy,
        item.name.charCodeAt(j) ^ mask ^ (tint ? 128 : 0),
      );
    }
    M_PrintScroll(
      LIST_X + namecols * 8,
      iy,
      desccols,
      item.description,
      idx === list.cursor ? menu.ticker.scroll_time : 0,
      match,
    );

    if (idx === list.cursor) {
      M_DrawCharacter(
        LIST_X - 8,
        iy,
        12 + (Math.floor(host_timing.realtime * 4) & 1),
      );
    }
  }

  const range = (first + 1) + "-" + (first + visible) + " of " + menu.count;
  const shown = visible > 0 ? range : "0 of " + menu.count;
  const countcol = Touch_MenuShown() ?
    menu.title.length + 2 :
    LIST_COLS - shown.length;
  M_Print(LIST_X + countcol * 8, top + 8, shown);

  if (M_List_GetScrollbar(list, M_ListMenu_Track(menu))) {
    M_DrawTextBox(
      LIST_X + (LIST_COLS - 1) * 8 - 4,
      y + m_list_thumb.y - 4,
      0,
      m_list_thumb.height - 1,
    );
    if (list.scroll > 0) M_DrawEllipsisBar(LIST_X, y - 8, LIST_COLS);
    if (list.scroll + list.viewsize < list.numitems) {
      M_DrawEllipsisBar(LIST_X, bottom, LIST_COLS);
    }
  }

  if (list.search !== "") {
    const sy = bottom + 8;
    const text = list.search.slice(-(LIST_COLS - 10));
    M_Print(LIST_X, sy, "Search:");
    M_PrintWhite(LIST_X + 64, sy, text);
    M_DrawCharacter(
      LIST_X + 64 + text.length * 8,
      sy,
      list.search_errtimeout > 0 ? 11 ^ 128 : 11,
    );
  }
}

function M_DrawQuakeBar(x: number, y: number, cols: number) {
  M_DrawCharacter(x, y, 29);
  for (let i = 1; i < cols - 1; i++) M_DrawCharacter(x + i * 8, y, 30);
  M_DrawCharacter(x + (cols - 1) * 8, y, 31);
}

const M_LocalSound = (name: string) => qc_services.S_LocalSound(name);

// The keys both list menus share; true when one was used up
function M_ListMenu_Key(menu: ListMenu, key: number) {
  M_ListMenu_Layout(menu); // PgUp and PgDn move by the rows shown
  if (M_List_Key(menu.list, key, M_LocalSound)) {
    // Ironwail M_List_UpdateMouseSelection: the row now under the mouse
    if (key === K_MWHEELUP || key === K_MWHEELDOWN) {
      menu_calls.M_UpdateHover();
    }
    return true;
  }
  if (M_Ticker_Key(menu.ticker, key, M_LocalSound)) {
    M_List_KeepSearchVisible(menu.list, 1);
    return true;
  }
  // there is no M_Charinput: characters arrive as keys
  if (key >= 32 && key < 127) {
    M_List_Char(menu.list, key, M_LocalSound);
    return true;
  }
  return false;
}

/** The selectable item under the cursor, or null; Enter clears the search */
function M_ListMenu_Choose(menu: ListMenu) {
  M_List_ClearSearch(menu.list);
  const item = menu.items[menu.list.cursor];
  return item !== undefined && item.selectable ? item : null;
}

// Ironwail ExtraMaps_Categorize, as sort keys: add-on maps by start, level,
// end and deathmatch, then id1's by start, episode, end, deathmatch and rest
const MAP_ID_START = 4;

function M_MapType(name: string, base: boolean) {
  const lower = name.toLowerCase();
  if (base) {
    if (lower === "start") return MAP_ID_START;
    if (/^e[1-4]/.test(lower)) return MAP_ID_START + Number(lower[1]);
    if (lower === "end") return MAP_ID_START + 5;
    if (lower.startsWith("dm")) return MAP_ID_START + 6;
    return MAP_ID_START + 7;
  }
  if (/^start|(start|intro)$/.test(lower)) return 0;
  if (lower.endsWith("end")) return 2;
  if (lower.replace(/[0-9]+$/, "").endsWith("dm")) return 3;
  return 1;
}

// The level's title in the game options menu's tables, or ""
function M_MapDescription(name: string, base: boolean) {
  const lower = name.toLowerCase();
  const lq = M_LibreQuake();
  let table: readonly MenuLevel[] = [];
  if (lq !== null && (base || lower.startsWith("lq"))) table = lq.levels;
  else if (base) table = levels;
  else if (com_args_state.hipnotic) table = hipnoticlevels;
  else if (com_args_state.rogue) table = roguelevels;
  for (const level of table) {
    if (level.name === lower) return level.description;
  }
  return "";
}

function M_Maps_Init() {
  M_ListMenu_Clear(mapsmenu);
  M_LibreQuake_Recheck();

  const running = cls.state === 2 ? Host_ClientMapName(cl) : ""; // ca_connected
  const maps = COM_ListMaps()
    // a name that would not survive `map "<name>"` is left out
    // deno-lint-ignore no-control-regex
    .filter((map) => !/["\x00-\x1f]/.test(map.name))
    // Deviation: id1's b_*.bsp are item boxes, not levels. Ironwail lists the
    // ones over 32k, which LibreQuake's are
    .filter((map) => !map.base || !map.name.toLowerCase().startsWith("b_"))
    .map((map) => ({ ...map, type: M_MapType(map.name, map.base) }))
    .sort((a, b) => a.type - b.type); // stable: COM_ListMaps sorts by name

  let cursor = -1;
  let active = -1;
  let prev = -1;
  for (const map of maps) {
    // M_Maps_AddSeparator
    if (prev >= 0 && prev !== map.type && map.type >= MAP_ID_START) {
      if (prev < MAP_ID_START) {
        M_ListMenu_AddDecoration(mapsmenu, "");
        const game = M_LibreQuake() !== null ? "LibreQuake" : "Original Quake";
        M_ListMenu_AddDecoration(
          mapsmenu,
          QBAR + " " + game + " levels " + QBAR,
        );
      }
      M_ListMenu_AddDecoration(mapsmenu, "");
    }
    prev = map.type;

    const isActive = running !== "" && map.name === running;
    const at = mapsmenu.items.length;
    if (isActive && active < 0) active = at;
    if (
      (isActive && !cls.demoplayback) ||
      (cursor < 0 && (map.type === 0 || map.type === MAP_ID_START))
    ) {
      cursor = at;
    }
    M_ListMenu_Add(
      mapsmenu,
      map.name,
      M_MapDescription(map.name, map.base),
      isActive,
    );
  }

  if (mapsmenu.count === 0) M_ListMenu_AddDecoration(mapsmenu, "No maps found");
  M_ListMenu_Start(mapsmenu, cursor >= 0 ? cursor : active);
}

/**
 * Ironwail M_Menu_Maps_f: menu_maps [map]. Deviation: with a map, Ironwail
 * goes on to its Skill menu; here the map is only selected.
 */
function M_Menu_Maps_f(map: string | null = null) {
  setKeyDest(key_menu);
  menu_state.m_state = m_maps;
  menu_state.m_entersound = true;
  M_Maps_Init();

  if (map !== null) {
    const name = map.replace(/\.bsp$/i, "").toLowerCase();
    const at = mapsmenu.items.findIndex(
      (item) => item.selectable && item.name.toLowerCase() === name,
    );
    if (at < 0) {
      Con_Printf('Couldn\'t find map "%s".\n', name);
      return;
    }
    mapsmenu.list.cursor = at;
    M_List_CenterCursor(mapsmenu.list);
  }
}

// The command reads its argument here: the Maps row opens the menu with
// whatever the last command left in Cmd_Argv
function M_MenuMaps_Cmd() {
  M_Menu_Maps_f(Cmd_Argc() >= 2 ? Cmd_Argv(1) : null);
}

// What Ironwail's Skill menu sends, at the current skill
function M_Maps_Launch(name: string) {
  setKeyDest(key_game);
  menu_state.m_state = m_none;
  qc_services.IN_RequestPointerLock();
  if (sv.active) {
    Cbuf_AddText("disconnect\n");
  }
  Cbuf_AddText("maxplayers 1\n");
  Cbuf_AddText("deathmatch 0\n");
  Cbuf_AddText("coop 0\n");
  Cbuf_AddText("campaign 0\n");
  Cbuf_AddText('map "' + name + '"\n');
}

function M_Maps_Key(key: number) {
  if (M_ListMenu_Key(mapsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menu_calls.M_Menu_SinglePlayer_f();
      break;
    case K_ENTER: {
      const item = M_ListMenu_Choose(mapsmenu);
      if (item === null) {
        qc_services.S_LocalSound("misc/menu3.wav");
      } else {
        M_Maps_Launch(item.name);
      }
      break;
    }
  }
}

// Ironwail Modlist_GetFullName, for the directories known here
const MOD_TITLES: Record<string, string> = {
  ad: "Arcane Dimensions",
  copper: "Copper",
  ctf: "Capture the Flag",
  dopa: "Dimension of the Past",
  hipnotic: "Scourge of Armagon",
  mg1: "Dimension of the Machine",
  mg3: "Dimension of the Doomed",
  quoth: "Quoth",
  rogue: "Dissolution of Eternity",
};

function M_Mods_Init() {
  M_ListMenu_Clear(modsmenu);
  M_LibreQuake_Recheck();

  const current = Host_GameName().toLowerCase();
  const names = COM_ListGameDirs();
  // id1 is the way back from a mod
  if (!names.some((name) => name.toLowerCase() === "id1")) names.push("id1");
  names.sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);

  let cursor = -1;
  let others = false;
  for (const name of names) {
    const lower = name.toLowerCase();
    const active = lower === current;
    if (active) cursor = modsmenu.items.length;
    else others = true; // id1 too, which is the way back
    const title = lower === "id1" ?
      (M_LibreQuake() !== null ? "LibreQuake" : "Quake") :
      Object.hasOwn(MOD_TITLES, lower) ?
      MOD_TITLES[lower] :
      "";
    M_ListMenu_Add(modsmenu, name, title, active);
  }

  // Not in Ironwail, whose list also offers downloads: say why there is
  // nothing to choose, and why a choice would be refused (`game` says so only
  // on the console, which the menu hides)
  if (!others) {
    M_ListMenu_AddDecoration(modsmenu, "");
    M_ListMenu_AddDecoration(modsmenu, "No other mods found.");
    M_ListMenu_AddDecoration(modsmenu, "Add a mission pack in Options,");
    M_ListMenu_AddDecoration(modsmenu, "Game data, or open the game with");
    M_ListMenu_AddDecoration(modsmenu, "?game=<directory> in its address.");
  }
  const refusal = Host_GameSwitchRefusal();
  if (refusal !== null) {
    M_ListMenu_AddDecoration(modsmenu, "");
    M_ListMenu_AddDecoration(modsmenu, refusal);
  }

  M_ListMenu_Start(modsmenu, cursor);
}

function M_Menu_Mods_f() {
  m_mods_prevmenu = getKeyDest() === key_menu &&
      menu_state.m_state !== m_mods ?
    menu_state.m_state :
    m_none;
  setKeyDest(key_menu);
  menu_state.m_state = m_mods;
  menu_state.m_entersound = true;
  M_Mods_Init();
}

function M_Mods_Key(key: number) {
  if (M_ListMenu_Key(modsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menu_state.m_state = m_mods_prevmenu;
      if (m_mods_prevmenu === m_none) setKeyDest(key_game);
      qc_services.S_LocalSound("misc/menu2.wav");
      break;
    case K_ENTER: {
      const item = M_ListMenu_Choose(modsmenu);
      if (item === null) {
        qc_services.S_LocalSound("misc/menu3.wav");
        break;
      }
      // the running game needs no command
      if (!item.active) Cbuf_AddText('game "' + item.name + '"\n');
      menu_calls.M_Menu_Main_f();
      break;
    }
  }
}

// Ironwail's Levels and Mods are one list menu
const listMenuMembers: Partial<MenuScreen> = {
  draw: M_ListMenu_Draw,
  rowAt: M_ListMenu_RowAt,
  hover: (row) => {
    M_ListMenu().list.cursor = row;
  },
  click: (row) => {
    M_ListMenu().list.cursor = row;
    menu_calls.M_Keydown(K_ENTER);
  },
  cursor: () => M_ListMenu().list.cursor,
  dense: true,
};

const mapsScreen = M_Screen({ ...listMenuMembers, key: M_Maps_Key });
const modsScreen = M_Screen({ ...listMenuMembers, key: M_Mods_Key });

// VIDEO MENU (stub)

function M_Menu_Video_f() {
  setKeyDest(key_menu);
  menu_state.m_state = m_video;
  menu_state.m_entersound = true;
}

function M_Video_Draw() {
  M_Print(16, 32, "Video settings not available in browser");
}

function M_Video_Key(key: number) {
  if (key === K_ESCAPE) {
    M_Menu_Options_f();
  }
}

// PUBLIC API

export function M_Init() {
  // menu.c starts at the first episode. A host that ran M_Init before (the
  // tests do) may have left the selection past a mission pack's lists
  if (com_args_state.standard_quake === false) {
    startepisode = 0;
    startlevel = 0;
  }

  if (Cvar_FindVar(ui_mouse.name) === null) {
    Cvar_RegisterVariable(ui_mouse);
  }
  if (Cvar_FindVar(scr_menuscale.name) === null) {
    Cvar_RegisterVariable(scr_menuscale);
  }

  Cmd_AddCommand("togglemenu", M_ToggleMenu_f);
  Cmd_AddCommand("menu_main", M_Menu_Main_f);
  Cmd_AddCommand("menu_singleplayer", M_Menu_SinglePlayer_f);
  Cmd_AddCommand("menu_maps", M_MenuMaps_Cmd);
  Cmd_AddCommand("menu_mods", M_Menu_Mods_f);
  Cmd_AddCommand("menu_load", M_Menu_Load_f);
  Cmd_AddCommand("menu_save", M_Menu_Save_f);
  Cmd_AddCommand("menu_multiplayer", M_Menu_MultiPlayer_f);
  Cmd_AddCommand("menu_setup", M_Menu_Setup_f);
  Cmd_AddCommand("menu_options", M_Menu_Options_f);
  Cmd_AddCommand("menu_keys", M_Menu_Keys_f);
  Cmd_AddCommand("menu_video", M_Menu_Video_f);
  Cmd_AddCommand("help", M_Menu_Help_f);
  Cmd_AddCommand("menu_credits", M_Menu_Credits_f);
  Cmd_AddCommand("menu_quit", M_Menu_Quit_f);
  Cmd_AddCommand("menu_lanconfig", M_Menu_LanConfig_f);
  Cmd_AddCommand("menu_gameoptions", M_Menu_GameOptions_f);
}

// MENU SCREENS
//
// One record per m_state: what the dispatchers below (menu.c's M_Keydown and
// M_Draw switches, and the port's mouse, touch and agent ones) do for it. A
// state without a member does nothing there.

interface MenuScreen {
  draw?: () => void;
  key?: (key: number) => void;
  /** the cursor row at menu y, or -1 */
  rowAt: (vy: number, slack: number) => number;
  /**
   * the row under the mouse takes the cursor; M_TouchSelectFirst uses it too,
   * and relies on cursor() to tell whether it did
   */
  hover?: (row: number) => void;
  /** a tap or click on a row */
  click?: (row: number, vx: number) => void;
  /** a tap or click anywhere on a screen that picks no row */
  clickPage?: (vx: number, vy: number) => void;
  cursor?: () => number;
  /** rows under 20 units apart: a tap on another row only selects it */
  dense?: boolean;
  /** the rows as text (M_MenuRows) */
  rows?: () => MenuRow[];
}

M_RegisterMenuCalls({
  M_Menu_Main_f,
  M_Menu_SinglePlayer_f,
  M_Menu_Options_f,
  M_Keydown,
  M_UpdateHover,
});

function M_NoRowAt() {
  return -1;
}

function M_Screen(members: Partial<MenuScreen> = {}): MenuScreen {
  return { rowAt: M_NoRowAt, ...members };
}

// Load and Save share a cursor and a layout
const savegameMembers: Partial<MenuScreen> = {
  rowAt: (vy, slack) => M_RowAt(vy, 32, 8, MAX_SAVEGAMES, slack),
  hover: (row) => {
    load_cursor = row;
  },
  cursor: () => load_cursor,
  dense: true,
};

const menuScreens: Record<m_state_t, MenuScreen> = {
  [m_none]: M_Screen(),
  [m_main]: M_Screen({
    draw: M_Main_Draw,
    key: M_Main_Key,
    rowAt: (vy, slack) =>
      M_RowAt(vy, 32, 20, M_Main_Count() + (M_InGame() ? 1 : 0), slack),
    hover: (row) => {
      m_main_cursor = row;
    },
    click: (row) => {
      m_main_cursor = row;
      M_Main_Key(K_ENTER);
    },
    cursor: () => m_main_cursor,
    rows: M_MainRows,
  }),
  [m_singleplayer]: M_Screen({
    draw: M_SinglePlayer_Draw,
    key: M_SinglePlayer_Key,
    rowAt: (vy, slack) => M_RowAt(vy, 32, 20, SINGLEPLAYER_ITEMS, slack),
    hover: (row) => {
      m_singleplayer_cursor = row;
    },
    click: (row) => {
      m_singleplayer_cursor = row;
      M_SinglePlayer_Key(K_ENTER);
    },
    cursor: () => m_singleplayer_cursor,
    rows: () => [
      M_Row("singleplayer.new_game", "New Game"),
      M_Row("singleplayer.load", "Load"),
      M_Row("singleplayer.save", "Save"),
      M_Row("singleplayer.maps", "Maps"),
    ],
  }),
  [m_load]: M_Screen({
    ...savegameMembers,
    draw: M_Load_Draw,
    key: M_Load_Key,
    click: (row) => {
      load_cursor = row;
      M_Load_Key(K_ENTER);
    },
  }),
  [m_save]: M_Screen({
    ...savegameMembers,
    draw: M_Save_Draw,
    key: M_Save_Key,
    click: (row) => {
      load_cursor = row;
      M_Save_Key(K_ENTER);
    },
  }),
  [m_multiplayer]: M_Screen({
    draw: M_MultiPlayer_Draw,
    key: M_MultiPlayer_Key,
    rowAt: (vy, slack) => M_RowAt(vy, 32, 20, MULTIPLAYER_ITEMS, slack),
    hover: (row) => {
      m_multiplayer_cursor = row;
    },
    click: (row) => {
      m_multiplayer_cursor = row;
      M_MultiPlayer_Key(K_ENTER);
    },
    cursor: () => m_multiplayer_cursor,
    rows: () => [
      M_Row("multiplayer.join", "Join a Game"),
      M_Row("multiplayer.new_game", "New Game"),
      M_Row("multiplayer.setup", "Setup"),
    ],
  }),
  [m_setup]: M_Screen({
    draw: M_Setup_Draw,
    key: M_Setup_Key,
    rowAt: (vy) => M_TableRowAt(vy, setup_cursor_table, NUM_SETUP_CMDS),
    hover: (row) => {
      setup_cursor = row;
    },
    // The name row only takes the cursor: type with the on-screen keyboard
    // button
    click: (row) => {
      setup_cursor = row;
      M_Setup_Key(K_ENTER);
    },
    cursor: () => setup_cursor,
  }),
  [m_net]: M_Screen(),
  [m_options]: M_Screen({
    draw: M_Options_Draw,
    key: M_Options_Key,
    rowAt: (vy, slack) => M_RowAt(vy, 32, 8, OPTIONS_ITEMS, slack),
    hover: (row) => {
      m_options_cursor = row;
    },
    click: (row, vx) => {
      m_options_cursor = row;

      // Tapping on a slider sets it there (Enter only ever raises it)
      if (row >= 4 && row <= 8 && vx >= SLIDER_TAP_LEFT) {
        M_Options_SetSlider(row, M_SliderTapFraction(vx));
        return;
      }

      M_Options_Key(K_ENTER);
    },
    cursor: () => m_options_cursor,
    dense: true,
    rows: () => optionsRows.map(M_OptionsRow),
  }),
  [m_video]: M_Screen({ draw: M_Video_Draw, key: M_Video_Key }),
  [m_keys]: M_Screen({
    draw: M_Keys_Draw,
    key: M_Keys_Key,
    rowAt: (vy, slack) => {
      const row = M_RowAt(
        vy,
        KEYS_TOP,
        8,
        Math.min(KEYS_VIEWSIZE, NUMCOMMANDS - m_keys_scroll),
        slack,
      );
      return row < 0 ? -1 : m_keys_scroll + row;
    },
    hover: (row) => {
      m_keys_cursor = row;
    },
    click: (row) => {
      m_keys_cursor = row;
      M_Keys_Key(K_ENTER);
    },
    cursor: () => m_keys_cursor,
    dense: true,
    rows: () => bindnames.map(M_KeysRow),
  }),
  [m_help]: M_Screen({
    draw: M_Help_Draw,
    key: M_Help_Key,
    // Touch has no arrow keys: a tap on the page turns it
    clickPage: () => M_Help_Key(K_RIGHTARROW),
  }),
  [m_quit]: M_Screen({
    draw: M_Quit_Draw,
    key: M_Quit_Key,
    clickPage: M_Quit_Touch,
    // no cursor: answered with the y and n keys
    rows: () => [M_Row("quit.yes", "y = quit"), M_Row("quit.no", "n = stay")],
  }),
  [m_serialconfig]: M_Screen(),
  [m_modemconfig]: M_Screen(),
  [m_lanconfig]: M_Screen({
    draw: M_LanConfig_Draw,
    key: M_LanConfig_Key,
    rowAt: (vy, slack) => {
      // Room list at y 52, 12px apart, scrolled as M_LanConfig_Draw does
      const start = Math.max(0, slist_cursor - LAN_MAX_VISIBLE + 1);
      const row = M_RowAt(
        vy,
        52,
        12,
        Math.min(LAN_MAX_VISIBLE, slist_rooms.length - start),
        slack,
      );
      return row < 0 ? -1 : start + row;
    },
    // The list scrolls with the cursor, so hovering a scrolled list would
    // move it under the mouse; clicks still select
    hover: (row) => {
      if (slist_rooms.length <= LAN_MAX_VISIBLE) slist_cursor = row;
    },
    click: (row) => {
      slist_cursor = row;
      M_LanConfig_JoinSelected();
    },
    cursor: () => slist_cursor,
    dense: true,
  }),
  [m_gameoptions]: M_Screen({
    draw: M_GameOptions_Draw,
    key: M_GameOptions_Key,
    rowAt: (vy) => M_TableRowAt(vy, gameoptions_cursor_table, NUM_GAMEOPTIONS),
    hover: (row) => {
      gameoptions_cursor = row;
    },
    click: (row) => {
      gameoptions_cursor = row;
      M_GameOptions_Key(K_ENTER);
    },
    cursor: () => gameoptions_cursor,
  }),
  [m_search]: M_Screen(),
  [m_slist]: M_Screen({ cursor: () => slist_cursor }),
  [m_credits]: M_Screen({
    draw: M_Credits_Draw,
    key: M_Credits_Key,
    clickPage: M_Credits_Touch,
  }),
  [m_touch]: touchScreen,
  [m_advanced]: advancedScreen,
  [m_advpage]: advPageScreen,
  [m_maps]: mapsScreen,
  [m_mods]: modsScreen,
};

// M_Keydown
/**
 * Ironwail M_Keydown: only a few navigational keys repeat in menus, which
 * reduces sound spam. Escape is left out (a held Escape would back out of
 * every level and close the menu), and so is a key while it is being bound
 * or is still held from being bound, so the repeat doesn't move the cursor.
 */
export function M_KeyRepeats(key: number) {
  if (bind_grab || key === bind_grab_key) {
    return false;
  }

  return key === K_UPARROW || key === K_DOWNARROW ||
    key === K_LEFTARROW || key === K_RIGHTARROW;
}

export function M_Keydown(key: number) {
  // Ironwail M_Keydown: mouse keys only work with ui_mouse, except while
  // binding a key (they are bound then). The wheel and MOUSE2 map to the
  // keys each menu already handles: Ironwail scrolls its list menus with the
  // wheel, and the port's other menus move the cursor with it.
  const click = m_mouse_click;
  m_mouse_click = false;

  // A fresh press (or another key's repeat) ends the hold on a grabbed key
  if (bind_grab === false) {
    bind_grab_key = -1;
  }

  // Ironwail's list menus scroll with the wheel themselves
  const list = menu_state.m_state === m_maps || menu_state.m_state === m_mods;

  if (bind_grab === false) {
    switch (key) {
      case K_MOUSE1:
        if (ui_mouse.value !== 0 && click === true && m_mouse_valid === true) {
          M_MenuClick(m_mousex, m_mousey);
        }
        return;
      case K_MOUSE2:
      case K_MOUSE4: // Ironwail: the back button goes back too
        if (ui_mouse.value === 0) return;
        key = K_ESCAPE;
        break;
      case K_MWHEELUP:
        if (ui_mouse.value === 0 || menu_state.m_state === m_quit) return; // don't scroll onto YES
        if (menu_state.m_state !== m_keys && !list) key = K_UPARROW;
        break;
      case K_MWHEELDOWN:
        if (ui_mouse.value === 0 || menu_state.m_state === m_quit) return;
        if (menu_state.m_state !== m_keys && !list) key = K_DOWNARROW;
        break;
      default:
        if ((key >= K_MOUSE1 && key <= K_MOUSE3) || key === K_MOUSE5) return;
        break;
    }
  }

  menuScreens[menu_state.m_state].key?.(key);
}

export function M_Draw() {
  if (menu_state.m_state === m_none || getKeyDest() !== key_menu) {
    return;
  }

  if (!m_recursiveDraw) {
    if (scr_state.scr_con_current) {
      qc_services.Draw_ConsoleBackground(_vid.height);
    } else {
      qc_services.Draw_FadeScreen();
    }
  } else {
    m_recursiveDraw = false;
  }

  Draw_SetCanvasScale(M_MenuCanvasScale()); // GL_SetCanvas( CANVAS_MENU )
  try {
    M_DrawState();
  } finally {
    Draw_SetCanvasScale(0);
  }

  if (menu_state.m_entersound) {
    qc_services.S_LocalSound("misc/menu2.wav");
    menu_state.m_entersound = false;
  }
}

// M_Draw's dispatch, drawn on the menu canvas
function M_DrawState() {
  menuScreens[menu_state.m_state].draw?.();
}

// MENU MOUSE AND TOUCH
//
// Ironwail (menu.c M_Mousemove, M_UpdateCursor): the mouse moves the menu
// cursor and MOUSE1 selects. Touch taps and mouse clicks share one hit test:
// a tap or click on a row selects it, as before. Ironwail's M_UpdateCursor
// clamps the mouse to the nearest row, and MOUSE1 then activates the cursor
// row wherever the mouse is; here hover and clicks only act on the row under
// the pointer, and a click outside the 320x200 menu goes back, as taps do.

// Ironwail ui_mouse: 0 ignores the mouse in menus
export const ui_mouse = {
  name: "ui_mouse",
  string: "1",
  value: 1,
  archive: true,
};

// Last mouse position in the 320x200 menu space (Ironwail m_mousex/m_mousey)
let m_mousex = 0;
let m_mousey = 0;
let m_mouse_valid = false;
// Set by M_MouseButton for the mouse key press that follows it. Other
// senders of K_MOUSE1 (the gamepad's right trigger) carry no position.
let m_mouse_click = false;

// M_ToMenuSpace result
let m_vx = 0;
let m_vy = 0;
// The same point on the automatic UI scale's virtual screen, where
// SCR_ModalMessage's YES/NO is drawn
let m_sx = 0;
let m_sy = 0;

/**
 * Maps a point on the element the menu is drawn into (CSS pixels, w x h) to
 * the 320x200 menu space (Ironwail M_Mousemove's CANVAS_MENU transform). The
 * menu is drawn centred in _vid on the menu canvas (scr_menuscale), so
 * drawing x = menu x + (_vid.width - 320) / 2, and the same for y. Returns
 * false when the point is not finite (a zero or missing surface size), so a
 * bad position can't reach a menu cursor.
 */
function M_ToMenuSpace(x: number, y: number, w: number, h: number) {
  m_sx = (x / w) * _vid.width;
  m_sy = (y / h) * _vid.height;

  Draw_SetCanvasScale(M_MenuCanvasScale());
  try {
    m_vx = (x / w) * _vid.width - (_vid.width - 320) / 2;
    m_vy = (y / h) * _vid.height - (_vid.height - 200) / 2;
  } finally {
    Draw_SetCanvasScale(0);
  }

  return Number.isFinite(m_vx) && Number.isFinite(m_vy);
}

// Row of an evenly spaced list under menu y, or -1. Within slack units
// above or below the list, the nearest end row.
function M_RowAt(
  vy: number,
  top: number,
  height: number,
  count: number,
  slack = 0,
) {
  if (count <= 0) {
    return -1;
  }
  const bottom = top + count * height;
  if (vy < top) {
    return vy >= top - slack ? 0 : -1;
  }
  if (vy >= bottom) {
    return vy < bottom + slack ? count - 1 : -1;
  }
  return Math.floor((vy - top) / height);
}

// Row of a cursor table (setup, game options) under menu y, or -1
function M_TableRowAt(vy: number, table: readonly number[], count: number) {
  for (let i = 0; i < count; i++) {
    if (vy >= table[i] - 4 && vy < table[i] + 12) {
      return i;
    }
  }

  return -1;
}

const LAN_MAX_VISIBLE = 8; // rooms M_LanConfig_Draw shows

/**
 * The cursor row of the current menu under a point in menu space, or -1.
 * Rows are the values the menu's cursor takes. slack (menu units) lets a tap
 * just above or below an evenly spaced list take its end row.
 */
export function M_MenuRowAt(vx: number, vy: number, slack = 0) {
  // NaN fails every comparison below, so it would come back as a NaN row
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx < 0 || vx > 320) {
    return -1;
  }

  return menuScreens[menu_state.m_state].rowAt(vy, slack);
}

/** Ironwail M_<menu>_Mousemove: the row under the mouse takes the cursor */
function M_UpdateHover() {
  if (m_mouse_valid === false || bind_grab || ui_mouse.value === 0) {
    return;
  }

  if (menu_state.m_state === m_quit) {
    const choice = SCR_YesNoHit(m_mousex, m_mousey, QUIT_YESNO_X, QUIT_YESNO_Y);
    if (choice >= 0) m_quit_yes = choice === 1;
    return;
  }

  const row = M_MenuRowAt(m_mousex, m_mousey);
  if (row < 0) {
    return;
  }

  menuScreens[menu_state.m_state].hover?.(row);
}

/**
 * Ironwail M_Mousemove. in_web.ts calls this while a menu is up and the
 * pointer is not locked: x, y are relative to the element the menu is drawn
 * into, which is w x h CSS pixels.
 */
export function M_Mousemove(x: number, y: number, w: number, h: number) {
  if (!M_ToMenuSpace(x, y, w, h)) {
    // Forget the last position too, so a MOUSE1 that follows doesn't click
    m_mouse_valid = false;
    return;
  }

  m_mousex = m_vx;
  m_mousey = m_vy;
  m_mouse_valid = true;

  if (Key_ModalActive()) {
    // the choice under the mouse takes the selection
    if (ui_mouse.value !== 0) {
      const choice = SCR_ModalYesNoAt(m_sx, m_sy);
      if (choice >= 0) Key_SetModalYes(choice === 1);
    }

    return;
  }

  M_UpdateHover();
}

/**
 * in_web.ts calls this with the cursor position just before it sends a mouse
 * button key in a menu (Ironwail's in_sdl.c calls M_Mousemove on button
 * events). Only a K_MOUSE1 sent this way clicks at the mouse position.
 */
export function M_MouseButton(x: number, y: number, w: number, h: number) {
  M_Mousemove(x, y, w, h);
  m_mouse_click = true;
}

/**
 * Touch tap (or, while SCR_ModalMessage is up, mouse click) on the menu.
 * Converts element coordinates to the 320x200 menu space and selects there.
 * fromTouch is true when touch.ts passes a finger tap (see M_MenuClick).
 */
export function M_TouchInput(
  touchX: number,
  touchY: number,
  screenWidth: number,
  screenHeight: number,
  fromTouch = false,
): void {
  // If no menu is shown (e.g. during demo playback), show the menu
  if (menu_state.m_state === m_none) {
    M_ToggleMenu_f();
    return;
  }

  if (!M_ToMenuSpace(touchX, touchY, screenWidth, screenHeight)) {
    return;
  }

  const vx = m_vx;
  const vy = m_vy;

  // SCR_ModalMessage is up: no Y key on touch, so a tap on its YES or NO
  // answers it and other taps do nothing. Taps right after the dialog
  // opens are ignored, so a double click on "New Game" can't confirm it.
  if (Key_ModalActive()) {
    if (host_timing.realtime - m_modal_time < MODAL_TOUCH_DELAY) {
      return;
    }

    const choice = SCR_ModalYesNoAt(m_sx, m_sy);
    if (choice < 0) {
      return;
    }

    const k = choice === 1 ? 121 : 110; // 'y' : 'n'
    Key_Event(k, true);
    Key_Event(k, false);
    return;
  }

  M_MenuClick(vx, vy, fromTouch === true);
}

/** A tap or MOUSE1 at a point in menu space. touch is true for a finger tap. */
function M_MenuClick(vx: number, vy: number, touch = false) {
  // Keys menu: the "more" rows above and below the list scroll it a page
  // (touch has no wheel)
  if (menu_state.m_state === m_keys && vx >= 0 && vx <= 320) {
    if (vy >= KEYS_TOP - 8 && vy < KEYS_TOP && m_keys_scroll > 0) {
      M_Keys_Scroll(-KEYS_VIEWSIZE);
      return;
    }

    const bottom = KEYS_TOP + KEYS_VIEWSIZE * 8;
    if (
      vy >= bottom && vy < bottom + 8 &&
      m_keys_scroll + KEYS_VIEWSIZE < NUMCOMMANDS
    ) {
      M_Keys_Scroll(KEYS_VIEWSIZE);
      return;
    }
  }

  // Advanced pages: the same "more" rows page the list
  if (menu_state.m_state === m_advpage && vx >= 0 && vx <= 320) {
    if (vy >= ADV_TOP - 8 && vy < ADV_TOP && adv_scroll > 0) {
      M_AdvPage_Scroll(-ADV_VIEWSIZE);
      return;
    }

    const bottom = ADV_TOP + ADV_VIEWSIZE * 8;
    if (
      vy >= bottom && vy < bottom + 8 && adv_scroll + ADV_VIEWSIZE < adv_count
    ) {
      M_AdvPage_Scroll(ADV_VIEWSIZE);
      return;
    }
  }

  // Click outside menu area acts like pressing escape (go back)
  if (vx < 0 || vx > 320 || vy < 0 || vy > 200) {
    M_Keydown(K_ESCAPE);
    return;
  }

  // The list menus' scrollbar and rows of dots
  if (
    (menu_state.m_state === m_maps || menu_state.m_state === m_mods) &&
    M_ListMenu_ClickScroll(vx, vy)
  ) {
    return;
  }

  const row = M_MenuRowAt(
    vx,
    vy,
    touch && M_IsDenseList() ? TOUCH_ROW_SLACK : 0,
  );

  // Deviation (web-only, docs/mobile-roadmap.md B3): the dense lists' rows
  // are 8 to 12 menu units apart, about as wide as a fingertip on a phone,
  // so a tap that lands on the neighbour must not act on it. A tap on
  // another row only moves the cursor there; a tap on the cursor row acts.
  if (touch && row >= 0 && M_TouchSelectFirst(row)) {
    qc_services.S_LocalSound("misc/menu1.wav");
    return;
  }

  const screen = menuScreens[menu_state.m_state];
  if (screen.clickPage !== undefined) {
    screen.clickPage(vx, vy);
  } else if (row >= 0) {
    screen.click?.(row, vx);
  }
}

// Menu units a tap may land above or below a list and still take its end row
const TOUCH_ROW_SLACK = 4;

// Menus whose rows are under 20 units apart
function M_IsDenseList() {
  return menuScreens[menu_state.m_state].dense === true;
}

// For a tap on row of a dense list: if row is not the cursor row, move the
// cursor there and return true (the tap is used up). Other menus, and taps
// on the cursor row, return false. Not while the keys menu waits for a key
// to bind, and not in a room list long enough to scroll: the list follows
// the cursor, so the second tap would land on another room.
function M_TouchSelectFirst(row: number) {
  const screen = menuScreens[menu_state.m_state];
  if (bind_grab || screen.dense !== true || row === screen.cursor?.()) {
    return false;
  }

  screen.hover?.(row);
  // a scrolled room list doesn't take a hover, so the tap isn't used up
  return screen.cursor?.() === row;
}

// Sliders are drawn at x=220 (end caps at 212 and 300); the thumb moves over
// 72px. Taps from the left cap on map to a position along it.
const SLIDER_TAP_LEFT = 208;

function M_SliderTapFraction(vx: number) {
  return Math.min(Math.max((vx - 220) / ((SLIDER_RANGE - 1) * 8), 0), 1);
}

// Set an Options slider (rows 4 to 8) from a fraction of its range
function M_Options_SetSlider(item: number, r: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  switch (item) {
    case 4: // screen size, 30 to 120 in steps of 10
      Cvar_SetValue("viewsize", 30 + Math.round(r * 9) * 10);
      break;
    case 5: // gamma, 1 (dark) to 0.5 (bright)
      Cvar_SetValue("gamma", Math.round((1 - r * 0.5) * 20) / 20);
      break;
    case 6: // mouse speed, 1 to 11 in steps of 0.5
      Cvar_SetValue("sensitivity", 1 + Math.round(r * 20) / 2);
      break;
    case 7: // music volume
      Cvar_SetValue("bgmvolume", Math.round(r * 10) / 10);
      break;
    case 8: // sound volume
      Cvar_SetValue("volume", Math.round(r * 10) / 10);
      break;
  }
}

// Touch Controls menu: tap or click on row i
function M_Touch_Touch(vx: number, i: number) {
  const item = touchItems[i];
  m_touch_cursor = i;

  if (M_TouchItem_IsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qc_services.S_LocalSound("misc/menu3.wav");
    M_TouchItem_SetFraction(item, M_SliderTapFraction(vx));
  } else {
    M_Touch_Key(K_ENTER);
  }
}

// Quit menu touch: a tap on YES or NO answers. Taps right after the menu
// opens are ignored, so a double tap on "Quit" can't confirm it.
function M_Quit_Touch(vx: number, vy: number) {
  if (host_timing.realtime - m_modal_time < MODAL_TOUCH_DELAY) {
    return;
  }

  const choice = SCR_YesNoHit(vx, vy, QUIT_YESNO_X, QUIT_YESNO_Y);
  if (choice === 1) {
    M_Quit_Key(121); // 'y'
  } else if (choice === 0) {
    M_Quit_Key(110); // 'n'
  }
}

// MENU ROWS
//
// Web-only: the open menu as text, for the agent API (Agent_MenuItems) and for
// anything that mirrors the menu outside the canvas. Built on demand, so a
// caller that polls should not do it every frame.

/** What Enter or left/right does to a row. */
export type MenuRowKind = "button" | "toggle" | "slider" | "choice" | "binding";

/** One row of the open menu. */
export interface MenuRow {
  /**
   * "menu.row" in [a-z0-9_] (safe in a DOM id), stable across releases and
   * independent of the row's position
   */
  id: string;
  /** the visible text (for a menu drawn as pictures, the words in them) */
  label: string;
  kind: MenuRowKind;
  /**
   * What the row shows: "on" or "off", a slider's position in percent (an
   * Advanced page's: its number), a choice's name, the bound keys ("???" for
   * none), or null.
   */
  value: string | null;
}

function M_Row(
  id: string,
  label: string,
  kind: MenuRowKind = "button",
  value: string | null = null,
): MenuRow {
  return { id: id, label: label.trim(), kind: kind, value: value };
}

function M_OnOff(on: number | boolean) {
  return on ? "on" : "off";
}

function M_Percent(r: number) {
  return Math.round(Math.min(Math.max(r, 0), 1) * 100) + "%";
}

function M_MainRows() {
  const rows = M_InGame() ? [M_Row("main.continue", "Continue")] : [];
  rows.push(
    M_Row("main.single_player", "Single Player"),
    M_Row("main.multiplayer", "Multiplayer"),
    M_Row("main.options", "Options"),
    M_Row("main.mods", "Mods"),
    M_Row("main.help", "Help"),
    M_Row("main.quit", "Quit"),
  );
  if (Cmd_Exists(LAUNCHER_COMMAND)) {
    rows.push(M_Row("main.launcher", "Launcher"));
  }
  return rows;
}

function M_OptionsRow(row: OptionsRow) {
  if (row.slider !== undefined) {
    return M_Row(row.id, row.label, "slider", M_Percent(row.slider()));
  }
  if (row.on !== undefined) {
    return M_Row(row.id, row.label, "toggle", M_OnOff(row.on()));
  }
  return M_Row(row.id, row.label);
}

function M_KeysRow([command, label]: string[]) {
  const keys = M_FindKeysForCommand(command);
  let value = "???";
  if (keys[0] !== -1) {
    value = Key_KeynumToString(keys[0]);
    if (keys[1] !== -1) value += " or " + Key_KeynumToString(keys[1]);
  }
  // "+attack" is keys.attack, "impulse 10" keys.impulse_10
  const id = "keys." + command.replace(/^\+/, "").replaceAll(" ", "_");
  return M_Row(id, label, "binding", value);
}

function M_TouchMenuRow(item: TouchItem) {
  const id = "touch." + (item.id ?? item.cvar.replace(/^touch_/, ""));
  if (M_TouchItem_IsSlider(item)) {
    return M_Row(
      id,
      item.label,
      "slider",
      M_Percent(M_TouchItem_Fraction(item)),
    );
  }
  if (item.names !== undefined) {
    const v = Math.trunc(Cvar_VariableValue(item.cvar));
    return M_Row(id, item.label, "choice", item.names[v] ?? String(v));
  }
  if (item.link === true) return M_Row(id, item.label);
  const on = item.get ? item.get() : Cvar_VariableValue(item.cvar);
  return M_Row(id, item.label, "toggle", M_OnOff(on));
}

function M_AdvancedRows() {
  const rows = [];
  for (let i = 0; i < adv_page_count; i++) {
    const title = advancedPages[adv_page_list[i]].title;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    rows.push(M_Row("advanced." + slug, title));
  }
  return rows;
}

function M_AdvPageRows() {
  const rows = [];
  for (let i = 0; i < adv_count; i++) {
    const item = adv_items[i];
    if (item === null) {
      rows.push(M_Row("advpage.reset", ADV_RESET_LABEL));
      continue;
    }
    const kind = M_CvarItem_IsSlider(item) ?
      "slider" :
      item.values !== undefined ?
      "choice" :
      "toggle";
    rows.push(M_Row(
      "advpage." + item.cvar,
      item.label,
      kind,
      M_CvarItem_Format(item, adv_vars[i]!.value), // a row with an item has its cvar
    ));
  }
  return rows;
}

/**
 * The open menu's rows in cursor order (M_AgentState's cursor indexes them):
 * main, single player, multiplayer, quit, options, Customize controls, Touch
 * controls, Advanced and its pages. Null for the other menus.
 */
export function M_MenuRows(): MenuRow[] | null {
  return menuScreens[menu_state.m_state].rows?.() ?? null;
}

/**
 * Web-only: the open menu's cursor row, for src/games/quake/agent/agent_text.ts
 * (M_MenuRows has the
 * rows' text). Rows count as the menu draws them; the main menu's first row is the
 * port's Continue row while in a game.
 */
export function M_AgentState() {
  // Join Game's list cursor isn't reported (m_slist reports it)
  const cursor = menu_state.m_state === m_lanconfig ?
    -1 :
    menuScreens[menu_state.m_state].cursor?.() ?? -1;

  return {
    state: menu_state.m_state,
    cursor: cursor,
    in_game: M_InGame(),
    /** the Customize controls menu takes the next key as a binding */
    grab: menu_state.m_state === m_keys && bind_grab,
  };
}
