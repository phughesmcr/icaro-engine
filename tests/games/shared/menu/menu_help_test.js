// Port-inventory gaps G2 (Help screen) and G4 (Game Options frag and time
// limit rows) against WinQuake/menu.c.
import { assertEqual } from "../../../support/assert.js";
import { keyState } from "../../../../src/core/keys/key_state.ts";

const cmd = await import("../../../../src/core/console/cmd.ts");
const cvar = await import("../../../../src/core/console/cvar.ts");
const keys = await import("../../../../src/core/keys/keys.ts");
const input_port = await import("../../../../src/platform/ports/input_port.ts");
import { menu_state } from "../../../../src/games/shared/menu/menu_state.ts";
const menu = await import("../../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const menu_state_ns = await import(
  "../../../../src/games/shared/menu/menu_state.ts"
);
import {
  TC_BindClient,
  TC_SetState,
  TC_StateTest,
} from "../../../support/client_bind.js";
const server = await import("../../../../src/core/server/server.ts");

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
for (const v of [server.fraglimit, server.timelimit, server.teamplay]) {
  if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
}
menu.M_Init();

// Draw stubs: record every pic the menu draws as "name@x,y"
const drawn = [];
let characters = ""; // what the menu printed in text
const pic = (name) => ({ name: name, width: 320, height: 200 });
// as menu.c coordinates: undo the port's centring of the 320x200 menu
const gl_draw = await import("../../../../src/core/draw/gl_draw.ts");
const mx = (x) => x - ((gl_draw.Draw_GetVirtualWidth() - 320) >> 1);
const my = (y) => y - ((gl_draw.Draw_GetVirtualHeight() - 200) >> 1);
const record = (x, y, p) => drawn.push(p.name + "@" + mx(x) + "," + my(y));
const FILE_STATE = {
  cls: { state: 0, demoplayback: false, demonum: -1 },
  sv: { active: false },
  host_timing: { host_time: 0, realtime: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name, fn) => TC_StateTest(name, FILE_STATE, fn);
TC_BindClient({
  Draw_CachePic: pic,
  Draw_Pic: record,
  Draw_TransPic: record,
  Draw_SubPic: (x, y, p, srcY, srcH) =>
    drawn.push(
      p.name + "@" + mx(x) + "," + my(y) + "[" + srcY + "+" + srcH + "]",
    ),
  Draw_Character: (_x, _y, num) => {
    characters += String.fromCharCode(num & 127);
  },
  Draw_FadeScreen: () => {},
});

function draw() {
  drawn.length = 0;
  characters = "";
  menu_dispatch.M_Draw();
  return drawn.slice();
}

// The main menu draws the cursor dot at 32 + cursor * 20 (menu.c M_Main_Draw)
function mainCursor() {
  const dot = draw().find((d) => d.startsWith("gfx/menudot"));
  return (Number(dot.split(",")[1]) - 32) / 20;
}

// gl_draw.ts sizes the 2D screen from window; the menu is left closed
function withMenu(fn) {
  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
  try {
    fn();
  } finally {
    keyState.keyDest = input_port.key_game;
    if (!hadWindow) delete globalThis.window;
  }
}

stateTest(
  "the main menu Help item and the help command open the Help pages",
  () =>
    withMenu(() => {
      cmd.cmdExecuteString("menu_main");
      const rows = draw();
      if (rows.includes("gfx/mainmenu.lmp@72,32[0+60]") === false) {
        throw new Error(
          "main menu draws the PAK item strip, which reads HELP: " +
            rows.join(" "),
        );
      }

      while (mainCursor() !== 4) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_help,
        "Help item opens M_Menu_Help_f",
      );
      assertEqual(
        draw().join(" "),
        "gfx/help0.lmp@0,0",
        "page 0 at the origin",
      );

      // menu.c M_Help_Key: up/right go forward, down/left back, both wrap
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      menu_dispatch.M_Keydown(input_port.K_UPARROW);
      assertEqual(draw()[0], "gfx/help2.lmp@0,0", "two pages on");
      menu_dispatch.M_Keydown(input_port.K_LEFTARROW);
      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      assertEqual(
        draw()[0],
        "gfx/help5.lmp@0,0",
        "wraps back to the last page",
      );
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      assertEqual(
        draw()[0],
        "gfx/help0.lmp@0,0",
        "wraps forward to the first page",
      );

      menu_dispatch.M_Keydown(input_port.K_ESCAPE);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_main,
        "Escape returns to the main menu",
      );

      cmd.cmdExecuteString("help");
      assertEqual(menu_state.m_state, menu_state_ns.m_help, "help command");
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      cmd.cmdExecuteString("help");
      assertEqual(draw()[0], "gfx/help0.lmp@0,0", "reopening starts at page 0");
    }),
);

