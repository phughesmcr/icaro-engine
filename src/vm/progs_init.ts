/**
 * Loads progs.dat and csprogs.dat into the VMs, and starts the VM module
 * (prInit): its cvars and commands, the autocvar_ globals, and the extension
 * functions and fields a program is found to have. progs_load.ts reads the
 * file; edict.ts has the definition lookups.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/pr_edict.c
 *
 * @module
 */

import { sysError } from "../platform/sys.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { cmdAddCommand } from "../console/cmd.ts";
import {
  cvarCreate,
  cvarRegisterVariable,
  cvarSetAutocvarCallback,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  DFunction,
  ev_entity,
  ev_float,
  ev_string,
} from "./opcodes.ts";
import type { ProgsProfile } from "../game-api/game_module.ts";
import {
  clQcvm,
  EdictFieldAccessor,
  prClearProgs,
  prHostError,
  prProfile,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "./progs.ts";
import {
  Edict,
  type EdictRows,
  prEdicts,
  prEdictTable,
  type WordBlock,
} from "./edict_mem.ts";
import {
  prAppendString,
  prClearZoneStrings,
  prGetString,
  prSetStringsData,
  prUnzoneString,
  prZoneString,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "./progs_strings.ts";
import { prStrbufRestoreTable0, prStrbufTable0 } from "./string_buffer.ts";
import {
  MappedFieldAccessor,
  type NamedGlobals,
  prHeaderKind,
  prNamedGlobals,
  prRelocateFields,
} from "./layout.ts";
import { prHeapClear } from "./pointer.ts";
import { PROTOCOL_ICARO } from "../net/protocol/protocol_defs.ts";
import {
  DPROGRAMS_SIZE,
  prHeaderError,
  type ProgsFile,
  prParseHeader,
  prParseProgs,
  prVersionError,
} from "./progs_load.ts";
import { prUglyValueString } from "./value_print.ts";
import { GlobalVars, GLOBALVARS_COUNT } from "./progdefs.ts";
import { EF_QEX_PENTALIGHT, EF_QEX_QUADLIGHT } from "../sim/edict_constants.ts";
import {
  edFindFieldOffset,
  edFindFunctionIndex,
  edFindGlobal,
  edictDeps,
  edMaxEdicts,
  max_edicts,
  nomonsters,
  prExtfields,
} from "./edict.ts";
import {
  edCount,
  edParseEpair,
  edPrintEdictF,
  edPrintEdicts,
} from "./edict_text.ts";

/**
 * 1 brings back id's "%5.1f" for ftos and vtos; 0 (the default) prints as
 * FTEQW (`ftos`, `vtos`). Deviation from FTEQW, whose cvar changes only
 * ftos: here it changes vtos too, as id's vtos is "%5.1f" as well.
 * @see FTEQW engine/common/pr_bgcmd.c pr_brokenfloatconvert
 */
export const pr_brokenfloatconvert = new Cvar("pr_brokenfloatconvert", "0");

/**
 * spike - enables qc extensions. if 0 then they're ALL BLOCKED! Mods read it
 * with cvar("pr_checkextension") before calling checkextension (Ironwail's
 * pr_cmds.c; registered by PR_Init).
 */
export const pr_checkextension = new Cvar("pr_checkextension", "1");

/**
 * FTEQW's: at 1 a progs' SV_PlayerPhysics is not looked up, so its players
 * get the pmove step and prediction. Read as the progs loads, each level, as
 * FTEQW latches it; FTEQW's builds without legacy support default it to 1.
 * @see FTEQW engine/server/pr_cmds.c pr_no_playerphysics
 */
export const pr_no_playerphysics = new Cvar("pr_no_playerphysics", "0");

const gamecfg = new Cvar("gamecfg", "0");

const scratch1 = new Cvar("scratch1", "0");

const scratch2 = new Cvar("scratch2", "0");

const scratch3 = new Cvar("scratch3", "0");

const scratch4 = new Cvar("scratch4", "0");

const savedgamecfg = new Cvar("savedgamecfg", "0", true);

const saved1 = new Cvar("saved1", "0", true);

const saved2 = new Cvar("saved2", "0", true);

const saved3 = new Cvar("saved3", "0", true);

const saved4 = new Cvar("saved4", "0", true);

/** Makes file the active VM's program, in place of any other */
function prInstallProgs(
  file: ProgsFile,
  named: NamedGlobals | null = null,
): void {
  const { header, strings } = file;
  const globals = new EdictFieldAccessor(file.globals, 0, header.numglobals);

  // the string table, with room after it for the pr_string_temp buffers
  const stringsData = new Uint8Array(
    header.numstrings + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH,
  );
  stringsData.set(strings);

  qcvm.progs = header;
  qcvm.prCrc = file.crc;
  prSetStringsData(stringsData);
  qcvm.prStringTempOfs = header.numstrings;
  prClearZoneStrings();
  qcvm.prCode = file.code;
  qcvm.prFunctions = file.functions;
  qcvm.prGlobaldefs = file.globaldefs;
  qcvm.prFielddefs = file.fielddefs;
  qcvm.prGlobals = globals;
  qcvm.prGlobalsFloat = globals._floatView;
  qcvm.prGlobalsInt = globals._intView;
  // a program built for another header has GlobalVars' globals elsewhere
  qcvm.prGlobalStruct = new GlobalVars(
    named === null ? globals : new MappedFieldAccessor(
      named.globals,
      0,
      header.numglobals + GLOBALVARS_COUNT,
      named.map,
    ),
  );

  // pointers (pointer.ts) name an edict by its number shifted past the
  // bits of its byte size; threads and memalloc'd blocks belong to a program
  qcvm.prEdictShift = 32 - Math.clz32(header.entityfields * 4 - 1);
  qcvm.prThreads = [];
  prHeapClear();
}

/**
 * Loads the server's progs.dat into the active VM; a bad one is fatal. The
 * client's goes through prLoadClientProgs.
 * @see WinQuake/pr_edict.c PR_LoadProgs
 */
export function prLoadProgs(fileData: ArrayBuffer | null): void {
  // fileData is an ArrayBuffer of progs.dat
  if (fileData === null) {
    sysError("PR_LoadProgs: couldn't load progs.dat");
  }

  conDPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  // Not in C, which trusts the file: as PR_LoadClientProgs
  if (fileData.byteLength < DPROGRAMS_SIZE) {
    prHostError("progs.dat is not a progs file");
  }
  const header = prParseHeader(fileData);

  // Not in C, which takes only version 6: FTE's version 7 as well
  const versionError = prVersionError(header);
  if (versionError !== null) {
    prHostError("progs.dat " + versionError); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  if (header.crc !== prProfile.headerCrc) {
    prHostError(
      "progs.dat system vars have been modified, progdefs.h is out of date",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  const headerError = prHeaderError(header, fileData.byteLength);
  if (headerError !== null) {
    prHostError("progs.dat " + headerError); // not in C, which trusts it
  }

  const file = prParseProgs(fileData, header);
  if (typeof file === "string") {
    // id: Sys_Error; Ironwail's Host_Error (deliberate deviation). C's own
    // text names no file and is kept as it is; the others get the file's name.
    prHostError(file.startsWith("PR_LoadProgs:") ? file : "progs.dat " + file);
  }
  // Ironwail PR_LoadProgs: the previous progs goes before the new one is
  // installed (a bad file, refused above, leaves it), its files saved and what
  // its builtins hold freed
  // @see Ironwail Quake/pr_edict.c PR_LoadProgs
  // Deviation: FTEQW's hash table 0 is "game-persistent", which the references
  // with no hash tables can't show, so a new map's progs keeps it; the
  // server's shutdown frees it with the rest.
  const table0 = prStrbufTable0(qcvm);
  prClearProgs(qcvm);
  prStrbufRestoreTable0(qcvm, table0);
  prInstallProgs(file);

  // bind "= #0" builtins by name, and reset per-progs builtin state
  prProfile.initProgsBuiltins();

  // Ironwail PR_LoadProgs (QCEXTFIELD)
  prExtfields.alpha = edFindFieldOffset("alpha");
  prExtfields.scale = edFindFieldOffset("scale");
  prExtfields.traileffectnum = edFindFieldOffset("traileffectnum");
  prExtfields.emiteffectnum = edFindFieldOffset("emiteffectnum");
  prExtfields.gravity = edFindFieldOffset("gravity");
  prExtfields.items2 = edFindFieldOffset("items2");
  prExtfields.button3 = edFindFieldOffset("button3");
  prExtfields.button4 = edFindFieldOffset("button4");
  prExtfields.button5 = edFindFieldOffset("button5");
  prExtfields.button6 = edFindFieldOffset("button6");
  prExtfields.button7 = edFindFieldOffset("button7");
  prExtfields.button8 = edFindFieldOffset("button8");
  prExtfields.movement = edFindFieldOffset("movement");
  // the fields a pmove step reads: .customphysics keeps a player off it
  // (server/pmove_driver.ts svPmoveMovable), and #347 keeps jump held and
  // the ladder in .pmove_flags (Quakespasm-Spiked PF_both_pmove)
  prExtfields.customphysics = edFindFieldOffset("customphysics");
  prExtfields.pmove_flags = edFindFieldOffset("pmove_flags");
  // a SOLID_PORTAL's transform, which pmove calls to move a player through
  prExtfields.camera_transform = edFindFieldOffset("camera_transform");
  prExtfields.nodrawtoclient = edFindFieldOffset("nodrawtoclient");
  prExtfields.drawonlytoclient = edFindFieldOffset("drawonlytoclient");
  prExtfields.viewmodelforclient = edFindFieldOffset("viewmodelforclient");
  prExtfields.exteriormodeltoclient = edFindFieldOffset(
    "exteriormodeltoclient",
  );
  prExtfields.customizeentityforclient = edFindFieldOffset(
    "customizeentityforclient",
  );
  prExtfields.SendEntity = edFindFieldOffset("SendEntity");
  prExtfields.SendFlags = edFindFieldOffset("SendFlags");
  prExtfields.pvsflags = edFindFieldOffset("pvsflags");

  // Quakespasm-Spiked PR_ClearProgs clears the whole qcvm_t: a new progs
  // rotates pushers only once it asks for DP_SV_ROTATINGBMODEL
  qcvm.rotatingBmodel = false;
  qcvm.warnedRotatingBmodel = false;
  // Quakespasm-Spiked PR_EnableExtensions: the rerelease's progs declares
  // ex_centerprint and not centerprint
  qcvm.qexProgs = edFindFunctionIndex("ex_centerprint") > 0 &&
    edFindFunctionIndex("centerprint") <= 0;
  qcvm.prEffectsMask = prFindSupportedEffects();
  // -1 is a rerelease progs: its quad and pent bits are translated instead
  qcvm.brokenEffects = qcvm.prEffectsMask === -1;
  qcvm.protocol = PROTOCOL_ICARO; // the server speaks only this (signon.ts)

  // Ironwail PR_EnableExtensions, for the server's progs
  prExtfuncs.SV_ParseClientCommand = 0;
  prExtfuncs.clientCommand = 0;
  prExtfuncs.EndFrame = 0;
  prExtfuncs.SV_ParseConnectionlessPacket = 0;
  // the player physics a progs replaces or skips pmove with
  // (server/qc_overrides.ts; SV_PlayerPhysics not at pr_no_playerphysics 1),
  // and id1's .pausetime, which a pmove step can't hold still
  // @see Quakespasm-Spiked Quake/progs.h QCEXTFUNCS_GAME SV_RunClientCommand
  // @see FTEQW engine/server/pr_cmds.c SV_PlayerPhysics
  prExtfuncs.SV_PlayerPhysics = pr_no_playerphysics.value !== 0 ?
    0 :
    Math.max(0, edFindFunctionIndex("SV_PlayerPhysics"));
  prExtfuncs.SV_RunClientCommand = Math.max(
    0,
    edFindFunctionIndex("SV_RunClientCommand"),
  );
  prExtfuncs.pausetime = edFindFieldOffset("pausetime");
  if (pr_checkextension.value !== 0) {
    prFindParseClientCommand();
    // @see Quakespasm-Spiked Quake/progs.h QCEXTFUNCS_GAME EndFrame
    prExtfuncs.EndFrame = Math.max(0, edFindFunctionIndex("EndFrame"));
    // @see FTEQW engine/server/pr_cmds.c PR_GameCodePacket
    prExtfuncs.SV_ParseConnectionlessPacket = Math.max(
      0,
      edFindFunctionIndex("SV_ParseConnectionlessPacket"),
    );
    prEnableAutocvars();
  }
}

/**
 * The server progs' optional entry points (Ironwail's and QSS's extfuncs), as
 * function numbers, 0 without one; and the offset of the string
 * SV_ParseClientCommand's argument is passed in
 */
export const prExtfuncs = {
  SV_ParseClientCommand: 0,
  clientCommand: 0,
  EndFrame: 0,
  SV_ParseConnectionlessPacket: 0,
  SV_PlayerPhysics: 0,
  SV_RunClientCommand: 0,
  /** The .pausetime field's offset, -1 without one */
  pausetime: -1,
};

/** The longest clc_stringcmd, with its NUL (msgReadString) */
export const CLIENT_COMMAND_SIZE = 2048;

function prFindParseClientCommand(): void {
  const fnum = edFindFunctionIndex("SV_ParseClientCommand");
  if (fnum <= 0) return;

  prExtfuncs.SV_ParseClientCommand = fnum;
  // C passes the message reader's static buffer: here, one string of the
  // longest command's size, written again for each (a temp string would cut
  // it at STRINGTEMP_LENGTH)
  prExtfuncs.clientCommand = prAppendString(
    "\0".repeat(CLIENT_COMMAND_SIZE - 1),
  );
}

// autocvar_ globals -- Ironwail pr_edict.c

const AUTOCVAR_PREFIX = "autocvar_";

/** Gives the active VM's autocvar global def its cvar's value */
function prSetAutocvar(def: DDef, value: string): void {
  const globals = qcvm.prGlobals;
  if ((def.type & ~DEF_SAVEGLOBAL) === ev_string) {
    // Ironwail ED_RezoneString: the last value's string is freed, so that a
    // cvar that keeps changing doesn't grow the string table
    prUnzoneString(globals.getInt32(def.ofs));
    globals.setInt32(def.ofs, prZoneString(value));
  } else if ((def.type & ~DEF_SAVEGLOBAL) === ev_entity) {
    // Deliberate deviation from Ironwail and Quakespasm-Spiked, whose
    // ED_ParseEpair runs EDICT_NUM(atoi(s)) here, and so Host_Errors: the
    // server's progs loads before sv.max_edicts is set, and EDICT_NUM refuses
    // every number then. The number is stored as it is, without edParseEpair's
    // lookup, which has no table at that point (svSpawnServer sets sv.edicts
    // after prLoadProgs); it is checked where a program uses it, as for any
    // entity global. atoi: junk is the world.
    globals.setInt32(def.ofs, parseInt(value, 10) || 0);
  } else {
    edParseEpair(globals, def, value);
  }
}

/**
 * Ironwail PR_EnableExtensions' autocvars, for the active VM: each
 * "autocvar_name" global takes the value of the cvar name, which is created
 * from the global's value if there is none. A created cvar is never saved
 * (cvarCreate).
 */
export function prEnableAutocvars(): void {
  cvarSetAutocvarCallback(prAutoCvarChanged);

  const defs = qcvm.prGlobaldefs;
  for (let i = 0; i < qcvm.prGlobaldefs.length; i++) {
    const def = defs[i];
    const name = prGetString(def.sName);
    if (
      name.startsWith(AUTOCVAR_PREFIX) === false ||
      name.length === AUTOCVAR_PREFIX.length
    ) {
      continue;
    }

    const variable = cvarCreate(
      name.slice(AUTOCVAR_PREFIX.length),
      prUglyValueString(def.type, qcvm.prGlobals, def.ofs),
    );
    if (variable === null) continue; // a command's name

    prSetAutocvar(def, variable.string);
    variable.autocvar = true;
  }
}

/** Sets the active VM's global for the cvar, if it has one */
function prUpdateAutocvar(variable: Cvar): void {
  const def = edFindGlobal(AUTOCVAR_PREFIX + variable.name);
  if (def !== null) prSetAutocvar(def, variable.string);
}

/**
 * Ironwail PR_AutoCvarChanged: updates the global in both VMs. Either may be
 * active (a QuakeC cvar_set), and is active again afterwards.
 * @see Ironwail Quake/pr_edict.c PR_AutoCvarChanged
 */
function prAutoCvarChanged(variable: Cvar): void {
  const active = qcvm;
  if (active !== svQcvm) prSwitchQCVM(null);
  try {
    if (svQcvm.progs !== null) prUpdateAutocvar(variable);
    if (clQcvm.progs !== null) {
      prSwitchQCVM(clQcvm);
      try {
        prUpdateAutocvar(variable);
      } finally {
        prSwitchQCVM(null);
      }
    }
  } finally {
    if (active !== svQcvm) prSwitchQCVM(active);
  }
}

/**
 * Ironwail PR_LoadProgs's messages for the header CRCs it knows. Not its
 * 22390 (full csqc) and 52195 (obsolete csqc): those are csprogs headers,
 * which prHeaderKind runs, so no program gets here with them.
 */
function prUnsupportedCRC(crc: number): string {
  switch (crc) {
    case 54730:
      return " - quakeworld gamecode is not supported";
    case 26940:
      return " - prerelease gamecode is not supported";
    case 32401:
      return " - tenebrae gamecode is not supported";
    case 38488: // hexen2 release
    case 26905: // hexen2 mission pack
    case 14046: // hexen2 demo
      return " - hexen2 gamecode is not supported";
    default:
      return " system vars are not supported";
  }
}

/**
 * Ironwail PR_LoadProgs with fatal false, for csprogs.dat: loads it into the
 * active VM, which must not be the server's, or prints why not, leaves that VM
 * unloaded and returns false. None of the server's load steps run. The caller
 * sets the VM's builtins afterwards. Its limit is max_edicts, as
 * Quakespasm-Spiked's CL_LoadCSProgs. Deviation: the VM gets the world edict
 * only, and the rest as edAlloc takes them (QSS allocates max_edicts).
 */
export function prLoadClientProgs(
  fileData: ArrayBuffer | null,
  filename: string,
): boolean {
  if (qcvm === svQcvm) sysError("PR_LoadClientProgs: the server's qcvm");
  prClearProgs(qcvm);

  if (fileData === null) {
    return false;
  }

  conDPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  if (fileData.byteLength < DPROGRAMS_SIZE) {
    conPrintf("%s is not a progs file\n", filename);
    return false;
  }

  const header = prParseHeader(fileData);
  const versionError = prVersionError(header);
  if (versionError !== null) {
    conPrintf("%s ABI set not supported (%s)\n", filename, versionError);
    return false;
  }
  const kind = prHeaderKind(header.crc, prProfile.headerCrc);
  if (kind === null) {
    conPrintf("%s%s\n", filename, prUnsupportedCRC(header.crc));
    return false;
  }
  const headerError = prHeaderError(
    header,
    fileData.byteLength,
    kind === "profile",
  );
  if (headerError !== null) {
    conPrintf("%s %s\n", filename, headerError);
    return false;
  }

  const file = prParseProgs(fileData, header);
  if (typeof file === "string") {
    conPrintf("%s: %s\n", filename, file);
    return false;
  }
  // FTE's and DarkPlaces' headers put the system fields and globals where
  // their program says; the engine's are found by name (layout.ts)
  let named: NamedGlobals | null = null;
  if (kind !== "profile") {
    file.header.entityfields = prRelocateFields(file);
    if (file.header.entityfields > 0x10000) {
      conPrintf("%s: too many entity fields\n", filename);
      return false;
    }
    const found = prNamedGlobals(file);
    if (typeof found === "string") {
      conPrintf("%s: %s\n", filename, found);
      return false;
    }
    named = found;
    file.globals = found.globals;
  }
  prInstallProgs(file, named);
  qcvm.prHeaderKind = kind;

  const table = prEdictTable();
  // as Quakespasm-Spiked's csqc, whose edicts are allocated at load: here
  // they are grown in chunks (edAlloc), so the table starts with the world.
  // The world has a buffer of its own until the program is accepted
  // (prAllocClientEdicts), so a rejected one allocates no block.
  prEdicts().push(new Edict(0, header.entityfields));
  table.numEdicts = 1;
  table.maxEdicts = edMaxEdicts();

  const ext = qcvm.extfields;
  ext.alpha = edFindFieldOffset("alpha");
  ext.scale = edFindFieldOffset("scale");
  ext.gravity = edFindFieldOffset("gravity");
  ext.colormod = edFindFieldOffset("colormod");
  ext.frame2 = edFindFieldOffset("frame2");
  ext.lerpfrac = edFindFieldOffset("lerpfrac");
  ext.frame1time = edFindFieldOffset("frame1time");
  ext.frame2time = edFindFieldOffset("frame2time");
  ext.frame3 = edFindFieldOffset("frame3");
  ext.frame4 = edFindFieldOffset("frame4");
  ext.lerpfrac3 = edFindFieldOffset("lerpfrac3");
  ext.lerpfrac4 = edFindFieldOffset("lerpfrac4");
  ext.frame3time = edFindFieldOffset("frame3time");
  ext.frame4time = edFindFieldOffset("frame4time");
  ext.renderflags = edFindFieldOffset("renderflags");
  ext.entnum = edFindFieldOffset("entnum");
  ext.drawmask = edFindFieldOffset("drawmask");
  ext.predraw = edFindFieldOffset("predraw");
  ext.customphysics = edFindFieldOffset("customphysics");
  ext.pmove_flags = edFindFieldOffset("pmove_flags");
  ext.tag_entity = edFindFieldOffset("tag_entity");
  ext.tag_index = edFindFieldOffset("tag_index");
  ext.skeletonindex = edFindFieldOffset("skeletonindex");
  ext.basebone = edFindFieldOffset("basebone");
  ext.baseframe = edFindFieldOffset("baseframe");
  ext.baseframe2 = edFindFieldOffset("baseframe2");
  ext.baseframe1time = edFindFieldOffset("baseframe1time");
  ext.baseframe2time = edFindFieldOffset("baseframe2time");
  ext.baselerpfrac = edFindFieldOffset("baselerpfrac");

  return true;
}

/**
 * Ironwail pr_edict.c
 * @see QuakeSpasm Quake/pr_edict.c PR_HasGlobal
 */
function prHasGlobal(name: string, value: number): boolean {
  const g = edFindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === ev_float &&
    qcvm.prGlobals.getFloat(g.ofs) === value;
}

/**
 * Ironwail's test for the 2021 rerelease's effect bits: a progs that doesn't
 * define them loses quad and pent (e.g. Arcane Dimensions uses bit 32 for its
 * explosions). Deviations: bit 64 stays, being `EF_BLUE` as in
 * Quakespasm-Spiked, and the rerelease's progs by Quakespasm-Spiked's test
 * (`qexProgs`) counts too, so its candle bit never glows blue.
 * @see Ironwail Quake/pr_edict.c PR_FindSupportedEffects
 * @see QuakeSpasm Quake/pr_edict.c PR_FindSupportedEffects
 */
export function prFindSupportedEffects(): number {
  const isqex = qcvm.qexProgs ||
    prHasGlobal("EF_QUADLIGHT", EF_QEX_QUADLIGHT) &&
      (prHasGlobal("EF_PENTLIGHT", EF_QEX_PENTALIGHT) ||
        prHasGlobal("EF_PENTALIGHT", EF_QEX_PENTALIGHT));
  return isqex ? -1 : -1 & ~(EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT);
}

/** @see WinQuake/pr_exec.c PR_Profile_f */
function prProfileF(): void {
  let num = 0;

  do {
    let max = 0;
    let best: DFunction | null = null;

    for (let i = 0; i < qcvm.prFunctions.length; i++) {
      const f = qcvm.prFunctions[i];
      if (f.profile > max) {
        max = f.profile;
        best = f;
      }
    }

    if (best !== null) {
      if (num < 10) {
        conPrintf("%7i %s\n", best.profile, prGetString(best.sName));
      }

      num++;
      best.profile = 0;
    } else {
      break;
    }
  } while (true);
}

/**
 * progs is the game's QuakeC profile (GameModule.progs, game_module.ts): its
 * header CRC, builtins and extension cvar. Icaro's addition to the C
 * signature, which had them at link time.
 * @see WinQuake/pr_edict.c PR_Init
 */
export function prInit(progs: ProgsProfile): void {
  prProfile.headerCrc = progs.headerCrc;
  prProfile.initProgsBuiltins = progs.initProgsBuiltins;

  // Web-only: with the server in a Worker they print its edicts, there
  cmdAddCommand("edict", edictDeps.localServerCommand(edPrintEdictF));
  cmdAddCommand("edicts", edictDeps.localServerCommand(edPrintEdicts));
  cmdAddCommand("edictcount", edictDeps.localServerCommand(edCount));
  cmdAddCommand("profile", edictDeps.localServerCommand(prProfileF));

  cvarRegisterVariable(nomonsters);
  cvarRegisterVariable(max_edicts); //johnfitz
  cvarRegisterVariable(gamecfg);
  cvarRegisterVariable(scratch1);
  cvarRegisterVariable(scratch2);
  cvarRegisterVariable(scratch3);
  cvarRegisterVariable(scratch4);
  cvarRegisterVariable(savedgamecfg);
  cvarRegisterVariable(saved1);
  cvarRegisterVariable(saved2);
  cvarRegisterVariable(saved3);
  cvarRegisterVariable(saved4);
  // Ironwail registers it in SV_Init; it lives here, shared by
  // both VMs
  if (progs.checkextensionCvar !== null) {
    cvarRegisterVariable(progs.checkextensionCvar);
  }
  // FTEQW registers it with the other progs cvars (pr_bgcmd.c
  // PF_Common_RegisterCvars)
  cvarRegisterVariable(pr_brokenfloatconvert);
  // FTEQW's, with the server's progs cvars (pr_cmds.c PR_Init)
  cvarRegisterVariable(pr_no_playerphysics);

  progs.initBuiltins();
}

/**
 * Gives an accepted client program's table its block of maxEdicts rows
 * (prAllocEdicts), before any of its code runs. The world's fields so far
 * are copied to its row. prLoadClientProgs doesn't, as the client tries
 * csprogs.dat and progs.dat (csqc/program.ts clLoadCSProgsFrom) and refuses
 * most: a refused one would have allocated the whole block.
 */
export function prAllocClientEdicts(): void {
  const table = prEdictTable();
  const world = prEdicts()[0];
  const edicts = prAllocEdicts(1, world._entityfields, table.maxEdicts);
  edicts[0]._intView.set(world._intView);
  table.edicts = edicts;
}

/**
 * A table's edicts: one word block of `capacity` rows, as C's sv.edicts is
 * one allocation of max_edicts, and the first `count` records, whose fields
 * view their rows. edGrowEdicts adds the later records.
 */
export function prAllocEdicts(
  count: number,
  entityfields: number,
  capacity: number = count,
): EdictRows {
  const rows = Math.max(capacity, count);
  // a row is at least one word; an edict's own views are entityfields
  const words = Math.max(entityfields, 1);
  const buffer = new ArrayBuffer(rows * words * 4);
  const block: WordBlock = {
    ints: new Int32Array(buffer),
    floats: new Float32Array(buffer),
    words,
    capacity: rows,
  };
  const edicts = Object.assign([] as Edict[], { block });
  for (let i = 0; i < count; i++) {
    edicts.push(new Edict(i, entityfields, block));
  }
  return edicts;
}
