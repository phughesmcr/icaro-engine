// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const cmd = await import("../src/core/cmd.ts");
const keys = await import("../src/core/keys.ts");
import { menu_state } from "../src/games/quake/menu_state.ts";
const menu = await import("../src/games/quake/menu.ts");
import { key_state } from "../src/core/key_state.ts";
import { TC_BindClient } from "./client_bind.js";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("load menu discovers and opens browser save slots", () => {
  const oldStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const oldWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "window",
  );
  const saved = new Map();
  const comment = "THE_NECROPOLIS_KILLS_12_15_____________";
  saved.set("quake_save_s0", "5\n" + comment + "\nrest");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key) {
        return saved.has(key) ? saved.get(key) : null;
      },
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { devicePixelRatio: 1 },
  });

  key_state.key_dest = keys.key_game;
  let loadedSlot = null;
  const glyphs = [];

  try {
    cmd.Cbuf_Init();
    cmd.Cmd_Init();
    cmd.Cmd_AddCommand("load", () => {
      loadedSlot = cmd.Cmd_Argv(1);
    });
    menu.M_Init();
    TC_BindClient({
      Draw_CachePic: () => ({ width: 0, height: 0 }),
      Draw_Character: (x, y, code) => {
        if (y === 52 && x >= 16 && x < 16 + 39 * 8) {
          glyphs.push(code - 128);
        }
      },
      S_LocalSound: () => {},
      IN_RequestPointerLock: () => {},
    });

    cmd.Cmd_ExecuteString("menu_load");
    assertEqual(menu_state.m_state, menu.m_load, "load menu state");
    assertEqual(key_state.key_dest, keys.key_menu, "load menu key destination");
    menu.M_Draw();
    const drawnComment = String.fromCharCode(...glyphs.slice(0, 39));
    assertEqual(drawnComment, comment.replace(/_/g, " "), "save comment text");

    menu.M_Keydown(keys.K_ENTER);
    cmd.Cbuf_Execute();
    assertEqual(loadedSlot, "s0", "selected save slot");
    assertEqual(menu_state.m_state, menu.m_none, "closed load menu state");
    assertEqual(key_state.key_dest, keys.key_game, "game key destination");
  } finally {
    if (oldStorageDescriptor === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorageDescriptor);
    }
    if (oldWindowDescriptor === undefined) {
      delete globalThis.window;
    } else {
      Object.defineProperty(globalThis, "window", oldWindowDescriptor);
    }
  }
});
