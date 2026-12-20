/**
 * `ConsoleSystem` (the console host and the reset of the command and cvar
 * state), plus `defaultConsole`, the one instance behind the C-named facade
 * `console.ts`.
 *
 * Origin: Icaro
 *
 * @module
 */

import { storageSetSetting } from "../platform/ports/storage_port.ts";
import { gameClientState } from "../host/game_client.ts";
import { type KeyState, keyState } from "./keys/key_state.ts";
import { comListFiles } from "../fs/game_files.ts";
import { cmdState, srcCommand } from "./cmd_state.ts";
import { cvarState } from "./cvar_state.ts";
import { type ConState, conState, createConState } from "./console_state.ts";
import { type ConGameClient, ConsoleHost } from "./console_host.ts";

/** Construction options for `ConsoleSystem`. */
interface ConsoleSystemOptions {
  /** Backing console state (defaults to a fresh isolated `ConState`). */
  conState?: ConState;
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
 * The console host and the reset of the command and cvar state around it.
 * Call `con.init()` before `con.printf()` so the `conInitialized` gate allows
 * output to reach the scrollback buffer.
 */
export class ConsoleSystem {
  /** Scrollback buffer, tab completer, and console host owned by this console system. */
  readonly con: ConsoleHost;

  /** Creates a `ConsoleSystem` backed by fresh or injected state tables. */
  constructor(options: ConsoleSystemOptions = {}) {
    this.con = new ConsoleHost({
      state: options.conState ?? createConState(),
      keyState: options.keyState,
      getGameClient: options.getGameClient,
      listFiles: options.listFiles,
      setSetting: options.setSetting,
    });
  }

  /** Shared console layout and initialization state owned by `con`. */
  get conState(): ConState {
    return this.con.state;
  }

  /** Resets the console host and the command and cvar state. */
  reset(options?: ConsoleSystemResetOptions): void {
    this.con.reset();
    cmdState.cbuf.init();
    cmdState.line.tokenize("");
    cmdState.gameDefaultCfg = null;
    cmdState.execFilter = null;
    for (const ctx of [cmdState.bufCtx, cmdState.execCtx]) {
      ctx.source = srcCommand;
      ctx.client = null;
      ctx.textSource = "console";
      ctx.fromServer = false;
      ctx.csqcUntrusted = false;
    }
    cvarState.overlays.clear();
    cvarState.serverBroadcast = null;
    cvarState.autocvarChanged = null;
    if (options?.clearState === true) {
      cmdState.cmdIndex.clear();
      cmdState.aliasIndex.clear();
      cmdState.clientNames.length = 0;
      cmdState.blockedServerNames.clear();
      cmdState.blockedDemoNames.clear();
      cvarState.cvarVars.clear();
    }
  }
}

/**
 * Single default `ConsoleSystem` instance backing the C-named facades
 * (`console.ts`), bound directly to engine singletons (`conState`, `keyState`,
 * `gameClientState`, and `game_files.ts`).
 */
export const defaultConsole: ConsoleSystem = new ConsoleSystem({
  conState,
  keyState,
  getGameClient: () => gameClientState.client,
  listFiles: comListFiles,
  setSetting: storageSetSetting,
});
