// Origin: WinQuake/zone.c; WinQuake/zone.h
// memory allocation
//
// The zone, hunk and cache allocators are gone: nothing allocated from them.
// Memory_Init still prints its line, and flush is still a command, because
// players and configs use it. It does nothing.

import { Cmd_AddCommand } from "./console/cmd.ts";
import { Con_Printf } from "./com_args.ts";

export function Memory_Init(): void {
  // zone.c registers flush from Cache_Init. Nothing is cached here, so the
  // command does nothing; it stays so a config's flush isn't unknown.
  Cmd_AddCommand("flush", _Flush_f);
  Con_Printf("Memory initialized (JavaScript GC mode)\n");
}

function _Flush_f(): void {
  // The cache this flushed is gone. The command stays: configs run it.
  return;
}
