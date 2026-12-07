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

import { Con_DPrintf, Con_Printf } from "../common/com_args.ts";
import { cmd_state, type cmd_state_t, createCmdState } from "./cmd_state.ts";
import {
  createCvarState,
  cvar_state,
  type cvar_state_t,
} from "./cvar_state.ts";
import { con_state, type con_state_t, createConState } from "./con_state.ts";
import { CvarRegistry } from "./cvar_registry.ts";
import { CommandSystem } from "./cmd_system.ts";
import { ConsoleHost } from "./console_host.ts";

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
    });
    this.cmds = new CommandSystem(this.cvars, {
      state: options.cmdState ?? createCmdState(),
      printf,
      dprintf,
    });
    this.cvars.setHooks({
      cmdExists: (name) => this.cmds.exists(name),
      getCmdLine: () => this.cmds.line,
      isFromServer: () => this.cmds.fromServer(),
      getTextSource: () => this.cmds.textSource(),
    });
    this.con = new ConsoleHost(
      { cmds: this.cmds, cvars: this.cvars },
      { state: options.conState ?? createConState() },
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

/**
 * Single default `ConsoleSystem` instance backing the C-named facades
 * (`cmd.ts`, `cvar.ts`, `console.ts`), bound directly to `cmd_state`,
 * `cvar_state`, and `con_state`.
 */
export const defaultConsole: ConsoleSystem = new ConsoleSystem({
  cmdState: cmd_state,
  cvarState: cvar_state,
  conState: con_state,
  printf: Con_Printf,
  dprintf: Con_DPrintf,
});
