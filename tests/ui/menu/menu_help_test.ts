// Port-inventory gaps G2 (Help screen) and G4 (Game Options frag and time
// limit rows) against WinQuake/menu.c.

import { Pak_Write } from "../../../tools/formats/pak.ts";
import type {
  ClientPic,
  ClientServices,
} from "../../../src/game-api/game_module.ts";
import type { GLPic } from "../../../src/platform/ports/draw2d_port.ts";
import {
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../support/assert.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cvar = await import("../../../src/console/cvar.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { menuState } from "../../../src/ui/menu/menu_state.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const { comAddPack, comLoadPackFile } = await import(
  "../../../src/fs/game_files.ts"
);
const { comArgsState } = await import("../../../src/console/args_state.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
import {
  TC_BindClient,
  TC_SetState,
  TC_StateTest,
} from "../../support/client_bind.ts";
import { stubGlobal } from "../../support/stub_global.ts";

await import("../../support/server_calls.ts");
const server = await import("../../../src/sim/rules_cvars.ts");

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
for (const v of [server.fraglimit, server.timelimit, server.teamplay]) {
  if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
}
menu.mInit();

// Draw stubs: record every pic the menu draws as "name@x,y"
const drawn: string[] = [];
let characters = ""; // what the menu printed in text
class NamedPic implements GLPic {
  readonly width = 320;
  readonly height = 200;
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}
const pic = (name: string) => new NamedPic(name);
// as menu.c coordinates: undo the port's centring of the 320x200 menu
const { drawGetVirtualHeight, drawGetVirtualWidth } = await import(
  "../../../src/ui/canvas.ts"
);
const mx = (x: number) => x - ((drawGetVirtualWidth() - 320) >> 1);
const my = (y: number) => y - ((drawGetVirtualHeight() - 200) >> 1);
const record = (x: number, y: number, p: ClientPic) => {
  assertInstanceOf(p, NamedPic);
  drawn.push(p.name + "@" + mx(x) + "," + my(y));
};
const FILE_STATE = {
  cls: { state: 0, demoplayback: false, demonum: -1 },
  sv: { active: false },
  hostTiming: { hostTime: 0, realtime: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void) =>
  TC_StateTest(name, FILE_STATE, fn);
TC_BindClient(
  {
    drawCachePic: pic,
    drawPic: record,
    drawTransPic: record,
    drawSubPic: (x, y, p, srcY, srcH, srcX, srcW) => {
      assertInstanceOf(p, NamedPic);
      drawn.push(
        p.name + "@" + mx(x) + "," + my(y) + "[" + srcY + "+" + srcH +
          (srcW === p.width ? "" : " of " + srcX + "+" + srcW) + "]",
      );
    },
    drawCharacter: (_x, _y, num) => {
      characters += String.fromCharCode(num & 127);
    },
    drawFadeScreen: () => {},
  } satisfies Partial<ClientServices>,
);

function draw() {
  drawn.length = 0;
  characters = "";
  menu_dispatch.mDraw();
  return drawn.slice();
}

// The main menu draws the cursor dot at 32 + cursor * 20 (menu.c M_Main_Draw)
function mainCursor() {
  const dot = draw().find((d) => d.startsWith("gfx/menudot"));
  assertExists(dot);
  return (Number(dot.split(",")[1]) - 32) / 20;
}

// canvas.ts sizes the 2D screen from window; the menu is left closed
function withMenu(fn: () => void): void {
  using _window = stubGlobal("window", { devicePixelRatio: 1 });
  try {
    fn();
  } finally {
    keyState.keyDest = keyCodes.key_game;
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
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_help,
        "Help item opens M_Menu_Help_f",
      );
      assertEqual(
        draw().join(" "),
        "gfx/help0.lmp@0,0",
        "page 0 at the origin",
      );

      // menu.c M_Help_Key: up/right go forward, down/left back, both wrap
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      menu_dispatch.mKeydown(keyCodes.K_UPARROW);
      assertEqual(draw()[0], "gfx/help2.lmp@0,0", "two pages on");
      menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      assertEqual(
        draw()[0],
        "gfx/help5.lmp@0,0",
        "wraps back to the last page",
      );
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      assertEqual(
        draw()[0],
        "gfx/help0.lmp@0,0",
        "wraps forward to the first page",
      );

      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_main,
        "Escape returns to the main menu",
      );

      cmd.cmdExecuteString("help");
      assertEqual(menuState.mState, menu_state_ns.m_help, "help command");
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      cmd.cmdExecuteString("help");
      assertEqual(draw()[0], "gfx/help0.lmp@0,0", "reopening starts at page 0");
    }),
);

stateTest(
  "in a game the main menu adds Continue above Help, as text over a menu it doesn't know",
  () =>
    withMenu(() => {
      TC_SetState({ sv: { active: true } });
      menu.mSetContinuePic(pic(menu.M_CONTINUE_PIC));
      cmd.cmdExecuteString("menu_main");
      const rows = draw();
      assertEqual(characters.includes("CONTINUE"), true, "text row");
      assertEqual(rows.join().includes("continue"), false, "no pic");
      assertEqual(
        rows.includes("gfx/mainmenu.lmp@72,52[0+60]"),
        true,
        "the C rows below it: " + rows.join(" "),
      );
      while (mainCursor() !== 5) {
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(
        menuState.mState,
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
        menuState.mState,
        menu_state_ns.m_credits,
        "the credits screen stays on menu_credits",
      );

      // Port addition: Credits is the last Options row, so mouse and touch
      // players can still reach it
      cmd.cmdExecuteString("menu_options");
      menu_dispatch.mKeydown(keyCodes.K_UPARROW); // the cursor starts on row 0, so this wraps to the last row
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_credits,
        "Options last row opens Credits",
      );
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_options,
        "Escape returns to Options",
      );
    }),
);

