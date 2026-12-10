/**
 * Core common utilities facade re-exporting high-fan-in `sizebuf.ts`,
 * `parse.ts`, `con_print.ts`, `msg.ts`/`msg_io.ts`, and `com_args.ts`
 * primitives, plus `comParse`, `comInit`, and `comCheckRegistered`.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import { Sys_Error } from "../../platform/sys.ts";
import { Cvar, cvarRegisterVariable, cvarSetROM } from "../console/cvar.ts";
import { COM_BaseIsOwnData, COM_LoadFile } from "../pak/pak.ts";
import { conPrintf } from "./con_print.ts";
import { comArgsState } from "./com_args_state.ts";
import { type ParseState, parseState } from "./parse_state.ts";
import { comParse as parseComToken } from "./parse.ts";

export {
  comHostError,
  comSetHostError,
  SizeBuf,
  szAlloc,
  szClear,
  szGetSpace,
  szPrint,
  szWrite,
} from "./sizebuf.ts";

export { ComParser, qAtof, qAtoi } from "./parse.ts";

/**
 * Parses one token out of `data` into `state.comToken` (defaulting to ambient
 * `parseState`) and returns the remaining unparsed tail, or `null` at EOF.
 * @see WinQuake/common.c COM_Parse
 */
export function comParse(
  data: string | null | undefined,
  state: ParseState = parseState,
): string | null {
  return parseComToken(data, state);
}

export {
  conDPrintf,
  conPrintf,
  conSetPrintFunctions,
  conWarning,
} from "./con_print.ts";

export {
  msgBeginReading,
  msgReadAngle,
  msgReadAngle16,
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "./msg.ts";

export {
  msgWriteAngle,
  msgWriteAngle16,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteCoord16,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "./msg_io.ts";

export {
  comCheckParm,
  comGameDirArgs,
  comInitArgv,
  comSetContent,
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
 * @see WinQuake/common.c COM_CheckRegistered
 */
export function comCheckRegistered(): void {
  const content = comArgsState.content;
  const proof = content !== null ? content.registeredPic : null;
  comArgsState.staticRegistered = 0;
  if (proof === null || COM_BaseIsOwnData()) return;

  const h = COM_LoadFile(proof.path);

  if (h === null) {
    conPrintf("Playing shareware version.\n");
    if (comArgsState.comModified) {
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
