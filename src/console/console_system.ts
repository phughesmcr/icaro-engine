/**
 * Composable container (`ConsoleSystem`) wiring `CommandSystem`
 * and `ConsoleHost` into a single isolated instance, plus `defaultConsole`, the
 * sole default instance backing the C-named facades (`cmd.ts`, `cvar.ts`,
 * `console.ts`).
 *
 * Origin: Icaro
 *
 * @module
 */

import { storageSetSetting } from "../platform/ports/storage_port.ts";
import { conDPrintf, conPrintf } from "./print.ts";
import { comArgsState } from "./args_state.ts";
import { clientHostState } from "../host/client_port.ts";
import { gameClientState } from "../host/game_client.ts";
import { type KeyState, keyState } from "./keys/key_state.ts";
import { comListFiles, comLoadFileAsString } from "../fs/game_files.ts";
import { type CmdState, cmdState, createCmdState } from "./cmd_state.ts";
import { cvarState } from "./cvar_state.ts";
import { type ConState, conState, createConState } from "./console_state.ts";
import {
  type CmdClientHost,
  type CmdComArgsState,
  CommandSystem,
} from "./cmd_system.ts";
import { type ConGameClient, ConsoleHost } from "./console_host.ts";

/** Construction options for `ConsoleSystem`. */
interface ConsoleSystemOptions {
  /** Backing command state (defaults to a fresh isolated `CmdState`). */
  cmdState?: CmdState;
  /** Backing console state (defaults to a fresh isolated `ConState`). */
  conState?: ConState;
  /** Output sink for command and cvar diagnostics (defaults to this instance's `con.printf`). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Developer output sink for command and cvar diagnostics (defaults to this instance's `con.dprintf`). */
  dprintf?: (fmt: string, ...args: unknown[]) => void;
  /**
   * Output sink for listings that must not redraw the screen (`Con_SafePrintf`: `cmdlist`,
   * `alias`, `apropos`, `cvarlist`). Defaults to `printf` when that is injected, else this instance's `con.safePrintf`.
   */
  safePrintf?: (fmt: string, ...args: unknown[]) => void;
  /** Loads a script file for `exec` (defaults to returning `null`). */
  loadFileAsString?: (path: string) => string | null;
  /** Returns the active client host for `forwardToServer` (defaults to returning `null`). */
  getClientHost?: () => CmdClientHost | null;
  /** Command-line arguments read by `stuffcmds` (defaults to an empty argument vector). */
  comArgs?: CmdComArgsState;
  /** Key/edit-line state shared with keyboard input and tab completion (defaults to a fresh isolated `KeyState`). */
  keyState?: KeyState;
  /** Returns the active game client for menu/screen callbacks (defaults to returning `null`). */
  getGameClient?: () => ConGameClient | null;
  /** Lists pak/loose files for `map`/`playdemo` tab completion (defaults to returning `[]`). */
  listFiles?: (dir: string, ext: string, minsize: number) => string[];
  /** Writes user files such as `condump.txt` to settings storage (defaults to returning `false`). */
  setSetting?: (key: string, value: string) => boolean;
}

/** Options for `ConsoleSystem.reset`. */
interface ConsoleSystemResetOptions {
  /** When true, also clears registered commands, aliases, and cvars from the state tables. */
  clearState?: boolean;
}

/**
 * Self-contained console subsystem combining `CommandSystem`
 * and `ConsoleHost`. Defaults to brand-new isolated state tables so tests or
 * tools can spin up independent consoles without touching `defaultConsole`.
 * Call `con.init()` before `con.printf()` so the `conInitialized` gate allows
 * output to reach the scrollback buffer.
 */
export class ConsoleSystem {
  /** Command buffer, tokenizer, and command/alias registry owned by this console system. */
  readonly cmds: CommandSystem;
  /** Scrollback buffer, tab completer, and console host owned by this console system. */
  readonly con: ConsoleHost;

  /** Creates a `ConsoleSystem` backed by fresh or injected state tables. */
  constructor(options: ConsoleSystemOptions = {}) {
    const printf = options.printf ??
      ((fmt: string, ...args: unknown[]): void => {
        this.con.printf(fmt, ...args);
      });
    const safePrintf = options.safePrintf ?? options.printf ??
      ((fmt: string, ...args: unknown[]): void => {
        this.con.safePrintf(fmt, ...args);
      });
    const dprintf = options.dprintf ??
      ((fmt: string, ...args: unknown[]): void => {
        this.con.dprintf(fmt, ...args);
      });

    this.cmds = new CommandSystem({
      state: options.cmdState ?? createCmdState(),
      printf,
      safePrintf,
      dprintf,
      loadFileAsString: options.loadFileAsString,
      getClientHost: options.getClientHost,
      comArgs: options.comArgs,
    });
    this.con = new ConsoleHost(
      { cmds: this.cmds },
      {
        state: options.conState ?? createConState(),
        keyState: options.keyState,
        getGameClient: options.getGameClient,
        listFiles: options.listFiles,
        setSetting: options.setSetting,
      },
    );
  }

  /** Shared command/alias table and execution state owned by `cmds`. */
  get cmdState(): CmdState {
    return this.cmds.state;
  }

  /** Shared console layout and initialization state owned by `con`. */
  get conState(): ConState {
    return this.con.state;
  }

  /** Resets console host, command system, and cvar registry state. */
  reset(options?: ConsoleSystemResetOptions): void {
    this.con.reset();
    this.cmds.reset({ clearState: options?.clearState });
    cvarState.overlays.clear();
    cvarState.serverBroadcast = null;
    cvarState.autocvarChanged = null;
    if (options?.clearState === true) cvarState.cvarVars.clear();
  }
}

/**
 * Single default `ConsoleSystem` instance backing the C-named facades
 * (`cmd.ts`, `cvar.ts`, `console.ts`), bound directly to engine singletons
 * (`cmdState`, `cvarState`, `conState`, `keyState`, `storagePort`, `clientHostState`, `gameClientState`,
 * `comArgsState`, and `game_files.ts`).
 */
export const defaultConsole: ConsoleSystem = new ConsoleSystem({
  cmdState,
  conState,
  printf: conPrintf,
  // Con_SafePrintf; before conInit, `conPrintf`'s own fallback (sysPrintf, or a test's sink)
  safePrintf: (fmt, ...args) => {
    if (conState.conInitialized) defaultConsole.con.safePrintf(fmt, ...args);
    else conPrintf(fmt, ...args);
  },
  dprintf: conDPrintf,
  loadFileAsString: comLoadFileAsString,
  getClientHost: () => clientHostState.host,
  comArgs: comArgsState,
  keyState,
  getGameClient: () => gameClientState.client,
  listFiles: comListFiles,
  setSetting: storageSetSetting,
});
