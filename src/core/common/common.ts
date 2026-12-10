/**
 * Core common utilities facade re-exporting high-fan-in `sizebuf.ts`,
 * `parse.ts`, `con_print.ts`, `msg.ts`/`msg_io.ts`, and `com_args.ts`
 * primitives, plus `COM_Parse`, `COM_Init`, and `COM_CheckRegistered`.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import { Sys_Error } from "../../platform/sys.ts";
import { Cvar_RegisterVariable, Cvar_SetROM, cvar_t } from "../console/cvar.ts";
import { COM_BaseIsOwnData, COM_LoadFile } from "../pak/pak.ts";
import { Con_Printf } from "./con_print.ts";
import { com_args_state } from "./com_args_state.ts";
import { parse_state, type parse_state_t } from "./parse_state.ts";
import { COM_Parse as parseComToken } from "./parse.ts";

export {
  COM_HostError,
  COM_SetHostError,
  sizebuf_t,
  SZ_Alloc,
  SZ_Clear,
  SZ_GetSpace,
  SZ_Print,
  SZ_Write,
} from "./sizebuf.ts";

export { ComParser, Q_atof, Q_atoi } from "./parse.ts";

/**
 * Parses one token out of `data` into `state.com_token` (defaulting to ambient
 * `parse_state`) and returns the remaining unparsed tail, or `null` at EOF.
 */
export function COM_Parse(
  data: string | null | undefined,
  state: parse_state_t = parse_state,
): string | null {
  return parseComToken(data, state);
}

export {
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  Con_Warning,
} from "./con_print.ts";

export {
  MSG_BeginReading,
  MSG_ReadAngle,
  MSG_ReadAngle16,
  MSG_ReadByte,
  MSG_ReadChar,
  MSG_ReadCoord,
  MSG_ReadFloat,
  MSG_ReadLong,
  MSG_ReadShort,
  MSG_ReadString,
} from "./msg.ts";

export {
  MSG_WriteAngle,
  MSG_WriteAngle16,
  MSG_WriteByte,
  MSG_WriteChar,
  MSG_WriteCoord,
  MSG_WriteCoord16,
  MSG_WriteFloat,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
} from "./msg_io.ts";

export {
  COM_CheckParm,
  COM_GameDirArgs,
  COM_InitArgv,
  COM_SetContent,
} from "./com_args.ts";

export { COM_GameDirIsValid } from "../../platform/sys.ts";

// Registered version check

/**
 * Checks whether the registered version proof picture is present and intact.
 * The picture and its contents are supplied by the entry point (`GameContent`).
 * Without one, `registered` stays `0` and any game directory runs. Deliberate
 * deviation from `common.c`: also skipped over a base that is not id's data
 * (`COM_BaseIsOwnData`), where a game directory is no modified copy of id's
 * shareware.
 */
export function COM_CheckRegistered(): void {
  const content = com_args_state.content;
  const proof = content !== null ? content.registeredPic : null;
  com_args_state.static_registered = 0;
  if (proof === null || COM_BaseIsOwnData()) return;

  const h = COM_LoadFile(proof.path);

  if (h === null) {
    Con_Printf("Playing shareware version.\n");
    if (com_args_state.com_modified) {
      Sys_Error("You must have the registered version to use modified games");
    }
    return;
  }

  const check = new Uint8Array(h);
  for (let i = 0; i < proof.words.length; i++) {
    const v = 2 * i + 1 < check.length ?
      (check[2 * i] << 8) | check[2 * i + 1] :
      -1;
    if (proof.words[i] !== v) {
      Sys_Error("Corrupted data file.");
    }
  }

  Cvar_SetROM("cmdline", com_args_state.com_cmdline);
  Cvar_SetROM("registered", "1");
  com_args_state.static_registered = 1;
  Con_Printf("Playing registered version.\n");
}

/** Registers the `"registered"` and `"cmdline"` cvars and runs `COM_CheckRegistered`. */
export function COM_Init(): void {
  if (com_args_state.registered === null) {
    com_args_state.registered = new cvar_t("registered", "0");
    com_args_state.registered.rom = true; // QuakeSpasm common.c
    Cvar_RegisterVariable(com_args_state.registered);
    com_args_state.cmdline = new cvar_t("cmdline", "0", false, true);
    com_args_state.cmdline.rom = true;
    Cvar_RegisterVariable(com_args_state.cmdline);
  }

  COM_CheckRegistered();
}
