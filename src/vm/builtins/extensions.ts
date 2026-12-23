/**
 * What checkextension answers from: the extension names Ironwail knows, the
 * lists of those the server's and the client's builtins offer, and the gates
 * that open them.
 *
 * Origin: Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c
 *
 * @module
 */

import { OFS_PARM0, OFS_RETURN } from "../opcodes.ts";
import { clQcvm, prSetGlobalFloat, qcvm } from "../progs.ts";
import { prGlobalString } from "../progs_strings.ts";
import { cvarCreate } from "../../console/cvar.ts";
import {
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
} from "../../net/protocol/protocol_defs.ts";
import { pfFixme } from "./core.ts";

/**
 * The extension names Ironwail knows (progs.h QCEXTENSIONS_ALL, in its order;
 * pr_exec.c pr_extnames). Index 0 is the standard instruction set. The
 * builtin table tags each extension builtin with one of these. checkextension
 * answers from `prQcextensions` (the server) or `prClientQcextensions`, not from this list.
 */
export const prExtnames = [
  "STD_QC",
  "FRIK_FILE",
  "FTE_STRINGS",
  "FTE_QC_CHECKCOMMAND",
  "DP_QC_ETOS",
  "DP_QC_MINMAXBOUND",
  "DP_QC_SINCOSSQRTPOW",
  "DP_QC_ASINACOSATANATAN2TAN",
  "DP_QC_VECTORVECTORS",
  "DP_QC_STRING_CASE_FUNCTIONS",
  "DP_QC_SPRINTF",
  "DP_QC_TOKENIZE_CONSOLE",
  "DP_QC_STRFTIME",
  "KRIMZON_SV_PARSECLIENTCOMMAND",
];

/** When checkextension may offer an extension, beyond its builtins existing */
type QcExtensionGate =
  /** always */
  | 0
  /** not to the 2021 rerelease's progs (Quakespasm-Spiked PR_NotQEX) */
  | 1
  /** when entities carry alpha (PR_Can_Ent_Alpha) */
  | 2
  /** when entities carry scale (PR_Can_Ent_Scale) */
  | 3
  /** while the rerelease's effect bits are translated (PR_Can_EX_EXTENDED_EF) */
  | 4
  /** when entities carry a colormod (PR_Can_Ent_ColorMod): Icaro's protocol */
  | 5;

/** One extension checkextension offers */
interface QcExtension {
  readonly name: string;
  /** Builtin numbers it promises: each must be bound in the asking VM */
  readonly builtins: readonly number[];
  readonly gate: QcExtensionGate;
  /** Its blocking cvar, `pr_ext_<name>` in lower case */
  readonly cvar: string;
}

function qcExtension(
  name: string,
  builtins: readonly number[],
  gate: QcExtensionGate = 0,
): QcExtension {
  return { name, builtins, gate, cvar: "pr_ext_" + name.toLowerCase() };
}

/**
 * The extensions checkextension offers: Quakespasm-Spiked's list, less every
 * name Icaro can't keep the whole promise of (FTEQW's QSG_Extensions gives
 * each name's builtins). Not offered: `DP_QC_TOKENIZE_CONSOLE` (its builtins
 * are here, but tokenize_console splits as tokenize does, as Ironwail's, and
 * nobody has checked that against the console's splitting),
 * `DP_SV_ROTATINGBMODEL` (see pfCheckextension), and the names whose
 * builtins, fields or engine features aren't ported.
 * @see Quakespasm-Spiked Quake/pr_ext.c qcextensions
 * @see FTEQW engine/common/pr_bgcmd.c QSG_Extensions
 */
