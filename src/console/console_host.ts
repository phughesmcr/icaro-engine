/**
 * Instantiable developer console host (`ConsoleHost`) owning scrollback
 * state, `ConsoleBuffer`, `TabCompleter`, `con_notifytime`, printing
 * (`printf`, `dprintf`, `safePrintf`), chat toggles, and DOM-free rendering
 * externals.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import { conDebugPort } from "../platform/ports/condebug_port.ts";
import { URL_SAFE } from "../platform/trust.ts";
import { key_console, key_game, key_message } from "../platform/key_codes.ts";
import { ca_connected, SIGNONS } from "../host/client_port.ts";
import { createKeyState, type KeyState } from "./keys/key_state.ts";
import { createKeyTables, type KeyTables } from "./keys/tables.ts";
import { type ConState, createConState } from "./console_state.ts";
import { sprintf } from "./sprintf.ts";
import { ConsoleBuffer } from "./buffer.ts";
import { TabCompleter } from "./tab_complete.ts";
import {
  conDrawConsole,
  type ConDrawExternals,
  conDrawNotify,
  conNotifyBox,
  conScroll,
  conScrollTop,
  defaultViewportHeightCss,
} from "./console_draw.ts";
import { Cvar, type CvarRegistry } from "./cvar_registry.ts";
import type { CommandSystem } from "./cmd_system.ts";

/**
 * Icaro only: the settings-store key prefix of the text files the player writes
 * from the console, followed by the lowercased file name: condump.txt here and
 * writeconfig's *.cfg (host.ts, which exec reads back, and which puts a game
 * directory other than id1 before the name). They are kept where
 * saves are: browser storage. The
 * headless host's storage is in memory, so they last only for its run.
 */
export const USER_FILE_PREFIX = "icaro_file_";

/** Subset of client static state (`cls`) inspected by the console. */
interface ConClientStatic {
  /** Client connection state (`ca_dedicated`, `ca_disconnected`, `ca_connected`). */
  state: number;
  /** Client signon stage (`SIGNONS` when fully connected and rendering). */
  signon: number;
  /** True while a demo plays back. */
  demoplayback: boolean;
}

