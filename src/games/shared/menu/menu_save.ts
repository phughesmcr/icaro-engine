// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c
// the Load and Save menus

import { cl } from "../../../core/client/client.ts";
import { SCR_BeginLoadingPlaque } from "../../../core/draw/gl_screen.ts";
import { cbufAddText } from "../../../core/console/cmd.ts";
import { SAVEGAME_COMMENT_LENGTH } from "../../../core/common/engine_defs.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import { localServer } from "../../../core/host/local_server.ts";
import { Storage_GetSetting } from "../../../platform/ports/storage_port.ts";
import { M_DrawCharacter, M_DrawPic, M_Print, M_RowAt } from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import {
  m_load,
  m_none,
  m_save,
  M_Screen,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

// LOAD/SAVE MENU

let load_cursor = 0;
const MAX_SAVEGAMES = 20; // QuakeSpasm and Ironwail menu.c (id: 12)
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

export function M_Menu_Load_f(): void {
  menu_state.m_entersound = true;
  menu_state.m_state = m_load;
  setKeyDest(key_menu);
  M_ScanSaves();
}

export function M_Menu_Save_f(): void {
  if (!localServer().active) {
    return;
  }
  if (cl.intermission !== 0) {
    return;
  }
  if (localServer().maxClients !== 1) {
    return;
  }

  menu_state.m_entersound = true;
  menu_state.m_state = m_save;
  setKeyDest(key_menu);
  M_ScanSaves();
}

function M_Load_Draw() {
  const p = qc_services.Draw_CachePic(menu_game.pics.load);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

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
  const p = qc_services.Draw_CachePic(menu_game.pics.save);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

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
      menu_game.M_Menu_SinglePlayer_f();
      break;
    case K_ENTER:
      qc_services.sLocalSound("misc/menu2.wav");
      if (!loadable[load_cursor]) {
        return;
      }
      menu_state.m_state = m_none;
      setKeyDest(key_game);
      qc_services.IN_RequestPointerLock();
      SCR_BeginLoadingPlaque();
      cbufAddText("load s" + load_cursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      load_cursor--;
      if (load_cursor < 0) {
        load_cursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.sLocalSound("misc/menu1.wav");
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
      menu_game.M_Menu_SinglePlayer_f();
      break;
    case K_ENTER:
      menu_state.m_state = m_none;
      setKeyDest(key_game);
      cbufAddText("save s" + load_cursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      load_cursor--;
      if (load_cursor < 0) {
        load_cursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      load_cursor++;
      if (load_cursor >= MAX_SAVEGAMES) {
        load_cursor = 0;
      }
      break;
  }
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

export const loadScreen: MenuScreen = M_Screen({
  ...savegameMembers,
  draw: M_Load_Draw,
  key: M_Load_Key,
  click: (row) => {
    load_cursor = row;
    M_Load_Key(K_ENTER);
  },
});

export const saveScreen: MenuScreen = M_Screen({
  ...savegameMembers,
  draw: M_Save_Draw,
  key: M_Save_Key,
  click: (row) => {
    load_cursor = row;
    M_Save_Key(K_ENTER);
  },
});
