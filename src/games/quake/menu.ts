// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c; Ironwail Quake/menu.c
// Quake's menus
// The main, single player, help and credits screens, and what the shared screens
// (src/games/shared/menu_*.ts) take from Quake (quakeMenus). Its levels are in
// menu_levels.ts.

import { CL_NextDemo } from "../../core/client/cl_main.ts";
import { cls } from "../../core/client/client.ts";
import { SCR_ModalMessage } from "../../core/client/gl_screen.ts";
import { Cbuf_AddText, Cmd_AddCommand, Cmd_Exists } from "../../core/cmd.ts";
import { type ClientPic } from "../../core/game_module.ts";
import { host_timing } from "../../core/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../core/keys.ts";
import { COM_FindFile } from "../../core/pak.ts";
import { sv } from "../../core/server/server.ts";
import { Touch_ExitFullscreen } from "../../platform/input_port.ts";
import { advancedScreen, advPageScreen } from "../shared/menu_advanced.ts";
import {
  M_InGame,
  M_InitMenus,
  M_ToggleMenu_f,
} from "../shared/menu_dispatch.ts";
import {
  M_DrawPic,
  M_DrawSubPic,
  M_DrawTextBox,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_RowAt,
} from "../shared/menu_draw.ts";
import { type MenuBind, type MenuGame } from "../shared/menu_game.ts";
import {
  gameOptionsScreen,
  M_GameOptions_ResetLevel,
  M_Menu_GameOptions_f,
} from "../shared/menu_gameoptions.ts";
import {
  lanConfigScreen,
  M_Menu_LanConfig_f,
  slistScreen,
} from "../shared/menu_join.ts";
import {
  keysScreen,
  M_Menu_Keys_f,
  moveBindnames,
} from "../shared/menu_keys.ts";
import {
  M_Maps_SetGame,
  M_Menu_Maps_f,
  M_Menu_Mods_f,
  M_MenuMaps_Cmd,
  mapsScreen,
  modsScreen,
} from "../shared/menu_maps.ts";
import {
  M_Menu_MultiPlayer_f,
  multiplayerScreen,
} from "../shared/menu_multiplayer.ts";
import {
  M_Menu_Options_f,
  M_Menu_Video_f,
  optionsScreen,
  videoScreen,
} from "../shared/menu_options.ts";
import {
  LAUNCHER_COMMAND,
  M_Menu_Quit_f,
  M_Menu_QuitToLauncher_f,
  quitScreen,
} from "../shared/menu_quit.ts";
import {
  loadScreen,
  M_Menu_Load_f,
  M_Menu_Save_f,
  saveScreen,
} from "../shared/menu_save.ts";
import { M_Menu_Setup_f, setupScreen } from "../shared/menu_setup.ts";
import {
  getKeyDest,
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_help,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_maps,
  m_modemconfig,
  m_mods,
  m_multiplayer,
  m_net,
  m_none,
  m_options,
  m_quit,
  M_Row,
  m_save,
  M_Screen,
  m_search,
  m_serialconfig,
  m_setup,
  m_singleplayer,
  m_slist,
  type m_state_t,
  m_touch,
  m_video,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "../shared/menu_state.ts";
import { touchScreen } from "../shared/menu_touch.ts";
import { qc_services } from "../shared/qc_services.ts";
import { MENUPLYR_PIC } from "./assets.ts";
import { quake_args_state } from "./content.ts";
import { quakeMapsMenu, quakeRoomMenu } from "./menu_levels.ts";

// The tests read these as menu.ts's own; the engine imports them from the files
// that define them.
export {
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_help,
  m_keys,
  m_load,
  m_main,
  m_maps,
  m_mods,
  m_multiplayer,
  m_none,
  m_options,
  m_quit,
  m_setup,
  m_singleplayer,
  m_touch,
} from "../shared/menu_state.ts";

export { scr_menuscale } from "../shared/menu_draw.ts";

export { M_NumEpisodes } from "./menu_levels.ts";
export { M_TouchRow } from "../shared/menu_touch.ts";
export { M_StartLevel } from "../shared/menu_gameoptions.ts";
export {
  M_ClearReturnOnError,
  M_ConnectionError,
  M_ShouldReturnOnError,
} from "../shared/menu_join.ts";
export {
  M_AgentState,
  M_Draw,
  M_Keydown,
  M_MenuRowAt,
  M_MenuRows,
  M_MouseButton,
  M_Mousemove,
  M_TouchInput,
  ui_mouse,
} from "../shared/menu_dispatch.ts";

let m_save_demonum = 0;

// MAIN MENU

let m_main_cursor = 0;
// Ironwail's order, with Mods between Options and Help
const MAIN_ITEMS = 6;
// mainmenu.lmp's rows above the Mods row, in pixels
const MAIN_SPLIT = 60;

// The main menu's rows below Continue
function M_Main_Count() {
  return Cmd_Exists(LAUNCHER_COMMAND) ? MAIN_ITEMS + 1 : MAIN_ITEMS;
}
// Whether the content has the two rows Ironwail adds (M_CheckMods)
let m_main_modsgfx = false;

/** The Continue row's picture, in Icaro's engine pak */
export const M_CONTINUE_PIC = "icaro/menu/continue.png";
// decoded by the app (M_LoadPics); null without the engine pak
let m_continue_pic: ClientPic = null;

/** Not in C: sets the picture of the main menu's Continue row. */
export function M_SetContinuePic(pic: ClientPic): void {
  m_continue_pic = pic;
}

/**
 * Not in C: GameClient.loadPics. Without the Continue picture the main menu
 * draws the row as text.
 */
export async function M_LoadPics(
  load: (path: string) => Promise<ClientPic>,
): Promise<void> {
  M_SetContinuePic(await load(M_CONTINUE_PIC));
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
            M_Menu_QuitToLauncher_f();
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
            menu_state.m_modal_time = host_timing.realtime;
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

// PUBLIC API

export function M_Init() {
  M_Maps_SetGame(quakeMapsMenu);
  M_InitMenus(quakeMenus);

  // menu.c starts at the first episode. A host that ran M_Init before (the
  // tests do) may have left the selection past a mission pack's lists
  if (quake_args_state.standard_quake === false) M_GameOptions_ResetLevel();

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
  [m_load]: loadScreen,
  [m_save]: saveScreen,
  [m_multiplayer]: multiplayerScreen,
  [m_setup]: setupScreen,
  [m_net]: M_Screen(),
  [m_options]: optionsScreen,
  [m_video]: videoScreen,
  [m_keys]: keysScreen,
  [m_help]: M_Screen({
    draw: M_Help_Draw,
    key: M_Help_Key,
    // Touch has no arrow keys: a tap on the page turns it
    clickPage: () => M_Help_Key(K_RIGHTARROW),
  }),
  [m_quit]: quitScreen,
  [m_serialconfig]: M_Screen(),
  [m_modemconfig]: M_Screen(),
  [m_lanconfig]: lanConfigScreen,
  [m_gameoptions]: gameOptionsScreen,
  [m_search]: M_Screen(),
  [m_slist]: slistScreen,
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

// QS/Ironwail add the previous-weapon row (impulse 12) and Ironwail the
// weapon rows (impulse 1-8) to id's list. Labels stop before the cursor at
// x 130, so the launchers are shortened.
const bindnames: readonly MenuBind[] = [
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
  ...moveBindnames,
];

/** Quake's menus, for the shared screens. M_Init sets it. */
const quakeMenus: MenuGame = {
  screens: menuScreens,
  M_Menu_Main_f,
  M_Menu_SinglePlayer_f,
  M_Menu_MultiPlayer_f,
  M_Menu_Options_f,
  M_Menu_Credits_f,
  pics: {
    plaque: "gfx/qplaque.lmp",
    options: "gfx/p_option.lmp",
    keys: "gfx/ttl_cstm.lmp",
    load: "gfx/p_load.lmp",
    save: "gfx/p_save.lmp",
    multiplayer: "gfx/p_multi.lmp",
    multiplayer_rows: "gfx/mp_menu.lmp",
    player: MENUPLYR_PIC,
  },
  bindnames,
  rooms: quakeRoomMenu,
};