/** Video dimensions in pixels. */
interface ConVid {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** External callbacks and state passed to `conSetExternals` or `conInit`. */
export interface ConExternals {
  /** Client connection/signon state (`cls`). */
  cls?: ConClientStatic;
  /** Physical video size fallback when `drawGetVirtualWidth`/`Height` are unset. */
  vid?: ConVid;
  /** Returns virtual 2D width in Quake pixels for line-width calculations. */
  drawGetVirtualWidth?: () => number;
  /** Returns virtual 2D height in Quake pixels for scrollback bounds and notify scaling. */
  drawGetVirtualHeight?: () => number;
  /** Returns browser viewport height in CSS pixels for touch-control notify offset. */
  getViewportHeightCss?: () => number;
  /** Triggers a text file download in the browser for `condump`. */
  downloadTextFile?: (filename: string, text: string) => void;
  /** Returns engine realtime in seconds for notify timestamps and cursor blink. */
  getRealtime?: () => number;
  /** `developer` cvar reference gating `conDPrintf`. */
  developer?: { value: number };
  /** Draws a single 8x8 font glyph at `(x, y)`. */
  drawCharacter?: (x: number, y: number, num: number) => void;
  /** Draws a string at `(x, y)`. */
  drawString?: (x: number, y: number, str: string) => void;
  /** Draws the console background down to `lines` pixels. */
  drawConsoleBackground?: (lines: number) => void;
  /** Sets the alpha of the 2D drawing that follows (fading notify lines). */
  drawSetAlpha?: (alpha: number) => void;
  /** Plays a local UI sound (used for `\x01` chat prefix in `conPrint`). */
  sLocalSound?: (name: string) => void;
}

/** Fully populated external callbacks and state read by `ConsoleHost`. */
interface ConExternalsResolved extends ConDrawExternals {
  /** Client connection/signon state (`cls`). */
  cls: ConClientStatic;
  /** Fallback video dimensions when virtual size getters are unset. */
  realVid: ConVid;
  /** Returns virtual 2D width in Quake pixels. */
  drawGetVirtualWidth: () => number;
  /** Triggers a text file download in the browser for `condump`. */
  downloadTextFile: (filename: string, text: string) => void;
  /** `developer` cvar reference gating `dprintf`. */
  developer: { value: number };
  /** Plays a local UI sound (used for `\x01` chat prefix in `print`), or null. */
  sLocalSound: ((name: string) => void) | null;
}

/** Mutable per-instance runtime flags and hooks owned by `ConsoleHost`. */
interface ConRuntimeState {
  /** Private redraw-suppression guard for `safePrintf` (separate from `scrDisabledForLoading`). */
  safePrint: boolean;
  /** Re-entrancy guard for `printf` -> `updateScreen`. */
  inUpdate: boolean;
  /** Web-only: `apps/headless/agent/types.ts` hook notified on every `print` call. */
  agentHook: ((txt: string) => void) | null;
  /** CSS pixels at the window top covered by touch controls (`touch.ts`). */
  notifyTopCss: number;
}

/** Required sibling subsystems injected into `ConsoleHost`. */
interface ConsoleHostDeps {
  /** Command system used for console command registration and tab completion. */
  cmds: CommandSystem;
  /** Cvar registry used for `con_notifytime` registration and tab completion. */
  cvars: CvarRegistry;
}

/** Minimal game-client callbacks invoked by `ConsoleHost`. */
export interface ConGameClient {
  /** Opens the main menu when closing the console while disconnected (`mMenuMainF`). */
  menuMain(): void;
  /** Ends any active loading plaque when toggling the console (`scrEndLoadingPlaque`). */
  endLoadingPlaque(): void;
  /** Forces an immediate screen update during signon prints (`scrUpdateScreen`). */
  updateScreen(): void;
}

/** Construction options for `ConsoleHost`. */
interface ConsoleHostOptions {
  /** Backing console layout/init state (defaults to a fresh isolated `ConState`). */
  state?: ConState;
  /** Key/edit-line state shared with keyboard input and tab completion (defaults to a fresh isolated `KeyState`). */
  keyState?: KeyState;
  /** Console edit-line ring buffer (defaults to fresh isolated `keyLines`). */
  keyLines?: readonly Uint8Array[];
  /** Keybinding table for `bind`/`unbind` tab completion (defaults to fresh isolated `keybindings`). */
  keyBindings?: readonly (string | null)[];
  /** Returns the active game client for menu/screen callbacks (defaults to returning `null`). */
  getGameClient?: () => ConGameClient | null;
  /** Lists pak/loose files for `map`/`playdemo` tab completion (defaults to returning `[]`). */
  listFiles?: (dir: string, ext: string, minsize: number) => string[];
  /** Writes user files such as `condump.txt` to settings storage (defaults to returning `false`). */
  setSetting?: (key: string, value: string) => boolean;
}

interface GlobalDocumentLike {
  document?: {
    createElement?(tag: string): {
      href: string;
      download: string;
      click(): void;
    };
  } | null;
}

function defaultDownloadTextFile(filename: string, text: string): void {
  const doc = (globalThis as unknown as GlobalDocumentLike).document;
  if (
    typeof doc !== "object" || doc === null ||
    typeof doc.createElement !== "function"
  ) {
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Instantiable Quake developer console host (`WinQuake/console.c`). Wires its
 * own `ConsoleBuffer`, `TabCompleter`, `con_notifytime` cvar, and externals
 * directly to the injected `CommandSystem` and `CvarRegistry`.
 */
export class ConsoleHost {
  /** Backing `ConState` layout and initialization state. */
  readonly state: ConState;
  /** Scrollback ring buffer and notify timestamps owned by this host. */
  readonly buffer: ConsoleBuffer;
  /** Tab completer wired directly to this host's `cmds`, `cvars`, and `safePrintf`. */
  readonly tab: TabCompleter;
  /** Resolved external draw/sound/clock callbacks. */
  readonly ext: ConExternalsResolved;
  /** Mutable runtime flags, agent hook, and touch notify inset. */
  readonly runtime: ConRuntimeState;
  /** `con_notifytime` cvar (seconds to show transparent notify lines). */
  readonly notifytime: Cvar;
  /** Ironwail `console.c`: centred notify lines, and fading them out. */
  readonly notifycenter = new Cvar("con_notifycenter", "0", true);
  readonly notifyfade = new Cvar("con_notifyfade", "0", true);
  readonly notifyfadetime = new Cvar("con_notifyfadetime", "0.5", true);
  /**
   * The most columns of a completion listing; below 1, as many as fit.
   * @see Ironwail Quake/console.c con_maxcols
   */
  readonly maxcols = new Cvar("con_maxcols", "0", true);
  /** Key/edit-line state bound to this console host. */
  readonly keyState: KeyState;
  /** Console edit-line ring buffer bound to this console host. */
  readonly keyLines: readonly Uint8Array[];
  readonly #cmds: CommandSystem;
  readonly #cvars: CvarRegistry;
  readonly #getGameClient: () => ConGameClient | null;
  readonly #setSetting: (key: string, value: string) => boolean;

  /** Creates a `ConsoleHost` bound to `deps.cmds` and `deps.cvars`. */
  constructor(deps: ConsoleHostDeps, options: ConsoleHostOptions = {}) {
    this.#cmds = deps.cmds;
    this.#cvars = deps.cvars;
    this.state = options.state ?? createConState();
    let defaultTables: KeyTables | null = null;
    const getDefaultTables = (): KeyTables => {
      if (defaultTables === null) defaultTables = createKeyTables();
      return defaultTables;
    };
    this.keyState = options.keyState ?? createKeyState();
    this.keyLines = options.keyLines ?? getDefaultTables().keyLines;
    const keyBindings = options.keyBindings ?? getDefaultTables().keybindings;
    this.#getGameClient = options.getGameClient ?? (() => null);
    this.#setSetting = options.setSetting ?? (() => false);
    this.buffer = new ConsoleBuffer();
    this.notifytime = new Cvar(
      "con_notifytime",
      "3",
      false,
      false,
      URL_SAFE,
    );
    const ext: ConExternalsResolved = {
      cls: { state: 0, signon: 0, demoplayback: false },
      realVid: { width: 640, height: 480 },
      drawGetVirtualWidth: (): number => ext.realVid.width,
      drawGetVirtualHeight: (): number => ext.realVid.height,
      getViewportHeightCss: defaultViewportHeightCss,
      downloadTextFile: defaultDownloadTextFile,
      getRealtime: (): number => 0,
      developer: { value: 0 },
      drawCharacter: null,
      drawString: null,
      drawConsoleBackground: null,
      drawSetAlpha: null,
      sLocalSound: null,
    };
    this.ext = ext;
    this.runtime = {
      safePrint: false,
      inUpdate: false,
      agentHook: null,
      notifyTopCss: 0,
    };
    this.tab = new TabCompleter({
      findVar: (name: string) => this.#cvars.findVar(name),
      cvars: () => this.#cvars.state.cvarVars.values(),
      commands: () => this.#cmds.state.cmdFunctions.values(),
      aliases: () => this.#cmds.state.cmdAlias.values(),
      listFiles: options.listFiles ?? (() => []),
      safePrintf: (fmt: string, ...args: unknown[]) =>
        this.safePrintf(fmt, ...args),
      keyState: this.keyState,
      keyLines: this.keyLines,
      keyBindings,
      lineWidth: () => this.state.conLineWidth,
      maxCols: () => this.maxcols.value,
    });
  }

  /** Replaces any provided console external callbacks or state references. */
  setExternals(externals: ConExternals): void {
    if (externals.cls !== undefined) this.ext.cls = externals.cls;
    if (externals.vid !== undefined) this.ext.realVid = externals.vid;
    if (externals.drawGetVirtualWidth !== undefined) {
      this.ext.drawGetVirtualWidth = externals.drawGetVirtualWidth;
    }
    if (externals.drawGetVirtualHeight !== undefined) {
      this.ext.drawGetVirtualHeight = externals.drawGetVirtualHeight;
    }
    if (externals.getViewportHeightCss !== undefined) {
      this.ext.getViewportHeightCss = externals.getViewportHeightCss;
    }
    if (externals.downloadTextFile !== undefined) {
      this.ext.downloadTextFile = externals.downloadTextFile;
    }
    if (externals.getRealtime !== undefined) {
      this.ext.getRealtime = externals.getRealtime;
    }
    if (externals.developer !== undefined) {
      this.ext.developer = externals.developer;
    }
    if (externals.drawCharacter !== undefined) {
      this.ext.drawCharacter = externals.drawCharacter;
    }
    if (externals.drawString !== undefined) {
      this.ext.drawString = externals.drawString;
    }
    if (externals.drawConsoleBackground !== undefined) {
      this.ext.drawConsoleBackground = externals.drawConsoleBackground;
    }
    if (externals.drawSetAlpha !== undefined) {
      this.ext.drawSetAlpha = externals.drawSetAlpha;
    }
    if (externals.sLocalSound !== undefined) {
      this.ext.sLocalSound = externals.sLocalSound;
    }
  }

  /**
   * Toggles the console open or closed (WinQuake / QuakeSpasm `console.c`).
   * When closing while connected, clears the edit line and resets history and
   * tab completion. Closing it returns the scrollback to the bottom.
   */
  toggleConsole(): void {
    const client = this.#getGameClient();
    const keyState = this.keyState;
    if (keyState.keyDest === key_console) {
      this.state.conBackscroll = 0; // johnfitz -- toggleconsole should return you to the bottom of the scrollback
      if (this.ext.cls.state === ca_connected) {
        keyState.keyDest = key_game;

        this.keyLines[keyState.editLine][1] = 0; // clear any typing
        keyState.keyLinePos = 1;
        keyState.historyLine = keyState.editLine; // johnfitz -- it should also return you to the bottom of the command history
        this.resetTabComplete();
      } else if (client !== null) {
        client.menuMain();
      }
    } else {
      keyState.keyDest = key_console;
    }

    if (client !== null) client.endLoadingPlaque();
    this.buffer.clearNotify();
  }

  /** Clears the console scrollback text (`clear` command, WinQuake `console.c`). */
  clear(): void {
    this.buffer.clear();
    this.state.conBackscroll = 0; // johnfitz -- if console is empty, being scrolled up is confusing
  }

  /**
   * Saves the scrollback text to `condump.txt` in settings storage and triggers
   * a browser download (`condump`, QuakeSpasm `console.c` `Con_Dump_f`).
   */
  dump(): void {
    const text = this.buffer.dumpText(this.state);

    if (this.#setSetting(`${USER_FILE_PREFIX}condump.txt`, text) === false) {
      this.printf("ERROR: couldn't open file %s.\n", "condump.txt");
      return;
    }

    this.ext.downloadTextFile("condump.txt", text);

    this.printf("Dumped console text to %s.\n", "condump.txt");
  }

  /** Clears all active top-of-screen notify timestamps (WinQuake `console.c`). */
  clearNotify(): void {
    this.buffer.clearNotify();
  }

  /**
   * Switches keyboard input into global chat, when connected and not playing
   * a demo (`messagemode`).
   * @see QuakeSpasm Quake/console.c Con_MessageMode_f
   */
  messageMode(): void {
    const cls = this.ext.cls;
    if (cls.state !== ca_connected || cls.demoplayback === true) return;
    this.keyState.keyDest = key_message;
    this.keyState.teamMessage = false;
  }

  /**
   * Switches keyboard input into team chat, when connected and not playing a
   * demo (`messagemode2`).
   * @see QuakeSpasm Quake/console.c Con_MessageMode2_f
   */
  messageMode2(): void {
    const cls = this.ext.cls;
    if (cls.state !== ca_connected || cls.demoplayback === true) return;
    this.keyState.keyDest = key_message;
    this.keyState.teamMessage = true;
  }

  /** Reformats the console scrollback buffer if the line width has changed (WinQuake `console.c`). */
  checkResize(): void {
    this.buffer.resize(this.state, this.ext.drawGetVirtualWidth());
  }

  /** Initializes the console buffer, `con_notifytime`, and console commands (WinQuake `console.c`). */
  init(externals?: ConExternals): void {
    if (externals !== undefined) {
      this.setExternals(externals);
    }
    this.buffer.clear();

    this.state.conLineWidth = -1;
    this.checkResize();

    // WinQuake console.c prints before con_initialized = true so the
    // scrollback buffer starts clean.
    this.printf("Console initialized.\n");

    // register our commands
    this.#cvars.registerVariable(this.notifytime);
    this.#cvars.registerVariable(this.notifycenter);
    this.#cvars.registerVariable(this.notifyfade);
    this.#cvars.registerVariable(this.notifyfadetime);
    this.#cvars.registerVariable(this.maxcols);

    this.#cmds.addCommand("toggleconsole", () => this.toggleConsole());
    this.#cmds.addCommand("messagemode", () => this.messageMode());
    this.#cmds.addCommand("messagemode2", () => this.messageMode2());
    this.#cmds.addCommand("clear", () => this.clear());
    this.#cmds.addCommand("condump", () => this.dump());
    this.state.conInitialized = true;
  }

  /** Web-only: registers or clears the agent callback notified on every `print` call. */
  setAgentHook(fn: ((txt: string) => void) | null): void {
    this.runtime.agentHook = fn;
  }

  /** Appends a pre-formatted string directly to the console buffer (WinQuake `console.c`). */
  print(txt: string): void {
    if (this.runtime.agentHook !== null) this.runtime.agentHook(txt);
    this.buffer.print(
      this.state,
      txt,
      this.ext.getRealtime,
      this.ext.sLocalSound,
      this.ext.drawGetVirtualHeight(),
    );
  }

  /**
   * Formats and prints a message to the console (WinQuake `console.c`).
   * Requires `init()` to have run first (`conInitialized` gate) before output
   * writes to the scrollback buffer. Triggers an immediate screen update while
   * signing on unless suppressed by `safePrintf`.
   */
  printf(...args: [fmt: string, ...unknown[]]): void {
    const msg = args.length === 1 ?
      String(args[0]) :
      sprintf(args[0], ...args.slice(1));

    // log all messages to file (-condebug), before the initialized gate
    const logSink = conDebugPort.sink;
    if (logSink !== null) logSink(msg);

    if (this.state.conInitialized === false) {
      return;
    }

    // write it to the scrollable buffer
    this.print(msg);

    // update the screen if the console is displayed
    if (this.ext.cls.signon !== SIGNONS && this.runtime.safePrint === false) {
      // protect against infinite loop if something in scrUpdateScreen calls conPrintf
      if (this.runtime.inUpdate === false) {
        this.runtime.inUpdate = true;
        try {
          const client = this.#getGameClient();
          if (client !== null) client.updateScreen();
        } finally {
          // web: a throw here doesn't end the program (host_guard.ts)
          this.runtime.inUpdate = false;
        }
      }
    }
  }

  /** A `printf` that only shows up if the `developer` cvar is non-zero (WinQuake `Con_DPrintf`). */
  dprintf(...args: [fmt: string, ...unknown[]]): void {
    if (this.ext.developer.value === 0) {
      return; // don't confuse non-developers with techie stuff...
    }

    this.printf(...args);
  }

  /** Prints without triggering a screen redraw (WinQuake `Con_SafePrintf`). */
  safePrintf(...args: [fmt: string, ...unknown[]]): void {
    const prev = this.runtime.safePrint;
    this.runtime.safePrint = true;
    try {
      this.printf(...args);
    } finally {
      this.runtime.safePrint = prev;
    }
  }

  /** Resets the console's tab-completion cycle (QuakeSpasm `console.c`). */
  resetTabComplete(): void {
    this.tab.reset();
  }

  /** Adds a completion candidate to the active tab-completion list (QuakeSpasm `console.c`). */
  addToTabList(name: string, partial: string, type: string | null): void {
    this.tab.add(name, partial, type);
  }

  /** Runs tab completion on the current console edit line (QuakeSpasm / Ironwail `console.c`). */
  tabComplete(): void {
    this.tab.complete();
  }

  /** Scrolls the console back (`lines > 0`) or forward (QuakeSpasm `Con_Scroll`). */
  scroll(lines: number): void {
    conScroll(this.state, this.ext.drawGetVirtualHeight(), lines);
  }

  /** Scrolls back to the oldest text in the scrollback (`Ctrl+Home`). */
  scrollTop(): void {
    conScrollTop(this.buffer, this.state, this.ext.drawGetVirtualHeight());
  }

  /** Keeps notify lines below `cssPx` CSS pixels from the window top. */
  setNotifyTop(cssPx: number): void {
    this.runtime.notifyTopCss = cssPx;
  }

  /** Draws the last few lines of output transparently over the top of the screen. */
  drawNotify(): void {
    conDrawNotify(
      this.buffer,
      this.state,
      this.ext,
      this.runtime.notifyTopCss,
      this.notifytime.value,
      this.keyState,
      Math.max(this.notifyfade.value * this.notifyfadetime.value, 0),
      this.notifycenter.value !== 0,
    );
  }

  /** Draws the console with a solid background and optional typing input line. */
  drawConsole(lines: number, drawinput: boolean): void {
    conDrawConsole(
      this.buffer,
      this.state,
      this.ext,
      lines,
      drawinput,
      this.keyState,
      this.keyLines,
    );
  }

  /** Prints a framed startup notification box to the console (WinQuake `Con_NotifyBox`). */
  notifyBox(text: string): void {
    conNotifyBox((fmt, ...args) => this.printf(fmt, ...args), text);
  }

  /** Resets buffer contents, tab completion, runtime flags, and layout state. */
  reset(): void {
    this.buffer.clear();
    this.buffer.clearNotify();
    this.buffer.current = 0;
    this.buffer.x = 0;
    this.buffer.cr = false;
    this.tab.reset();
    this.tab.clearList();
    this.runtime.safePrint = false;
    this.runtime.inUpdate = false;
    this.runtime.agentHook = null;
    this.runtime.notifyTopCss = 0;
    this.state.conLineWidth = 0;
    this.state.conForcedUp = false;
    this.state.conTotalLines = 0;
    this.state.conBackscroll = 0;
    this.state.conVisLines = 0;
    this.state.conInitialized = false;
    this.state.conNotifyLines = 0;
  }
}
