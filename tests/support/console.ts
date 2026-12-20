// The console put back to just-started for a test that needs a clean one. Run
// the file's own `cmdInit()` (and `conInit()`) afterwards.

import {
  comArgsState,
  createComArgsState,
} from "../../src/console/args_state.ts";
import { cmdState, srcCommand } from "../../src/console/cmd_state.ts";
import { conState, createConState } from "../../src/console/console_state.ts";
import { conResetTabComplete } from "../../src/console/console.ts";
import { cvarState } from "../../src/console/cvar_state.ts";

/**
 * Empties the commands, aliases and cvars, the command buffer and its
 * execution context, the cvar overlays and callbacks, and the console's
 * scrollback. A test file that registers what other tests in it need (as
 * `cmd_test.ts` does with `hostInitCommands`) leaves this to a file of its own.
 */
export function resetConsole(): void {
  Object.assign(conState, createConState());
  conResetTabComplete();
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
  cmdState.cmdIndex.clear();
  cmdState.aliasIndex.clear();
  cmdState.clientNames.length = 0;
  cmdState.blockedServerNames.clear();
  cmdState.blockedDemoNames.clear();
  cvarState.overlays.clear();
  cvarState.serverBroadcast = null;
  cvarState.autocvarChanged = null;
  cvarState.cvarVars.clear();
}

/**
 * Puts the command line, the content and the registration flags back to
 * just-started: no arguments, no content, no mission pack.
 */
export function resetComArgs(): void {
  Object.assign(comArgsState, createComArgsState());
}
