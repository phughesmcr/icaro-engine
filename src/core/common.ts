/**
 * Core common utilities facade re-exporting `src/core/common/*`, `msg.ts`,
 * `com_args.ts`, `loc.ts`, and state factories, plus `COM_Init` and
 * `COM_CheckRegistered`.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import { Sys_Error } from "../platform/sys.ts";
import { Cvar_RegisterVariable, Cvar_Set, cvar_t } from "./console/cvar.ts";
import { COM_BaseIsOwnData, COM_LoadFile } from "./pak.ts";
import { Con_Printf } from "./common/con_print.ts";
import { com_args_state } from "./com_args_state.ts";

export {
  COM_HostError,
  COM_SetHostError,
  SizeBuf,
  sizebuf_t,
  type SizeBufLike,
  type SizeBufOptions,
  SZ_Alloc,
  SZ_Clear,
  SZ_GetSpace,
  SZ_Print,
  SZ_Write,
} from "./common/sizebuf.ts";

export {
  ClearLink,
  InsertLinkAfter,
  InsertLinkBefore,
  link_t,
  RemoveLink,
} from "./common/link.ts";

export {
  COM_Parse,
  ComParser,
  type ComTokenScan,
  type parse_state_t,
  Q_atof,
  Q_atoi,
  q_isspace,
  Q_SkipSpace,
  scanComToken,
} from "./common/parse.ts";

export {
  COM_DefaultExtension,
  COM_FileBase,
  COM_FileExtension,
  COM_SkipPath,
  COM_StripExtension,
} from "./common/path.ts";

export {
  COM_AdvanceLineWrapped,
  COM_WordLength,
  COM_WordWrap,
} from "./common/wordwrap.ts";

export {
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  Con_Warning,
  type PrintFn,
} from "./common/con_print.ts";

export { createParseState } from "./parse_state.ts";

export {
  type com_args_state_t,
  createComArgsState,
  type cvar_completion_t,
  type cvar_t,
  type CvarSource,
  type TrustFlags,
} from "./com_args_state.ts";

export { createMsgState, type msg_state_t } from "./msg_state.ts";

export {
  defaultMsgReader,
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  type msg_anglemode_t,
  MSG_BeginReading,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  type msg_coordmode_t,
  MSG_ReadAngle,
  MSG_ReadAngle16,
  MSG_ReadByte,
  MSG_ReadChar,
  MSG_ReadCoord,
  MSG_ReadFloat,
  MSG_ReadLong,
  MSG_ReadShort,
  MSG_ReadString,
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
  MsgReader,
  type MsgReaderOptions,
  MsgWriter,
  type MsgWriterOptions,
} from "./msg.ts";

export {
  COM_CheckParm,
  COM_GameDirArgs,
  COM_GameDirIsValid,
  COM_InitArgv,
  COM_RESERVED_GAMEDIRS,
  COM_SetContent,
  CommandArgs,
  defaultComArgs,
  type GameContent,
  type MissionPack,
} from "./com_args.ts";

export {
  defaultLocalization,
  LOC_Format,
  LOC_GetRawString,
  LOC_GetString,
  LOC_GetSystemLanguage,
  LOC_HasPlaceholders,
  LOC_Init,
  LOC_Language_f,
  LOC_Load,
  LOC_LoadFile,
  LOC_LoadModFile,
  LOC_Shutdown,
  LocalizationStore,
  type LocalizationStoreOptions,
  type LocFileLoader,
  UTF8_ToQuake,
} from "./loc.ts";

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

  Cvar_Set("cmdline", com_args_state.com_cmdline);
  Cvar_Set("registered", "1");
  com_args_state.static_registered = 1;
  Con_Printf("Playing registered version.\n");
}

/** Registers the `"registered"` and `"cmdline"` cvars and runs `COM_CheckRegistered`. */
export function COM_Init(): void {
  if (com_args_state.registered === null) {
    com_args_state.registered = new cvar_t("registered", "0");
    Cvar_RegisterVariable(com_args_state.registered);
    com_args_state.cmdline = new cvar_t("cmdline", "0", false, true);
    Cvar_RegisterVariable(com_args_state.cmdline);
  }

  COM_CheckRegistered();
}