stateTest(
  "the main menu has a Launcher row where menu_launcher is registered",
  () => {
    using _window = stubGlobal("window", { devicePixelRatio: 1 });
    let ran = 0;
    try {
      cmd.cmdExecuteString("menu_main");
      draw();
      assertEqual(characters.includes("LAUNCHER"), false, "no row without it");

      cmd.cmdAddCommand("menu_launcher", () => ran++);
      draw();
      assertEqual(characters.includes("LAUNCHER"), true, "the row");
      // below Quit, so the other rows keep their places
      menu_dispatch.mKeydown(keyCodes.K_UPARROW);
      while (mainCursor() !== 6) {
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      cmd.cbufExecute();
      assertEqual(ran, 1, "at once without a game");

      // a game in progress is asked about first
      FILE_STATE.sv.active = true;
      TC_SetState(FILE_STATE);
      cmd.cmdExecuteString("menu_main");
      while (mainCursor() !== 7) {
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      draw();
      assertEqual(characters.includes("the launcher?"), true, "asks");
      menu_dispatch.mKeydown("n".charCodeAt(0));
      cmd.cbufExecute();
      assertEqual(ran, 1, "no");
      while (mainCursor() !== 7) {
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      menu_dispatch.mKeydown("y".charCodeAt(0));
      cmd.cbufExecute();
      assertEqual(ran, 2, "yes");

      cmd.cmdExecuteString("menu_quit");
      draw();
      assertEqual(characters.includes("to quit?"), true, "Quit asks its own");
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    } finally {
      FILE_STATE.sv.active = false;
      cmd.cmdRemoveCommand("menu_launcher");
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
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      assertEqual(server.fraglimit.value, 10, "frag limit steps by 10");
      menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
      menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
      assertEqual(server.fraglimit.value, 100, "below 0 wraps to 100");
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      assertEqual(server.fraglimit.value, 0, "above 100 wraps to 0");

      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      assertEqual(server.timelimit.value, 5, "time limit steps by 5");
      menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
      menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
      assertEqual(server.timelimit.value, 60, "below 0 wraps to 60");
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
      assertEqual(server.timelimit.value, 0, "above 60 wraps to 0");

      // nine rows: down three more times wraps back to Begin Game (row 0)
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
      const oldFragValue = server.fraglimit.value;
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW); // no-op on Begin Game
      assertEqual(server.fraglimit.value, oldFragValue, "row 0 ignores arrows");
    } finally {
      cvar.cvarSet("fraglimit", oldFrag);
      cvar.cvarSet("timelimit", oldTime);
      keyState.keyDest = keyCodes.key_game;
    }
  },
);

// A gfx/mainmenu.lmp whose mMainLetters is `letters`: all transparent but for
// 16 pixels of one row of its E, which are enough to give any CRC
function mainMenu(letters: number): Uint8Array {
  const lmp = new Uint8Array(8 + 240 * 112).fill(255);
  const view = new DataView(lmp.buffer);
  view.setInt32(0, 240, true);
  view.setInt32(4, 112, true);
  for (let bits = 0; bits < 65536; bits++) {
    for (let i = 0; i < 16; i++) {
      lmp[8 + 9 * 240 + 87 + i] = (bits >> i) & 1 ? 7 : 255;
    }
    if (menu.mMainLetters(lmp) === letters) return lmp;
  }
  throw new Error("no picture has the letters " + letters);
}

/** Mounts files as a game's pak, above the ones before, and opens the menu */
function mainRowsWith(files: Record<string, Uint8Array>): string[] {
  const modified = comArgsState.comModified;
  const pak = Pak_Write(
    Object.entries(files).map(([name, data]) => ({ name, data })),
  );
  comAddPack(comLoadPackFile("game.pak", pak.slice().buffer));
  comArgsState.comModified = modified;
  cmd.cmdExecuteString("menu_main");
  return draw();
}

// These mount paks for the rest of the file, each above the last
stateTest(
  "Continue is in the letters of the menu it stands in, or the mod's own picture",
  () =>
    withMenu(() => {
      TC_SetState({ sv: { active: true } });
      menu.mSetContinuePic(pic(menu.M_CONTINUE_PIC));
      const own = new Uint8Array(8);
      const letters = (rows: string[]) =>
        rows.filter((r) => r.includes(" of "));

      let rows = mainRowsWith({
        "gfx/mainmenu.lmp": mainMenu(menu.LETTERS_LIBREQUAKE),
      });
      assertEqual(
        rows.includes(menu.M_CONTINUE_PIC + "@72,32[0+20]"),
        true,
        "LibreQuake: the engine pak's: " + rows.join(" "),
      );
      menu.mSetContinuePic(null);
      draw();
      assertEqual(characters.includes("CONTINUE"), true, "text without it");
      menu.mSetContinuePic(pic(menu.M_CONTINUE_PIC));

      const quake = mainMenu(menu.LETTERS_QUAKE);
      rows = mainRowsWith({ "gfx/mainmenu.lmp": quake });
      assertEqual(characters.includes("CONTINUE"), false, "id's: no text");
      assertEqual(rows.join().includes("continue"), false, "id's: no picture");
      // the C in three parts, then O N T I N U E
      assertEqual(letters(rows).length, 10, "id's letters");
      assertEqual(
        letters(rows)[3],
        "gfx/mainmenu.lmp@91,35[43+13 of 67+21]",
        "the O of OPTIONS",
      );

      // a mod's recoloured menu has the same letters
      const recoloured = quake.map((c, i) => i >= 8 && c !== 255 ? 99 : c);
      rows = mainRowsWith({ "gfx/mainmenu.lmp": recoloured });
      assertEqual(letters(rows).length, 10, "recoloured");

      rows = mainRowsWith({ "gfx/menucontinue.lmp": own });
      assertEqual(
        rows.includes("gfx/menucontinue.lmp@72,32[0+20]"),
        true,
        "the mod's own: " + rows.join(" "),
      );
      assertEqual(letters(rows).length, 0, "instead of the letters");

      // under a mod with a menu of its own, that picture isn't for this menu
      rows = mainRowsWith({ "gfx/mainmenu.lmp": quake });
      assertEqual(rows.join().includes("menucontinue"), false, "another mod's");
    }),
);

stateTest(
  "the Launcher row is a mod's gfx/menulauncher.lmp, or text",
  () =>
    withMenu(() => {
      if (cmd.cmdExists("menu_launcher") === false) {
        cmd.cmdAddCommand("menu_launcher", () => {});
      }
      mainRowsWith({ "a.txt": new Uint8Array(1) });
      assertEqual(characters.includes("LAUNCHER"), true, "text");
      const rows = mainRowsWith({ "gfx/menulauncher.lmp": new Uint8Array(8) });
      assertEqual(characters.includes("LAUNCHER"), false, "no text");
      assertEqual(
        rows.includes("gfx/menulauncher.lmp@72,152[0+20]"),
        true,
        rows.join(" "),
      );
    }),
);

Deno.test("mMainLetters: a picture of another size, or cut short, has none", () => {
  const lmp = mainMenu(menu.LETTERS_QUAKE);
  assertEqual(menu.mMainLetters(lmp), menu.LETTERS_QUAKE, "whole");
  assertEqual(menu.mMainLetters(lmp.subarray(0, 5000)), -1, "cut short");
  assertEqual(menu.mMainLetters(null), -1, "none");
  new DataView(lmp.buffer).setInt32(0, 142, true);
  assertEqual(menu.mMainLetters(lmp), -1, "another width");
});