stateTest(
  "in a game the main menu adds Continue above Help, as a pic from the engine pak or as text",
  () =>
    withMenu(() => {
      // In a game the port adds Continue above the C rows: only that row
      // comes from the engine pak
      TC_SetState({ sv: { active: true } });
      cmd.cmdExecuteString("menu_main");
      // without the engine pak the row is text
      const bare = draw();
      assertEqual(characters.includes("CONTINUE"), true, "text row");
      assertEqual(bare.join().includes("continue"), false, "no pic");
      menu.M_SetContinuePic(pic(menu.M_CONTINUE_PIC));
      const inGame = draw();
      for (
        const want of [
          menu.M_CONTINUE_PIC + "@72,32[0+21]",
          "gfx/mainmenu.lmp@72,52[0+60]",
        ]
      ) {
        if (inGame.includes(want) === false) {
          throw new Error(
            "in-game main menu lacks " + want + ": " + inGame.join(" "),
          );
        }
      }
      while (mainCursor() !== 5) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_help,
        "in game, Help is the sixth row",
      );
    }),
);

stateTest(
  "Credits opens from menu_credits and from the last Options row",
  () =>
    withMenu(() => {
      cmd.cmdExecuteString("menu_credits");
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_credits,
        "the credits screen stays on menu_credits",
      );

      // Port addition: Credits is the last Options row, so mouse and touch
      // players can still reach it
      cmd.cmdExecuteString("menu_options");
      menu_dispatch.M_Keydown(input_port.K_UPARROW); // the cursor starts on row 0, so this wraps to the last row
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_credits,
        "Options last row opens Credits",
      );
      menu_dispatch.M_Keydown(input_port.K_ESCAPE);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_options,
        "Escape returns to Options",
      );
    }),
);

stateTest(
  "the main menu has a Launcher row where menu_launcher is registered",
  () => {
    const hadWindow = "window" in globalThis;
    if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
    let ran = 0;
    try {
      cmd.cmdExecuteString("menu_main");
      draw();
      assertEqual(characters.includes("LAUNCHER"), false, "no row without it");

      cmd.cmdAddCommand("menu_launcher", () => ran++);
      draw();
      assertEqual(characters.includes("LAUNCHER"), true, "the row");
      // below Quit, so the other rows keep their places
      menu_dispatch.M_Keydown(input_port.K_UPARROW);
      while (mainCursor() !== 6) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      cmd.cbufExecute();
      assertEqual(ran, 1, "at once without a game");

      // a game in progress is asked about first
      FILE_STATE.sv.active = true;
      TC_SetState(FILE_STATE);
      cmd.cmdExecuteString("menu_main");
      while (mainCursor() !== 7) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      draw();
      assertEqual(characters.includes("the launcher?"), true, "asks");
      menu_dispatch.M_Keydown("n".charCodeAt(0));
      cmd.cbufExecute();
      assertEqual(ran, 1, "no");
      while (mainCursor() !== 7) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      menu_dispatch.M_Keydown("y".charCodeAt(0));
      cmd.cbufExecute();
      assertEqual(ran, 2, "yes");

      cmd.cmdExecuteString("menu_quit");
      draw();
      assertEqual(characters.includes("to quit?"), true, "Quit asks its own");
      menu_dispatch.M_Keydown(input_port.K_ESCAPE);
    } finally {
      FILE_STATE.sv.active = false;
      cmd.cmdRemoveCommand("menu_launcher");
      if (!hadWindow) delete globalThis.window;
    }
  },
);

stateTest(
  "Game Options has frag limit and time limit rows that step and wrap as in C",
  () => {
    const oldFrag = server.fraglimit.string;
    const oldTime = server.timelimit.string;
    try {
      cvar.cvarSet("fraglimit", "0");
      cvar.cvarSet("timelimit", "0");
      cmd.cmdExecuteString("menu_gameoptions");

      // cursor row 5 is Frag Limit (cursor table y 88), row 6 Time Limit (96)
      for (let i = 0; i < 5; i++) {
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      }
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      assertEqual(server.fraglimit.value, 10, "frag limit steps by 10");
      menu_dispatch.M_Keydown(input_port.K_LEFTARROW);
      menu_dispatch.M_Keydown(input_port.K_LEFTARROW);
      assertEqual(server.fraglimit.value, 100, "below 0 wraps to 100");
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      assertEqual(server.fraglimit.value, 0, "above 100 wraps to 0");

      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      assertEqual(server.timelimit.value, 5, "time limit steps by 5");
      menu_dispatch.M_Keydown(input_port.K_LEFTARROW);
      menu_dispatch.M_Keydown(input_port.K_LEFTARROW);
      assertEqual(server.timelimit.value, 60, "below 0 wraps to 60");
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW);
      assertEqual(server.timelimit.value, 0, "above 60 wraps to 0");

      // nine rows: down three more times wraps back to Begin Game (row 0)
      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
      const oldFragValue = server.fraglimit.value;
      menu_dispatch.M_Keydown(input_port.K_RIGHTARROW); // no-op on Begin Game
      assertEqual(server.fraglimit.value, oldFragValue, "row 0 ignores arrows");
    } finally {
      cvar.cvarSet("fraglimit", oldFrag);
      cvar.cvarSet("timelimit", oldTime);
      keyState.keyDest = input_port.key_game;
    }
  },
);
