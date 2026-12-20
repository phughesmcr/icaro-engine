// The default console, put back to just-started for a test that needs a clean
// one. Run the file's own `cmdInit()` (and `conInit()`) afterwards.

import { defaultConsole } from "../../src/console/console_system.ts";

/**
 * Empties the commands, aliases and cvars, the command buffer and its
 * execution context, the cvar overlays and callbacks, and the console's
 * scrollback. A test file that registers what other tests in it need (as
 * `cmd_test.ts` does with `hostInitCommands`) leaves this to a file of its own.
 */
export function resetConsole(): void {
  defaultConsole.reset({ clearState: true });
}
