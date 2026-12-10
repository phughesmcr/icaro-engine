// Origin: WinQuake/menu.c
// the player Setup menu: name and colours

import { cl_color, cl_name } from "../../../core/client/cl_main.ts";
import { cbufAddText } from "../../../core/console/cmd.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import {
  M_BuildTranslationTable,
  M_DrawCharacter,
  M_DrawPic,
  M_DrawTextBox,
  M_DrawTransPic,
  M_DrawTransPicTranslate,
  M_Print,
  M_TableRowAt,
} from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import {
  M_Screen,
  m_setup,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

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

export function M_Menu_Setup_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_setup;
  menu_state.m_entersound = true;

  // Initialize from current values
  setup_myname = cl_name.string;
  setup_top = setup_oldtop = (cl_color.value | 0) >> 4;
  setup_bottom = setup_oldbottom = (cl_color.value | 0) & 15;
}

function M_Setup_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.multiplayer);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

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
  const menuplyr = qc_services.Draw_CachePic(menu_game.pics.player);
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
      menu_game.M_Menu_MultiPlayer_f();
      break;
    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      setup_cursor--;
      if (setup_cursor < 0) {
        setup_cursor = NUM_SETUP_CMDS - 1;
      }
      break;
    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      setup_cursor++;
      if (setup_cursor >= NUM_SETUP_CMDS) {
        setup_cursor = 0;
      }
      break;
    case K_LEFTARROW:
      if (setup_cursor < 1) {
        return;
      }
      qc_services.sLocalSound("misc/menu3.wav");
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
      qc_services.sLocalSound("misc/menu3.wav");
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
        qc_services.sLocalSound("misc/menu3.wav");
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
        cbufAddText('name "' + setup_myname + '"\n');
      }
      if (setup_top !== setup_oldtop || setup_bottom !== setup_oldbottom) {
        cbufAddText("color " + setup_top + " " + setup_bottom + "\n");
      }
      menu_state.m_entersound = true;
      menu_game.M_Menu_MultiPlayer_f();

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

export const setupScreen: MenuScreen = M_Screen({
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
});
