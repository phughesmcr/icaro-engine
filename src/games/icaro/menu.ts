// Origin: Icaro; WinQuake/menu.c
// Icaro's menus: one main menu that starts, loads and saves a game itself, the
// credits, and what the shared screens (src/games/shared/menu_*.ts) take from
// the game (icaroMenus). The pictures are Icaro's base's (base/gen/menus.js).

import { Cmd_AddCommand, Cmd_Exists } from "../../core/console/cmd.ts";
import type { ClientPic } from "../../core/game/game_module.ts";
import { host_timing } from "../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../core/keys/keys.ts";
import { COM_FindFile, COM_ListMaps } from "../../core/pak/pak.ts";
import { localServer } from "../../core/host/local_server.ts";
import { advancedScreen, advPageScreen } from "../shared/menu/menu_advanced.ts";
import {
  M_InGame,
  M_InitMenus,
  M_ToggleMenu_f,
} from "../shared/menu/menu_dispatch.ts";
import {
  M_DrawPic,
  M_DrawSubPic,
  M_DrawTextBox,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_RowAt,
} from "../shared/menu/menu_draw.ts";
import type {
  MenuEpisode,
  MenuGame,
  MenuLevel,
  RoomMenuGame,
} from "../shared/menu/menu_game.ts";
import {
  gameOptionsScreen,
  M_Menu_GameOptions_f,
} from "../shared/menu/menu_gameoptions.ts";
import {
  lanConfigScreen,
  M_Menu_LanConfig_f,
  slistScreen,
} from "../shared/menu/menu_join.ts";
import {
  keysScreen,
  M_Menu_Keys_f,
  moveBindnames,
} from "../shared/menu/menu_keys.ts";
import {
  M_Main_Close,
  M_Main_Continue,
  M_Main_Launcher,
  M_Main_Open,
  M_Main_Quit,
  M_NewGame,
} from "../shared/menu/menu_main.ts";
import {
  M_Menu_MultiPlayer_f,
  multiplayerScreen,
} from "../shared/menu/menu_multiplayer.ts";
import {
  M_Menu_Options_f,
  M_Menu_Video_f,
  optionsScreen,
  videoScreen,
} from "../shared/menu/menu_options.ts";
import {
  LAUNCHER_COMMAND,
  M_Menu_Quit_f,
  quitScreen,
} from "../shared/menu/menu_quit.ts";
import {
  loadScreen,
  M_Menu_Load_f,
  M_Menu_Save_f,
  saveScreen,
} from "../shared/menu/menu_save.ts";
import { M_Menu_Setup_f, setupScreen } from "../shared/menu/menu_setup.ts";
import {
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_multiplayer,
  m_options,
  m_quit,
  M_Row,
  m_save,
  M_Screen,
  m_setup,
  m_slist,
  m_touch,
  m_video,
  menu_state,
  setKeyDest,
} from "../shared/menu/menu_state.ts";
import { touchScreen } from "../shared/menu/menu_touch.ts";
import { qc_services } from "../shared/qc_services.ts";
import { PLAYER_PIC } from "./assets.ts";

// MAIN MENU

const PLAQUE_PIC = "gfx/qplaque.lmp";
const TITLE_PIC = "gfx/ttl_main.lmp";
/** mainRows' labels as one picture, a row every ROW_HEIGHT pixels */
const ROWS_PIC = "gfx/icaro_main.lmp";
const ROWS_TOP = 32;
const ROW_HEIGHT = 20;

interface MainRow {
  id: string;
  label: string;
  shown(): boolean;
  run(): void;
}

const always = () => true;

/** In the order of ROWS_PIC. */
const mainRows: readonly MainRow[] = [
  {
    id: "main.continue",
    label: "Continue",
    shown: M_InGame,
    run: M_Main_Continue,
  },
  { id: "main.new_game", label: "New Game", shown: always, run: M_NewGame },
  { id: "main.load", label: "Load", shown: always, run: M_Menu_Load_f },
  {
    id: "main.save",
    label: "Save",
    // M_Menu_Save_f opens nothing without a single player game
    shown: () => localServer().active && localServer().maxClients === 1,
    run: M_Menu_Save_f,
  },
  {
    id: "main.rooms",
    label: "Rooms",
    shown: always,
    run: M_Menu_MultiPlayer_f,
  },
  {
    id: "main.options",
    label: "Options",
    shown: always,
    run: M_Menu_Options_f,
  },
  { id: "main.quit", label: "Quit", shown: always, run: M_Main_Quit },
  {
    id: "main.launcher",
    label: "Launcher",
    shown: () => Cmd_Exists(LAUNCHER_COMMAND),
    run: M_Main_Launcher,
  },
];