export const prQcextensions: readonly QcExtension[] = [
  qcExtension("DP_CON_SET", []),
  qcExtension("DP_CON_SETA", []),
  qcExtension("DP_EF_NOSHADOW", []),
  qcExtension("DP_EF_BLUE", []),
  qcExtension("DP_EF_RED", []),
  qcExtension("DP_INPUTBUTTONS", []),
  qcExtension("DP_ENT_ALPHA", [], 2),
  qcExtension("DP_ENT_COLORMOD", [], 5),
  qcExtension("DP_ENT_SCALE", [], 3),
  qcExtension("DP_ENT_TRAILEFFECTNUM", []),
  qcExtension("DP_QC_AUTOCVARS", []),
  qcExtension("DP_QC_ASINACOSATANATAN2TAN", [471, 472, 473, 474, 475]),
  qcExtension("DP_QC_COPYENTITY", [400]),
  qcExtension("DP_QC_CRC16", [494]),
  qcExtension("DP_QC_CVAR_DEFSTRING", [482]),
  qcExtension("DP_QC_CVAR_STRING", [448]),
  qcExtension("DP_QC_CVAR_TYPE", [495]),
  qcExtension("DP_QC_ETOS", [65]),
  qcExtension("DP_QC_FINDCHAIN", [402]),
  qcExtension("DP_QC_FINDCHAINFLAGS", [450]),
  qcExtension("DP_QC_FINDCHAINFLOAT", [403]),
  qcExtension("DP_QC_FINDFLAGS", [449]),
  qcExtension("DP_QC_FINDFLOAT", [98], 1),
  qcExtension("DP_QC_FS_SEARCH", [444, 445, 446, 447]),
  qcExtension("DP_QC_FS_SEARCH_PACKFILE", [444, 445, 446, 447]),
  qcExtension("DP_QC_GETSURFACE", [434, 435, 436, 437, 438, 439]),
  qcExtension("DP_QC_MINMAXBOUND", [94, 95, 96], 1),
  qcExtension("DP_QC_MULTIPLETEMPSTRINGS", []),
  qcExtension("DP_QC_RANDOMVEC", [91], 1),
  qcExtension("DP_QC_SINCOSSQRTPOW", [60, 61, 62, 97], 1),
  qcExtension("DP_QC_SPRINTF", [627]),
  qcExtension("DP_QC_STRFTIME", [478]),
  qcExtension("DP_QC_STRING_CASE_FUNCTIONS", [480, 481]),
  qcExtension("DP_QC_STRINGBUFFERS", [
    460,
    461,
    462,
    463,
    464,
    465,
    466,
    467,
    468,
    469,
  ]),
  qcExtension("DP_QC_STRINGCOLORFUNCTIONS", [476, 477]),
  qcExtension("DP_QC_STRREPLACE", [484, 485]),
  qcExtension("DP_QC_TOKENIZEBYSEPARATOR", [479]),
  qcExtension("DP_QC_TRACEBOX", [90], 1),
  qcExtension("DP_QC_TRACETOSS", [64]),
  qcExtension("DP_QC_URI_ESCAPE", [510, 511]),
  qcExtension("DP_QC_VECTOANGLES_WITH_ROLL", [51]),
  qcExtension("DP_QC_VECTORVECTORS", [432]),
  qcExtension("DP_REGISTERCVAR", [93], 1),
  qcExtension("DP_QC_WHICHPACK", [503]),
  qcExtension("DP_SV_CUSTOMIZEENTITYFORCLIENT", []),
  qcExtension("DP_SV_DRAWONLYTOCLIENT", []),
  qcExtension("DP_SV_NODRAWTOCLIENT", []),
  qcExtension("DP_SV_PRECACHEANYTIME", []),
  qcExtension("DP_SV_SETCOLOR", [401]),
  qcExtension("DP_SV_SPAWNFUNC_PREFIX", []),
  // drawn by the scripted particles, once r_particledesc names a config
  qcExtension("DP_TE_STANDARDEFFECTBUILTINS", [
    418,
    419,
    420,
    421,
    422,
    423,
    424,
    425,
    426,
    427,
    428,
    429,
    430,
    431,
  ]),
  qcExtension("DP_TE_PARTICLERAIN", [409]),
  qcExtension("DP_TE_PARTICLESNOW", [410]),
  // FTEQW lists multicast and clientstat for EXT_CSQC, and Quakespasm-Spiked's
  // globalstat is the one EXT_CSQC_1 adds
  qcExtension("EXT_CSQC", [82, 232]),
  qcExtension("EXT_CSQC_1", [82, 232, 233]),
  qcExtension("EX_EXTENDED_EF", [], 4),
  qcExtension(
    "FRIK_FILE",
    [81, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119],
    1,
  ),
  qcExtension("EXT_BITSHIFT", [218]),
  qcExtension("FTE_MEMALLOC", [384, 385, 386, 387, 388, 389, 390]),
  qcExtension("FTE_MULTITHREADED", [210, 211, 212]),
  qcExtension("FTE_PART_NAMESPACES", []),
  qcExtension("FTE_PART_NAMESPACE_EFFECTINFO", []),
  qcExtension("FTE_QC_CHECKCOMMAND", [294]),
  qcExtension("FTE_QC_CROSSPRODUCT", []),
  qcExtension("FTE_QC_INFOKEY", [80, 81], 1),
  qcExtension("FTE_QC_INTCONV", [259, 260, 261, 262]),
  qcExtension(
    "FTE_STRINGS",
    [221, 222, 223, 224, 225, 226, 227, 228, 229, 230],
    1,
  ),
  qcExtension("FTE_SV_POINTPARTICLES", [335, 336, 337]),
  qcExtension("KRIMZON_SV_PARSECLIENTCOMMAND", [440, 441, 442]),
];

