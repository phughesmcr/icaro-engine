/**
 * Memory initialization stub (`memoryInit`) and no-op `flush` console
 * command. The C zone, hunk, and cache allocators are replaced by JavaScript
 * GC, while `memoryInit` and `flush` remain for console and config parity.
 *
 * Origin: WinQuake/zone.c; WinQuake/zone.h
 *
 * @module
 */

import { cmdAddCommand } from "../console/cmd.ts";
import { conPrintf } from "./con_print.ts";

/**
 * Registers the no-op `flush` command (from `zone.c` `Cache_Init`) and prints
 * the memory initialization banner.
 * @see WinQuake/zone.c Memory_Init
 */
export function memoryInit(): void {
  // zone.c registers flush from Cache_Init. Nothing is cached here, so the
  // command does nothing; it stays so a config's flush isn't unknown.
  cmdAddCommand("flush", flushCommand);
  conPrintf("Memory initialized (JavaScript GC mode)\n");
}

function flushCommand(): void {
  // The cache this flushed is gone. The command stays: configs run it.
  return;
}
