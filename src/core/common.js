// Ported from: WinQuake/common.c -- misc functions used in client and server
// + WinQuake/common.h -- general definitions
// Facade re-exporting sz.js, msg.js, com_args.js, and loc.js (step 12).

import { Sys_Error } from "../platform/sys.ts";
import { Cvar_RegisterVariable, Cvar_Set, cvar_t } from "./cvar.js";
import { COM_LoadFile } from "./pak.js";
import { com_cmdline, com_modified, Con_Printf } from "./com_args.ts";

export {
  ClearLink,
  COM_AdvanceLineWrapped,
  COM_DefaultExtension,
  COM_FileBase,
  COM_FileExtension,
  COM_HostError,
  COM_Parse,
  COM_SetHostError,
  COM_SkipPath,
  COM_StripExtension,
  com_token,
  COM_WordLength,
  COM_WordWrap,
  InsertLinkAfter,
  InsertLinkBefore,
  link_t,
  LittleFloat,
  LittleLong,
  LittleShort,
  Q_atof,
  Q_atoi,
  RemoveLink,
  sizebuf_t,
  SZ_Alloc,
  SZ_Clear,
  SZ_Free,
  SZ_GetSpace,
  SZ_Print,
  SZ_Write,
} from "./sz.ts";

export {
  COM_SetNetMessage,
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  msg_anglemode,
  msg_badread,
  MSG_BeginReading,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  msg_coordmode,
  MSG_ReadAngle,
  MSG_ReadAngle16,
  MSG_ReadByte,
  MSG_ReadChar,
  MSG_ReadCoord,
  msg_readcount,
  MSG_ReadFloat,
  MSG_ReadLong,
  MSG_ReadShort,
  MSG_ReadString,
  MSG_SetCoordModes,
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
  net_message,
} from "./msg.ts";

export {
  com_argc,
  com_argv,
  COM_CheckParm,
  com_cmdline,
  COM_GameDirArgs,
  COM_GameDirIsValid,
  COM_InitArgv,
  com_modified,
  COM_RESERVED_GAMEDIRS,
  COM_SetModified,
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  hipnotic,
  rogue,
  standard_quake,
} from "./com_args.ts";

export {
  language,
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
  UTF8_ToQuake,
} from "./loc.ts";

// Registered version check

// this graphic needs to be in the pak file to use registered features
// deno-fmt-ignore
const pop = new Uint16Array( [
	0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x6600, 0x0000, 0x0000, 0x0000, 0x6600, 0x0000,
	0x0000, 0x0066, 0x0000, 0x0000, 0x0000, 0x0000, 0x0067, 0x0000,
	0x0000, 0x6665, 0x0000, 0x0000, 0x0000, 0x0000, 0x0065, 0x6600,
	0x0063, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6563,
	0x0064, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6564,
	0x0064, 0x6564, 0x0000, 0x6469, 0x6969, 0x6400, 0x0064, 0x6564,
	0x0063, 0x6568, 0x6200, 0x0064, 0x6864, 0x0000, 0x6268, 0x6563,
	0x0000, 0x6567, 0x6963, 0x0064, 0x6764, 0x0063, 0x6967, 0x6500,
	0x0000, 0x6266, 0x6769, 0x6a68, 0x6768, 0x6a69, 0x6766, 0x6200,
	0x0000, 0x0062, 0x6566, 0x6666, 0x6666, 0x6666, 0x6562, 0x0000,
	0x0000, 0x0000, 0x0062, 0x6364, 0x6664, 0x6362, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0062, 0x6662, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0061, 0x6661, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0000, 0x6500, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0000, 0x6400, 0x0000, 0x0000, 0x0000
] );

export let registered = null; // cvar_t "registered"
export let cmdline = null; // cvar_t "cmdline"
export let static_registered = 1; // only for startup check, then set

export function COM_CheckRegistered() {
  const h = COM_LoadFile("gfx/pop.lmp");
  static_registered = 0;

  if (h === null) {
    Con_Printf("Playing shareware version.\n");
    if (com_modified) {
      Sys_Error("You must have the registered version to use modified games");
    }
    return;
  }

  const check = new Uint8Array(h);
  for (let i = 0; i < 128; i++) {
    const v = 2 * i + 1 < check.length ?
      (check[2 * i] << 8) | check[2 * i + 1] :
      -1;
    if (pop[i] !== v) {
      Sys_Error("Corrupted data file.");
    }
  }

  Cvar_Set("cmdline", com_cmdline);
  Cvar_Set("registered", "1");
  static_registered = 1;
  Con_Printf("Playing registered version.\n");
}

export function COM_Init() {
  if (registered === null) {
    registered = new cvar_t("registered", "0");
    Cvar_RegisterVariable(registered);
    cmdline = new cvar_t("cmdline", "0", false, true);
    Cvar_RegisterVariable(cmdline);
  }

  COM_CheckRegistered();
}
