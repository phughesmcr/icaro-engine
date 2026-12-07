/**
 * Memory initialization stub (`Memory_Init`) and no-op `flush` console
 * command. The C zone, hunk, and cache allocators are replaced by JavaScript
 * GC, while `Memory_Init` and `flush` remain for console and config parity.
 *
 * Origin: WinQuake/zone.c; WinQuake/zone.h
 *
 * @module
 */

import { Cmd_AddCommand } from "./console/cmd.ts";
import { Con_Printf } from "./common/con_print.ts";

/**
 * Registers the no-op `flush` command (from `zone.c` `Cache_Init`) and prints
 * the memory initialization banner.
 */
export function Memory_Init(): void {
  // zone.c registers flush from Cache_Init. Nothing is cached here, so the
  // command does nothing; it stays so a config's flush isn't unknown.
  Cmd_AddCommand("flush", flushCommand);
  Con_Printf("Memory initialized (JavaScript GC mode)\n");
}

function flushCommand(): void {
  // The cache this flushed is gone. The command stays: configs run it.
  return;
}
