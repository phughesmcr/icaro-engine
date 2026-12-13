/**
 * Engine start-up: `comInit`'s cvars and the registered-version check.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import { sysError } from "../platform/sys.ts";
import { cvarRegisterVariable, cvarSetROM } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { comBaseIsOwnData, comLoadFile } from "../fs/game_files.ts";
import { conPrintf } from "../console/print.ts";
import { comArgsState } from "../console/args_state.ts";

// Registered version check

/**
 * Checks whether the registered version proof picture is present and intact.
 * The picture and its contents are supplied by the entry point (`GameContent`).
 * Without one, `registered` stays `0` and any game directory runs. Deliberate
 * deviation from `common.c`: also skipped over a base that is not id's data
 * (`comBaseIsOwnData`), where a game directory is no modified copy of id's
 * shareware.
 * @see WinQuake/common.c COM_CheckRegistered
 */
export function comCheckRegistered(): void {
  const content = comArgsState.content;
  const proof = content !== null ? content.registeredPic : null;
  comArgsState.staticRegistered = 0;
  if (proof === null || comBaseIsOwnData()) return;

  const h = comLoadFile(proof.path);

  if (h === null) {
    conPrintf("Playing shareware version.\n");
    if (comArgsState.comModified) {
      sysError("You must have the registered version to use modified games");
    }
    return;
  }

  const check = new Uint8Array(h);
  for (let i = 0; i < proof.words.length; i++) {
    const v = 2 * i + 1 < check.length ?
      (check[2 * i] << 8) | check[2 * i + 1] :
      -1;
    if (proof.words[i] !== v) {
      sysError("Corrupted data file.");
    }
  }

  cvarSetROM("cmdline", comArgsState.comCmdLine);
  cvarSetROM("registered", "1");
  comArgsState.staticRegistered = 1;
  conPrintf("Playing registered version.\n");
}

/**
 * Registers the `"registered"` and `"cmdline"` cvars and runs `comCheckRegistered`.
 * @see WinQuake/common.c COM_Init
 */
export function comInit(): void {
  if (comArgsState.registered === null) {
    comArgsState.registered = new Cvar("registered", "0");
    comArgsState.registered.rom = true; // QuakeSpasm common.c
    cvarRegisterVariable(comArgsState.registered);
    comArgsState.cmdline = new Cvar("cmdline", "0", false, true);
    comArgsState.cmdline.rom = true;
    cvarRegisterVariable(comArgsState.cmdline);
  }

  comCheckRegistered();
}