// the mainRows that show, from the top (M_Main_Count)
const shown = new Uint8Array(mainRows.length);
let m_main_cursor = 0;
// null for a game without it: the rows are text then
let m_main_rowspic: ClientPic = null;

/** Fills `shown`, keeps the cursor on a row, and returns how many show. */
function M_Main_Count(): number {
  let count = 0;
  for (let i = 0; i < mainRows.length; i++) {
    if (mainRows[i].shown()) shown[count++] = i;
  }
  if (m_main_cursor >= count) m_main_cursor = count - 1;
  return count;
}

export function M_Menu_Main_f(): void {
  M_Main_Open();
  // Draw_CachePic prints each time it misses, so look before drawing
  m_main_rowspic = COM_FindFile(ROWS_PIC) !== null ?
    qc_services.Draw_CachePic(ROWS_PIC) :
    null;
}

function M_Main_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(PLAQUE_PIC));
  const title = qc_services.Draw_CachePic(TITLE_PIC);
  if (title !== null) M_DrawPic((320 - title.width) / 2, 4, title);

  const count = M_Main_Count();
  for (let i = 0; i < count; i++) {
    const y = ROWS_TOP + i * ROW_HEIGHT;
    if (m_main_rowspic !== null) {
      M_DrawSubPic(72, y, m_main_rowspic, shown[i] * ROW_HEIGHT, ROW_HEIGHT);
    } else {
      M_Print(74, y + 6, mainRows[shown[i]].label);
    }
  }

  const f = Math.floor(host_timing.host_time * 10) % 6;
  M_DrawTransPic(
    54,
    ROWS_TOP + m_main_cursor * ROW_HEIGHT,
    qc_services.Draw_CachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

function M_Main_Key(key: number) {
  const count = M_Main_Count();

  switch (key) {
    case K_ESCAPE:
      M_Main_Close();
      break;

    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_main_cursor = (m_main_cursor + 1) % count;
      break;

    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_main_cursor = (m_main_cursor + count - 1) % count;
      break;

    case K_ENTER:
      menu_state.m_entersound = true;
      mainRows[shown[m_main_cursor]].run();
      break;
  }
}

const mainScreen = M_Screen({
  draw: M_Main_Draw,
  key: M_Main_Key,
  rowAt: (vy, slack) =>
    M_RowAt(vy, ROWS_TOP, ROW_HEIGHT, M_Main_Count(), slack),
  hover: (row) => {
    m_main_cursor = row;
  },
  click: (row) => {
    m_main_cursor = row;
    M_Main_Key(K_ENTER);
  },
  cursor: () => m_main_cursor,
  rows: () =>
    mainRows.filter((row) => row.shown()).map((row) =>
      M_Row(row.id, row.label)
    ),
});

// CREDITS

const SOURCE_URL = "https://github.com/phughesmcr/icaro-engine";
const SOURCE_TOP = 148;

function M_OpenSource() {
  if (typeof window !== "undefined") window.open(SOURCE_URL, "_blank");
}

function M_Menu_Credits_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_credits;
  menu_state.m_entersound = true;
}

function M_Credits_Draw() {
  M_DrawTextBox(0, 16, 38, 18);
  M_PrintWhite(16, 32, "Icaro Engine");
  M_Print(16, 48, "Based on three-quake by mrdoob");
  M_PrintWhite(16, 68, "With code from");
  M_Print(16, 80, "Quake, by id Software");
  M_Print(16, 90, "QuakeSpasm and Ironwail");
  M_PrintWhite(16, 110, "Colours");
  M_Print(16, 122, "LibreQuake's palette");
  M_PrintWhite(16, SOURCE_TOP, "Source code");
  M_Print(16, SOURCE_TOP + 10, "github.com/phughesmcr/icaro-engine");
}

