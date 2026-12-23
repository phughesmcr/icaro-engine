/**
 * C-API facade (`Cvar_*`) over the cvar functions in `cvar_registry.ts`.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

export {
  cvarCommand,
  cvarCreate,
  cvarCreateProgram,
  cvarFindVar,
  cvarHoldsTemporary,
  cvarIsProgramKey,
  cvarRegisterVariable,
  cvarReset,
  cvarRestoreServerChanges,
  cvarRestoreTemporary,
  cvarSet,
  cvarSetAutocvarCallback,
  cvarSetCallback,
  cvarSetChangeListener,
  cvarSetFromServer,
  cvarSetROM,
  cvarSetServerBroadcast,
  cvarSetTemporary,
  cvarSetTransient,
  cvarSetValue,
  cvarSortedList,
  cvarVariableString,
  cvarVariableValue,
  cvarWriteVariables,
} from "./cvar_registry.ts";