/**
 * The extensions the client program's checkextension offers: the server's
 * list and the names only the client has the builtins of. A name is offered
 * only while every builtin it lists is bound in the asking VM, so the
 * server's names the client program doesn't bind answer 0 there. As in FTEQW,
 * whose CSQC answers from its own list.
 * @see FTEQW engine/common/pr_bgcmd.c QSG_Extensions
 */
export const prClientQcextensions: readonly QcExtension[] = [
  // the client's EXT_CSQC names promise its own builtins, not the server's
  ...prQcextensions.filter((e) => !e.name.startsWith("EXT_CSQC")),
  qcExtension("EXT_CSQC", [300, 301, 302, 303, 304]),
  qcExtension("EXT_CSQC_1", [300, 301, 302, 303, 304, 371]),
  qcExtension("DP_GFX_FONTS", [356, 357]),
  qcExtension("DP_CSQC_SETPAUSE", [531]),
  qcExtension("FTE_QC_CUSTOMSKINS", [376, 377, 378, 379]),
  // the client's common builtins (shared.ts)
  // the server list (host_cache.ts)
  qcExtension(
    "FTE_CSQC_SERVERBROWSER",
    [611, 612, 615, 616, 617, 618, 619, 620, 621, 622, 623, 624],
  ),
  // the program's own consoles (console.ts)
  qcExtension("FTE_CSQC_ALTCONSOLES", [391, 392, 393, 394]),
];

const prQcextensionIndex = new Map<string, QcExtension>(
  prQcextensions.map((e) => [e.name, e]),
);

const prClientQcextensionIndex = new Map<string, QcExtension>(
  prClientQcextensions.map((e) => [e.name, e]),
);

function prExtensionGateOpen(gate: QcExtensionGate): boolean {
  switch (gate) {
    case 0:
      return true;
    case 1:
      return qcvm.qexProgs === false;
    case 2:
      return qcvm.protocol !== PROTOCOL_VERSION;
    case 3:
      return qcvm.protocol === PROTOCOL_RMQ ||
        qcvm.protocol === PROTOCOL_ICARO;
    case 4:
      return qcvm.brokenEffects;
    case 5:
      return qcvm.protocol === PROTOCOL_ICARO;
  }
}

/**
 * float(string extname) checkextension = #99
 *
 * As Quakespasm-Spiked, for the names in `prQcextensions` (the client's
 * program: `prClientQcextensions`): true when the
 * name's gate is open (not the rerelease's progs; entities that carry alpha
 * or scale), every builtin it promises is bound in the asking VM (the
 * client's has fewer), and its `pr_ext_<name>` cvar, made on the first
 * question, isn't 0. Every other name is false. Ironwail answered only
 * FTE_QC_CHECKCOMMAND, to keep Arcane Dimensions 1.42 off its broken DP path;
 * Icaro targets the latest Arcane Dimensions instead.
 *
 * Asking for DP_SV_ROTATINGBMODEL lets the progs' pushers rotate
 * (`qcvm.rotatingBmodel`, SV_Physics_Pusher), as in Quakespasm-Spiked, whose
 * PR_CanPushRotate records the question. Deviation: the answer stays false,
 * where Quakespasm-Spiked says true, because world.ts doesn't clip against
 * a rotated brush model (Quakespasm-Spiked's world.c does), so a mod that
 * trusts it would get rotating doors that collide unrotated.
 *
 * Asking for DP_EF_RED or DP_EF_BLUE says the progs means those lights by
 * bits 128 and 64, so the server stops translating those. A rerelease progs
 * still has its 16 and 32 sent as blue and red (svWireEffects; Quakespasm-Spiked
 * sends them raw).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkextension
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_CanPushRotate
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_Can_EF_Red_Blue
 * @see Ironwail Quake/pr_cmds.c PF_checkextension
 */
export function pfCheckextension(): void {
  const name = prGlobalString(OFS_PARM0);
  if (name === "DP_SV_ROTATINGBMODEL") {
    qcvm.rotatingBmodel = true;
  }
  if (name === "DP_SV_PRECACHEANYTIME") {
    qcvm.precacheAnyTime = true;
  }
  if (name === "DP_EF_RED" || name === "DP_EF_BLUE") {
    qcvm.brokenEffects = false;
  }
  prSetGlobalFloat(OFS_RETURN, prOffersExtension(name) ? 1 : 0);
}

function prOffersExtension(name: string): boolean {
  const ext = (qcvm === clQcvm ? prClientQcextensionIndex : prQcextensionIndex)
    .get(name);
  if (ext === undefined || prExtensionGateOpen(ext.gate) === false) {
    return false;
  }
  for (const n of ext.builtins) {
    const b = qcvm.prBuiltins[n];
    if (b === undefined || b === pfFixme) return false;
  }
  const v = cvarCreate(ext.cvar, "1");
  return v === null || v.value !== 0;
}
