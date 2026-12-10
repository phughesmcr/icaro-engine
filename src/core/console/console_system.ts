/**
 * Composable container (`ConsoleSystem`) wiring `CvarRegistry`, `CommandSystem`,
 * and `ConsoleHost` into a single isolated instance, plus `defaultConsole`, the
 * sole default instance backing the C-named facades (`cmd.ts`, `cvar.ts`,
 * `console.ts`).
 *
 * Origin: Icaro
 *
 * @module
 */

import {
  Storage_GetSetting,
  Storage_HasSettings,
  Storage_SetSetting,
} from "../../platform/ports/storage_port.ts";
import { storage_port } from "../../platform/ports/userdata_port.ts";
import { Con_DPrintf, Con_Printf } from "../common/con_print.ts";
import { com_args_state } from "../common/com_args_state.ts";
import { client_host_state } from "../host/client_host.ts";
import { game_client_state } from "../game/game_client.ts";
import { key_state, type key_state_t } from "../keys/key_state.ts";
import { key_lines, keybindings } from "../keys/key_tables.ts";
import { COM_ListFiles, COM_LoadFileAsString } from "../pak/pak.ts";
import { cmd_state, type cmd_state_t, createCmdState } from "./cmd_state.ts";
import {
  createCvarState,
  cvar_state,
  type cvar_state_t,
} from "./cvar_state.ts";
import { con_state, type con_state_t, createConState } from "./con_state.ts";
import { CvarRegistry, type CvarStorageAdapter } from "./cvar_registry.ts";
import {
  type CmdClientHost,
  type CmdComArgsState,
  CommandSystem,
} from "./cmd_system.ts";
import { type ConGameClient, ConsoleHost } from "./console_host.ts";

/** Construction options for `ConsoleSystem`. */
export interface ConsoleSystemOptions {
  /** Backing command state (defaults to a fresh isolated `cmd_state_t`). */
  cmdState?: cmd_state_t;
  /** Backing cvar state (defaults to a fresh isolated `cvar_state_t`). */
  cvarState?: cvar_state_t;
  /** Backing console state (defaults to a fresh isolated `con_state_t`). */
  conState?: con_state_t;
  /** Output sink for command and cvar diagnostics (defaults to this instance's `con.printf`). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Developer output sink for command and cvar diagnostics (defaults to this instance's `con.dprintf`). */
  dprintf?: (fmt: string, ...args: unknown[]) => void;
  /** Persistent settings adapter for archived cvars (defaults to disabled storage). */
  cvarStorage?: CvarStorageAdapter | null;
  /** Loads a script file for `exec` (defaults to returning `null`). */
  loadFileAsString?: (path: string) => string | null;
  /** Returns the active client host for `forwardToServer` (defaults to returning `null`). */
  getClientHost?: () => CmdClientHost | null;
  /** Command-line arguments read by `stuffcmds` (defaults to an empty argument vector). */
  comArgs?: CmdComArgsState;
  /** Key/edit-line state shared with keyboard input and tab completion (defaults to a fresh isolated `key_state_t`). */
  keyState?: key_state_t;
  /** Console edit-line ring buffer (defaults to fresh isolated `key_lines`). */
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

/** Options for `ConsoleSystem.reset`. */
export interface ConsoleSystemResetOptions {
  /** When true, also clears registered commands, aliases, and cvars from the state tables. */
  clearState?: boolean;
}

/**
 * Self-contained console subsystem combining `CvarRegistry`, `CommandSystem`,
 * and `ConsoleHost`. Defaults to brand-new isolated state tables so tests or
 * tools can spin up independent consoles without touching `defaultConsole`.
 * Call `con.init()` before `con.printf()` so the `con_initialized` gate allows
 * output to reach the scrollback buffer.
 */
export class ConsoleSystem {
  /** Cvar registry owned by this console system. */
  readonly cvars: CvarRegistry;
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
    const dprintf = options.dprintf ??
      ((fmt: string, ...args: unknown[]): void => {
        this.con.dprintf(fmt, ...args);
      });

    this.cvars = new CvarRegistry({
      state: options.cvarState ?? createCvarState(),
      printf,
      dprintf,
      storage: options.cvarStorage ?? null,
    });
    this.cmds = new CommandSystem(this.cvars, {
      state: options.cmdState ?? createCmdState(),
      printf,
      dprintf,
      loadFileAsString: options.loadFileAsString,
      getClientHost: options.getClientHost,
      comArgs: options.comArgs,
    });
    this.cvars.setHooks({
      cmdExists: (name) => this.cmds.exists(name),
      getCmdLine: () => this.cmds.line,
      isFromServer: () => this.cmds.fromServer(),
      getTextSource: () => this.cmds.textSource(),
    });
    this.con = new ConsoleHost(
      { cmds: this.cmds, cvars: this.cvars },
      {
        state: options.conState ?? createConState(),
        keyState: options.keyState,
        keyLines: options.keyLines,
        keyBindings: options.keyBindings,
        getGameClient: options.getGameClient,
        listFiles: options.listFiles,
        setSetting: options.setSetting,
      },
    );
  }

  /** Shared command/alias table and execution state owned by `cmds`. */
  get cmdState(): cmd_state_t {
    return this.cmds.state;
  }

  /** Shared cvar table owned by `cvars`. */
  get cvarState(): cvar_state_t {
    return this.cvars.state;
  }

  /** Shared console layout and initialization state owned by `con`. */
  get conState(): con_state_t {
    return this.con.state;
  }

  /** Resets console host, command system, and cvar registry state. */
  reset(options?: ConsoleSystemResetOptions): void {
    this.con.reset();
    this.cmds.reset({ clearState: options?.clearState });
    this.cvars.reset({ clearVars: options?.clearState });
  }
}

const defaultCvarStorage: CvarStorageAdapter = {
  hasSettings: Storage_HasSettings,
  getSetting: Storage_GetSetting,
  setSetting: Storage_SetSetting,
  gameDirs: () => storage_port.gameDirs(),
};

/**
 * Single default `ConsoleSystem` instance backing the C-named facades
 * (`cmd.ts`, `cvar.ts`, `console.ts`), bound directly to engine singletons
 * (`cmd_state`, `cvar_state`, `con_state`, `key_state`, `key_lines`,
 * `keybindings`, `storage_port`, `client_host_state`, `game_client_state`,
 * `com_args_state`, and `pak.ts`).
 */
export const defaultConsole: ConsoleSystem = new ConsoleSystem({
  cmdState: cmd_state,
  cvarState: cvar_state,
  conState: con_state,
  printf: Con_Printf,
  dprintf: Con_DPrintf,
  cvarStorage: defaultCvarStorage,
  loadFileAsString: COM_LoadFileAsString,
  getClientHost: () => client_host_state.host,
  comArgs: com_args_state,
  keyState: key_state,
  keyLines: key_lines,
  keyBindings: keybindings,
  getGameClient: () => game_client_state.client,
  listFiles: COM_ListFiles,
  setSetting: Storage_SetSetting,
});