function M_Credits_Key(key: number) {
  if (key === K_ESCAPE) M_Menu_Options_f(); // its Credits row opened this
  else if (key === K_ENTER) M_OpenSource();
}

const creditsScreen = M_Screen({
  draw: M_Credits_Draw,
  key: M_Credits_Key,
  clickPage: (_vx, vy) => M_Credits_Key(vy >= SOURCE_TOP ? K_ENTER : K_ESCAPE),
});

// ROOMS

// The levels a room can start on: every map in the mounted paks, so a game
// needs no list of its own. One episode holds them all.
let levels: MenuLevel[] = [];
const episode: MenuEpisode = {
  description: "All levels",
  firstLevel: 0,
  levels: 0,
};
const episodes: readonly MenuEpisode[] = [episode];
const teamplayNames = ["Off", "No Friendly Fire", "Friendly Fire"];

/** A new game's map is first, then the rest by name. */
function M_Rooms_ListLevels() {
  // 0: the base's maps are smaller than Quake's item models, which the default
  // size leaves out, so those go by their names here
  const names = COM_ListMaps(0).map((map) => map.name)
    .filter((name) => name !== "start" && /^(?!b_)[\w-]+$/i.test(name));
  levels = ["start", ...names].map((name) => ({ name, description: "" }));
  episode.levels = levels.length;
}

const icaroRooms: RoomMenuGame = {
  recheck: M_Rooms_ListLevels,
  episodes: () => episodes,
  numEpisodes: () => episodes.length,
  level: (index) => levels[index],
  teamplayNames: () => teamplayNames,
};

// WHAT THE SHARED SCREENS TAKE

const icaroMenus: MenuGame = {
  screens: {
    [m_main]: mainScreen,
    [m_load]: loadScreen,
    [m_save]: saveScreen,
    [m_multiplayer]: multiplayerScreen,
    [m_setup]: setupScreen,
    [m_options]: optionsScreen,
    [m_video]: videoScreen,
    [m_keys]: keysScreen,
    [m_quit]: quitScreen,
    [m_lanconfig]: lanConfigScreen,
    [m_gameoptions]: gameOptionsScreen,
    [m_slist]: slistScreen,
    [m_credits]: creditsScreen,
    [m_touch]: touchScreen,
    [m_advanced]: advancedScreen,
    [m_advpage]: advPageScreen,
  },
  M_Menu_Main_f,
  // Load and Save are the main menu's own rows
  M_Menu_SinglePlayer_f: M_Menu_Main_f,
  M_Menu_MultiPlayer_f,
  M_Menu_Options_f,
  M_Menu_Credits_f,
  pics: {
    plaque: PLAQUE_PIC,
    options: "gfx/p_option.lmp",
    keys: "gfx/ttl_cstm.lmp",
    load: "gfx/p_load.lmp",
    save: "gfx/p_save.lmp",
    multiplayer: "gfx/ttl_rooms.lmp",
    multiplayer_rows: "gfx/mp_menu.lmp",
    player: PLAYER_PIC,
  },
  bindnames: [["+attack", "attack"], ...moveBindnames],
  rooms: icaroRooms,
};

/** GameClient.initMenus */
export function M_Init(): void {
  M_InitMenus(icaroMenus);
  M_Rooms_ListLevels();

  Cmd_AddCommand("togglemenu", M_ToggleMenu_f);
  Cmd_AddCommand("menu_main", M_Menu_Main_f);
  Cmd_AddCommand("menu_load", M_Menu_Load_f);
  Cmd_AddCommand("menu_save", M_Menu_Save_f);
  Cmd_AddCommand("menu_multiplayer", M_Menu_MultiPlayer_f);
  Cmd_AddCommand("menu_setup", M_Menu_Setup_f);
  Cmd_AddCommand("menu_options", M_Menu_Options_f);
  Cmd_AddCommand("menu_keys", M_Menu_Keys_f);
  Cmd_AddCommand("menu_video", M_Menu_Video_f);
  Cmd_AddCommand("menu_credits", M_Menu_Credits_f);
  Cmd_AddCommand("menu_quit", M_Menu_Quit_f);
  Cmd_AddCommand("menu_lanconfig", M_Menu_LanConfig_f);
  Cmd_AddCommand("menu_gameoptions", M_Menu_GameOptions_f);
}
