// Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// QuakeC built-in functions
// The server VM's builtin table and its init. The builtins that need server
// state are in this folder, one file per job; the ones Ironwail shares with its
// client VM are in src/vm/builtins/ (core.ts and its neighbours).

import {
  type Builtin,
  prGlobalFloat,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { prGetString, prGlobalString } from "../../vm/progs_strings.ts";
import { OFS_PARM0, OFS_RETURN } from "../../vm/opcodes.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { sysFloatTime } from "../../platform/sys.ts";
import {
  MAX_BUILTINS,
  pfBreak,
  pfCheckcommand,
  pfDprint,
  pfFixme,
  pfLocalcmd,
  pfPrint,
  pfTraceoff,
  pfTraceon,
} from "../../vm/builtins/core.ts";
import {
  pfAcos,
  pfAnglemod,
  pfAsin,
  pfAtan,
  pfAtan2,
  pfBound,
  pfCeil,
  pfCos,
  pfCrossproduct,
  pfFabs,
  pfFloor,
  pfMax,
  pfMin,
  pfMod,
  pfNormalize,
  pfPow,
  pfRandom,
  pfRandomvec,
  pfRint,
  pfSin,
  pfSqrt,
  pfTan,
  pfVectoangles,
  pfVectorvectors,
  pfVectoyaw,
  pfVlen,
} from "../../vm/builtins/math.ts";
import {
  pfArgC,
  pfArgV,
  pfTokenize,
  pfTokenizebyseparator,
  pfTokenizeConsole,
} from "../../vm/builtins/tokenize.ts";
import { pfCheckextension } from "../../vm/builtins/extensions.ts";
import {
  pfChr2str,
  pfEtos,
  pfFtoi,
  pfFtos,
  pfHtos,
  pfItof,
  pfItos,
  pfSprintf,
  pfStof,
  pfStoh,
  pfStoi,
  pfStov,
  pfStr2chr,
  pfStrcat,
  pfStrconv,
  pfStrdecolorize,
  pfStrftime,
  pfStrireplace,
  pfStrlen,
  pfStrlennocol,
  pfStrncasecmp,
  pfStrncmp,
  pfStrpad,
  pfStrreplace,
  pfStrstrofs,
  pfStrtolower,
  pfStrtoupper,
  pfStrunzone,
  pfStrzone,
  pfSubstring,
  pfVtos,
} from "../../vm/builtins/strings.ts";
import {
  pfCvar,
  pfCvarDefstring,
  pfCvarSet,
  pfCvarString,
  pfCvarType,
  pfInfoadd,
  pfInfoget,
  pfRegistercvarSaving,
} from "../../vm/builtins/cvars.ts";
import { pfAbort, pfFork, pfSleep } from "../../vm/thread.ts";
import { pfCoredump, pfEprint } from "../../vm/shared_builtins.ts";
import {
  pfBufLoadfile,
  pfBufWritefile,
  pfFclose,
  pfFcopy,
  pfFexists,
  pfFgets,
  pfFopen,
  pfFputs,
  pfFread,
  pfFremove,
  pfFrename,
  pfFseek,
  pfFseek64,
  pfFsize,
  pfFsize64,
  pfFwrite,
  pfRmtree,
} from "../../vm/builtins/files.ts";
import {
  pfSearchBegin,
  pfSearchEnd,
  pfSearchFopen,
  pfSearchGetfilemtime,
  pfSearchGetfilename,
  pfSearchGetfilesize,
  pfSearchGetpackagename,
  pfSearchGetsize,
  pfWhichpack,
} from "../../vm/builtins/search.ts";
import {
  pfGetsurfaceclippedpoint,
  pfGetsurfacenearpoint,
  pfGetsurfacenormal,
  pfGetsurfacenumpoints,
  pfGetsurfacepoint,
  pfGetsurfacetexture,
} from "./surfaces.ts";
import * as te from "./tempents.ts";
import * as pc from "../../vm/shared_builtins.ts";
import * as sb from "../../vm/string_buffer.ts";
import * as pj from "../../vm/json.ts";
import {
  pfFindchain,
  pfFindchainflags,
  pfFindchainfloat,
  pfFindflags,
  pfFindfloat,
  pfSetattachment,
} from "../../vm/builtins/entities.ts";
import {
  pfMemalloc,
  pfMemcpy,
  pfMemfill8,
  pfMemfree,
  pfMemgetval,
  pfMemptradd,
  pfMemsetval,
} from "../../vm/builtins/memalloc.ts";
import {
  pfParticle,
  pfParticleeffectnum,
  pfPointparticles,
  pfTeParticlerain,
  pfTeParticlesnow,
  pfTrailparticles,
} from "./particles.ts";
import { pfRunstandardplayerphysics } from "../qc_overrides.ts";
import { localClientPort, svCustomstats, svServer } from "../state.ts";
import { svMoveToGoal } from "../monster_move.ts";
import {
  pfChangeyaw,
  pfCheckbottom,
  pfDroptofloor,
  pfWalkmove,
  pfWalkpathtogoal,
  svClearMoveScratch,
} from "./move.ts";
import {
  pfAim,
  pfMakevectors,
  pfPointcontents,
  pfTracebox,
  pfTraceline,
  pfTracetoss,
  svClearTraceScratch,
} from "./trace.ts";
import {
  pfChangelevel,
  pfCheckPlayerEXFlags,
  pfFinalefinished,
  pfLightstyle,
  pfMakestatic,
  pfSetspawnparms,
} from "./level.ts";
import {
  pfCheckpvs,
  pfCopyentity,
  pfFind,
  pfFindradius,
  pfFindradiusList,
  pfGetmodelindex,
  pfNextent,
  pfPrecacheFile,
  pfPrecacheModel,
  pfPrecacheSound,
  pfRemove,
  pfSetmodel,
  pfSetorigin,
  pfSetsize,
  pfSpawn,
} from "./entity.ts";
import {
  pfBprint,
  pfCenterprint,
  pfMulticast,
  pfSprint,
  pfWriteAngle,
  pfWriteByte,
  pfWriteChar,
  pfWriteCoord,
  pfWriteEntity,
  pfWriteLong,
  pfWriteShort,
  pfWriteString,
} from "./write.ts";
import { pfAmbientsound, pfLocalsound, pfSound, pfStopsound } from "./sound.ts";
import {
  pfClientcommand,
  pfInfokey,
  pfInfokeyf,
  pfIsbackbuffered,
  pfSetcolors,
  pfStuffcmd,
} from "./client.ts";
import { pfError, pfObjerror } from "./errors.ts";
import { pfCheckclient } from "./checkclient.ts";
import { pfClientstat, pfGlobalstat } from "./stats.ts";

export { pfLeafIndexForPoint } from "./checkclient.ts";
export { pfChangeyaw } from "./move.ts";
export { pfMakestatic, pfSpawnFallback } from "./level.ts";

/**
 * Drops the builtins' scratch edicts for a new map. Not in C, whose traces are
 * on the stack: a scratch trace would keep the last map's edicts, and with
 * them its whole field block. Each use writes it before reading it.
 */
export function svClearBuiltinScratch(): void {
  svClearTraceScratch();
  svClearMoveScratch();
}

// Builtin dispatch table
// This matches the C pr_builtin[] array exactly

/** @see WinQuake/pr_cmds.c pr_builtin */
const prBuiltin = [
  pfFixme, // #0
  pfMakevectors, // void(entity e) makevectors = #1;
  pfSetorigin, // void(entity e, vector o) setorigin = #2;
  pfSetmodel, // void(entity e, string m) setmodel = #3;
  pfSetsize, // void(entity e, vector min, vector max) setsize = #4;
  pfFixme, // void(entity e, vector min, vector max) setabssize = #5;
  pfBreak, // void() break = #6;
  pfRandom, // float() random = #7;
  pfSound, // void(entity e, float chan, string samp) sound = #8;
  pfNormalize, // vector(vector v) normalize = #9;
  pfError, // void(string e) error = #10;
  pfObjerror, // void(string e) objerror = #11;
  pfVlen, // float(vector v) vlen = #12;
  pfVectoyaw, // float(vector v) vectoyaw = #13;
  pfSpawn, // entity() spawn = #14;
  pfRemove, // void(entity e) remove = #15;
  pfTraceline, // float(vector v1, vector v2, float tryents) traceline = #16;
  pfCheckclient, // entity() clientlist = #17;
  pfFind, // entity(entity start, .string fld, string match) find = #18;
  pfPrecacheSound, // void(string s) precache_sound = #19;
  pfPrecacheModel, // void(string s) precache_model = #20;
  pfStuffcmd, // void(entity client, string s) stuffcmd = #21;
  pfFindradius, // entity(vector org, float rad) findradius = #22;
  pfBprint, // void(string s) bprint = #23;
  pfSprint, // void(entity client, string s) sprint = #24;
  pfDprint, // void(string s) dprint = #25;
  pfFtos, // void(string s) ftos = #26;
  pfVtos, // void(string s) vtos = #27;
  pfCoredump, // #28
  pfTraceon, // #29
  pfTraceoff, // #30
  pfEprint, // void(entity e) debug print an entire entity = #31
  pfWalkmove, // float(float yaw, float dist) walkmove = #32
  pfFixme, // #33
  pfDroptofloor, // #34
  pfLightstyle, // #35
  pfRint, // #36
  pfFloor, // #37
  pfCeil, // #38
  pfFixme, // #39
  pfCheckbottom, // #40
  pfPointcontents, // #41
  pfFixme, // #42
  pfFabs, // #43
  pfAim, // #44
  pfCvar, // #45
  pfLocalcmd, // #46
  pfNextent, // #47
  pfParticle, // #48
  pfChangeyaw, // #49
  pfFixme, // #50
  pfVectoangles, // #51

  pfWriteByte, // #52
  pfWriteChar, // #53
  pfWriteShort, // #54
  pfWriteLong, // #55
  pfWriteCoord, // #56
  pfWriteAngle, // #57
  pfWriteString, // #58
  pfWriteEntity, // #59

  pfFixme, // #60 (Quake2: sin; set from prExtbuiltins)
  pfFixme, // #61 (Quake2: cos; set from prExtbuiltins)
  pfFixme, // #62 (Quake2: sqrt; set from prExtbuiltins)
  pfFixme, // #63 (Quake2: changepitch)
  pfFixme, // #64 (Quake2: TraceToss)
  pfFixme, // #65 (Quake2: etos; set from prExtbuiltins)
  pfFixme, // #66 (Quake2: WaterMove)

  svMoveToGoal, // #67
  pfPrecacheFile, // #68
  pfMakestatic, // #69

  pfChangelevel, // #70
  pfFixme, // #71

  pfCvarSet, // #72
  pfCenterprint, // #73

  pfAmbientsound, // #74

  pfPrecacheModel, // #75 precache_model2
  pfPrecacheSound, // #76 precache_sound2 is different only for qcc
  pfPrecacheFile, // #77

  pfSetspawnparms, // #78
];

// Names of id's builtins, for the name remap in prInitProgsBuiltins
// (Ironwail's pr_builtindefs). Index is the builtin number.
const prBuiltinNames = [
  null,
  "makevectors",
  "setorigin",
  "setmodel",
  "setsize",
  null,
  "break",
  "random",
  "sound",
  "normalize",
  "error",
  "objerror",
  "vlen",
  "vectoyaw",
  "spawn",
  "remove",
  "traceline",
  "checkclient",
  "find",
  "precache_sound",
  "precache_model",
  "stuffcmd",
  "findradius",
  "bprint",
  "sprint",
  "dprint",
  "ftos",
  "vtos",
  "coredump",
  "traceon",
  "traceoff",
  "eprint",
  "walkmove",
  null,
  "droptofloor",
  "lightstyle",
  "rint",
  "floor",
  "ceil",
  null,
  "checkbottom",
  "pointcontents",
  null,
  "fabs",
  "aim",
  "cvar",
  "localcmd",
  "nextent",
  "particle",
  "ChangeYaw",
  null,
  "vectoangles",
  "WriteByte",
  "WriteChar",
  "WriteShort",
  "WriteLong",
  "WriteCoord",
  "WriteAngle",
  "WriteString",
  "WriteEntity",
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  "movetogoal",
  "precache_file",
  "makestatic",
  "changelevel",
  null,
  "cvar_set",
  "centerprint",
  "ambientsound",
  "precache_model2",
  "precache_sound2",
  "precache_file2",
  "setspawnparms",
];

// Extension builtins: Ironwail's pr_builtindefs past id's #1-#78, in its
// order and with its numbers and extension tags (prExtnames; null for none).
// Number 0 means Ironwail gives it none: QuakeC declares it "= #0" and
// prInitProgsBuiltins binds it by name to a slot counting down from the top
// of the table, in this order. The CSQC-only rows (#316-#352) have no server
// builtin in Ironwail either, so they stay PF_Fixme: calling them is
// "unimplemented builtin", as there. #347 is Quakespasm-Spiked's server
// builtin as well (qc_overrides.ts).
/** A prExtbuiltins row: name, builtin, number (0: none), extension tag. */
type PrExtBuiltin = [
  name: string,
  func: Builtin,
  number: number,
  ext: string | null,
];

export const prExtbuiltins: PrExtBuiltin[] = [
  ["sin", pfSin, 60, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["cos", pfCos, 61, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["sqrt", pfSqrt, 62, "DP_QC_SINCOSSQRTPOW"], // float(float value)
  ["etos", pfEtos, 65, "DP_QC_ETOS"], // string(entity ent)
  // Deviation from Ironwail, which gives #79 and #80 to the 2021 re-release's
  // finaleFinished and localsound: Quakespasm-Spiked's numbers, as FTEQW's.
  // #79 is unassigned (pfFixme), #80 is infokey, and the re-release's
  // progs, which never call either by number, reach theirs by name (the
  // ex_* rows below). Their rows' slots count down as before.
  // @see Quakespasm-Spiked Quake/pr_ext.c extensionbuiltins
  ["infokey", pfInfokey, 80, null], // string(entity e, string key)
  ["stof", pfStof, 81, "FRIK_FILE"], // float(string)
  ["ex_centerprint", pfCenterprint, 0, null], // void(entity client, string s, ...)
  ["ex_bprint", pfBprint, 0, null], // void(string s, ...)
  ["ex_sprint", pfSprint, 0, null], // void(entity client, string s, ...)
  ["ex_finalefinished", pfFinalefinished, 0, null], // float()
  ["ex_CheckPlayerEXFlags", pfCheckPlayerEXFlags, 0, null], // float(entity playerEnt)
  ["ex_walkpathtogoal", pfWalkpathtogoal, 0, null], // float(float movedist, vector goal)
  ["ex_localsound", pfLocalsound, 0, null], // void(entity client, string sample)
  ["min", pfMin, 94, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["max", pfMax, 95, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["bound", pfBound, 96, "DP_QC_MINMAXBOUND"], // float(float minimum, float val, float maximum)
  ["pow", pfPow, 97, "DP_QC_SINCOSSQRTPOW"], // float(float value, float exp)
  ["checkextension", pfCheckextension, 99, null], // float(string extname)
  ["tracebox", pfTracebox, 90, null], // void(vector v1, vector mins, vector maxs, vector v2, float nomonsters, entity ignore)
  ["findfloat", pfFindfloat, 98, null], // entity(entity start, .float fld, float match)
  ["copyentity", pfCopyentity, 400, null], // entity(entity from, optional entity to)
  ["setattachment", pfSetattachment, 443, null], // void(entity ent, entity tagent, string tagname)
  ["findchain", pfFindchain, 402, null], // entity(.string fld, string match, optional .entity chain)
  ["findchainfloat", pfFindchainfloat, 403, null], // entity(.float fld, float match, optional .entity chain)
  ["findflags", pfFindflags, 449, null], // entity(entity start, .float fld, float match)
  ["hash_createtab", sb.pfHashCreatetab, 287, null], // float(float size, optional float defaulttype)
  ["hash_destroytab", sb.pfHashDestroytab, 288, null], // void(float table)
  ["hash_add", sb.pfHashAdd, 289, null], // void(float table, string name, __variant value, optional float typeandflags)
  ["hash_get", sb.pfHashGet, 290, null], // __variant(float table, string name, ...)
  ["hash_delete", sb.pfHashDelete, 291, null], // __variant(float table, string name)
  ["hash_getkey", sb.pfHashGetkey, 292, null], // string(float table, float index)
  ["hash_getcb", sb.pfHashGetcb, 293, null], // void(float table, void(string key, __variant value) callback, optional string name)
  ["buf_create", sb.pfBufCreate, 460, null], // float()
  ["buf_del", sb.pfBufDel, 461, null], // void(float buf)
  ["buf_getsize", sb.pfBufGetsize, 462, null], // float(float buf)
  ["buf_copy", sb.pfBufCopy, 463, null], // void(float from, float to)
  ["buf_sort", sb.pfBufSort, 464, null], // void(float buf, float prefixlen, float backwards)
  ["buf_implode", sb.pfBufImplode, 465, null], // string(float buf, string glue)
  ["bufstr_get", sb.pfBufstrGet, 466, null], // string(float buf, float index)
  ["bufstr_set", sb.pfBufstrSet, 467, null], // void(float buf, float index, string s)
  ["bufstr_add", sb.pfBufstrAdd, 468, null], // float(float buf, string s, float order)
  ["bufstr_free", sb.pfBufstrFree, 469, null], // void(float buf, float index)
  ["buf_cvarlist", sb.pfBufCvarlist, 517, null], // void(float buf, string pattern, string antipattern)
  ["bufstr_find", sb.pfBufstrFind, 537, null], // float(float buf, string match, float rule, float start, float step)
  ["registercvar", pfSvRegistercvar, 93, null], // float(string name, string value)
  ["instr", pc.pfInstr, 206, null], // string(string s, string sub, ...)
  ["bitshift", pc.pfBitshift, 218, null], // float(float n, float count)
  ["strcmp", pfStrncmp, 228, null], // float(string s1, string s2, ...)
  ["calltimeofday", pc.pfCalltimeofday, 231, null], // void()
  ["rotatevectorsbyangle", pc.pfRotatevectorsbyangle, 235, null], // void(vector angles)
  ["rotatevectorsbyvectors", pc.pfRotatevectorsbyvectors, 236, null], // void(vector fwd, vector right, vector up)
  ["argescape", pc.pfArgescape, 295, null], // string(string s)
  ["crc16", pc.pfCrc16, 494, null], // float(float caseinsensitive, string s, ...)
  ["uri_escape", pc.pfUriEscape, 510, null], // string(string s)
  ["uri_unescape", pc.pfUriUnescape, 511, null], // string(string s)
  ["argv_start_index", pc.pfArgvStartIndex, 515, null], // float(float n)
  ["argv_end_index", pc.pfArgvEndIndex, 516, null], // float(float n)
  ["cvar_description", pc.pfCvarDescription, 518, null], // string(string cvarname)
  ["gettime", pfGettime, 519, null], // float(optional float timetype)
  ["log", pc.pfLogarithm, 532, null], // float(float v, optional float base)
  ["callfunction", pc.pfCallfunction, 605, null], // void(..., string fname)
  ["isfunction", pc.pfIsfunction, 607, null], // float(string s)
  ["digest_hex", pc.pfDigestHex, 639, null], // string(string digest, string data, ...)
  ["builtin_find", pfBuiltinFind, 100, null], // float(string name)
  ["search_begin", pfSearchBegin, 444, null], // float(string pattern, float flags, float quiet, ...)
  ["search_end", pfSearchEnd, 445, null], // void(float handle)
  ["search_getsize", pfSearchGetsize, 446, null], // float(float handle)
  ["search_getfilename", pfSearchGetfilename, 447, null], // string(float handle, float num)
  ["whichpack", pfWhichpack, 503, null], // string(string filename, float makereferenced)
  ["buf_loadfile", pfBufLoadfile, 535, null], // float(string filename, float buf)
  ["buf_writefile", pfBufWritefile, 536, null], // float(float fhandle, float buf, ...)
  ["fcopy", pfFcopy, 650, null], // float(string from, string to)
  ["frename", pfFrename, 651, null], // float(string from, string to)
  ["fremove", pfFremove, 652, null], // float(string name)
  ["fexists", pfFexists, 653, null], // float(string name)
  ["rmtree", pfRmtree, 654, null], // float(string path)
  ["getmodelindex", pfGetmodelindex, 200, null], // float(string name, optional float queryonly)
  ["checkpvs", pfCheckpvs, 240, null], // float(vector viewpos, entity viewee)
  ["te_lightningblood", te.pfTeLightningblood, 219, null],
  ["te_bloodqw", te.pfTeBloodqw, 239, null],
  ["te_blood", te.pfTeBlood, 405, null],
  ["te_bloodshower", te.pfTeBloodshower, 406, null],
  ["te_explosionrgb", te.pfTeExplosionrgb, 407, null],
  ["te_particlecube", te.pfTeParticlecube, 408, null],
  ["te_spark", te.pfTeSpark, 411, null],
  ["te_gunshotquad", te.pfTeGunshot, 412, null],
  ["te_spikequad", te.pfTeSpike, 413, null],
  ["te_superspikequad", te.pfTeSuperspike, 414, null],
  ["te_explosionquad", te.pfTeExplosion, 415, null],
  ["te_smallflash", te.pfTeSmallflash, 416, null],
  ["te_customflash", te.pfTeCustomflash, 417, null],
  ["te_gunshot", te.pfTeGunshot, 418, null],
  ["te_spike", te.pfTeSpike, 419, null],
  ["te_superspike", te.pfTeSuperspike, 420, null],
  ["te_explosion", te.pfTeExplosion, 421, null],
  ["te_tarexplosion", te.pfTeTarexplosion, 422, null],
  ["te_wizspike", te.pfTeWizspike, 423, null],
  ["te_knightspike", te.pfTeKnightspike, 424, null],
  ["te_lavasplash", te.pfTeLavasplash, 425, null],
  ["te_teleport", te.pfTeTeleport, 426, null],
  ["te_explosion2", te.pfTeExplosion2, 427, null],
  ["te_lightning1", te.pfTeLightning1, 428, null],
  ["te_lightning2", te.pfTeLightning2, 429, null],
  ["te_lightning3", te.pfTeLightning3, 430, null],
  ["te_beam", te.pfTeBeam, 431, null],
  ["te_plasmaburn", te.pfTeTarexplosion, 433, null],
  ["isbackbuffered", pfIsbackbuffered, 234, null], // float(entity player)
  ["findchainflags", pfFindchainflags, 450, null], // entity(.float fld, float match, optional .entity chain)
  ["fopen", pfFopen, 110, "FRIK_FILE"], // float(string filename, float mode)
  ["fclose", pfFclose, 111, "FRIK_FILE"], // void(float fhandle)
  ["fgets", pfFgets, 112, "FRIK_FILE"], // string(float fhandle)
  ["fputs", pfFputs, 113, "FRIK_FILE"], // void(float fhandle, string s, ...)
  ["strlen", pfStrlen, 114, "FRIK_FILE"], // float(string s)
  ["strcat", pfStrcat, 115, "FRIK_FILE"], // string(string s1, ...)
  ["substring", pfSubstring, 116, "FRIK_FILE"], // string(string s, float start, float length)
  ["stov", pfStov, 117, "FRIK_FILE"], // vector(string s)
  ["strzone", pfStrzone, 118, "FRIK_FILE"], // string(string s, ...)
  ["strunzone", pfStrunzone, 119, "FRIK_FILE"], // void(string s)
  ["str2chr", pfStr2chr, 222, "FTE_STRINGS"], // float(string str, float index)
  ["chr2str", pfChr2str, 223, "FTE_STRINGS"], // string(float chr, ...)
  ["strconv", pfStrconv, 224, "FTE_STRINGS"], // string(float ccase, float redalpha, float redchars, string str, ...)
  ["clientstat", pfClientstat, 232, null], // void(float num, float type, .__variant fld)
  ["globalstat", pfGlobalstat, 233, null], // void(float num, float type, string name)
  ["multicast", pfMulticast, 82, null], // void(vector where, float to)
  ["mod", pfMod, 245, null], // float(float a, float n)
  ["ftoi", pfFtoi, 0, null], // int(float)
  ["itof", pfItof, 0, null], // float(int)
  ["checkcommand", pfCheckcommand, 294, "FTE_QC_CHECKCOMMAND"], // float(string name)
  ["iscachedpic", pfFixme, 316, null],
  ["precache_pic", pfFixme, 317, null],
  ["drawgetimagesize", pfFixme, 318, null],
  ["drawcharacter", pfFixme, 320, null],
  ["drawrawstring", pfFixme, 321, null],
  ["drawpic", pfFixme, 322, null],
  ["drawfill", pfFixme, 323, null],
  ["drawsetcliparea", pfFixme, 324, null],
  ["drawresetcliparea", pfFixme, 325, null],
  ["drawstring", pfFixme, 326, null],
  ["stringwidth", pfFixme, 327, null],
  ["drawsubpic", pfFixme, 328, null],
  ["getstati", pfFixme, 330, null],
  ["getstatf", pfFixme, 331, null],
  ["getstats", pfFixme, 332, null],
  ["runstandardplayerphysics", pfRunstandardplayerphysics, 347, null], // void(entity e)
  ["getplayerkeyvalue", pfFixme, 348, null],
  ["getplayerkeyfloat", pfFixme, 0, null],
  ["registercommand", pfFixme, 352, null],
  ["vectorvectors", pfVectorvectors, 432, "DP_QC_VECTORVECTORS"], // void(vector dir)
  ["setcolors", pfSetcolors, 401, null], // void(entity e, float colors)
  ["getsurfacenumpoints", pfGetsurfacenumpoints, 434, null], // float(entity e, float s)
  ["getsurfacepoint", pfGetsurfacepoint, 435, null], // vector(entity e, float s, float n)
  ["getsurfacenormal", pfGetsurfacenormal, 436, null], // vector(entity e, float s)
  ["getsurfacetexture", pfGetsurfacetexture, 437, null], // string(entity e, float s)
  ["getsurfacenearpoint", pfGetsurfacenearpoint, 438, null], // float(entity e, vector p)
  ["getsurfaceclippedpoint", pfGetsurfaceclippedpoint, 439, null], // vector(entity e, float s, vector p)
  ["clientcommand", pfClientcommand, 440, "KRIMZON_SV_PARSECLIENTCOMMAND"], // void(entity e, string s)
  ["tokenize", pfTokenize, 441, "KRIMZON_SV_PARSECLIENTCOMMAND"], // float(string s)
  ["argv", pfArgV, 442, "KRIMZON_SV_PARSECLIENTCOMMAND"], // string(float n)
  ["argc", pfArgC, 0, null], // float()
  ["asin", pfAsin, 471, "DP_QC_ASINACOSATANATAN2TAN"], // float(float s)
  ["acos", pfAcos, 472, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c)
  ["atan", pfAtan, 473, "DP_QC_ASINACOSATANATAN2TAN"], // float(float t)
  ["atan2", pfAtan2, 474, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c, float s)
  ["tan", pfTan, 475, "DP_QC_ASINACOSATANATAN2TAN"], // float(float a)
  ["te_particlerain", pfTeParticlerain, 409, null], // void(vector min, vector max, vector vel, float count, float color)
  ["te_particlesnow", pfTeParticlesnow, 410, null], // void(vector min, vector max, vector vel, float count, float color)
  ["particleeffectnum", pfParticleeffectnum, 335, null], // float(string effectname)
  ["trailparticles", pfTrailparticles, 336, null], // void(float effectnum, entity ent, vector start, vector end)
  ["pointparticles", pfPointparticles, 337, null], // void(float effectnum, vector origin, optional vector dir, optional float count)
  ["tokenize_console", pfTokenizeConsole, 514, "DP_QC_TOKENIZE_CONSOLE"], // float(string str)
  ["sprintf", pfSprintf, 627, "DP_QC_SPRINTF"], // string(string fmt, ...)
  // Quakespasm-Spiked, numberless: last, so the slots above keep Ironwail's
  ["infokeyf", pfInfokeyf, 0, null], // float(entity e, string key)
  // Quakespasm-Spiked's string, cvar and maths extensions (its numbers);
  // crossproduct is numberless, so it stays after infokeyf
  ["tracetoss", pfTracetoss, 64, null], // void(entity ent, entity ignore)
  ["randomvec", pfRandomvec, 91, null], // vector()
  ["anglemod", pfAnglemod, 102, null], // float(float value)
  ["strstrofs", pfStrstrofs, 221, "FTE_STRINGS"], // float(string s, string sub, ...)
  ["strpad", pfStrpad, 225, "FTE_STRINGS"], // string(float pad, string s, ...)
  ["infoadd", pfInfoadd, 226, "FTE_STRINGS"], // string(string old, string key, string value, ...)
  ["infoget", pfInfoget, 227, "FTE_STRINGS"], // string(string info, string key)
  ["strncmp", pfStrncmp, 228, "FTE_STRINGS"], // float(string s1, string s2, ...)
  ["strcasecmp", pfStrncasecmp, 229, "FTE_STRINGS"], // float(string s1, string s2)
  ["strncasecmp", pfStrncasecmp, 230, "FTE_STRINGS"], // float(string s1, string s2, float len, ...)
  ["stoi", pfStoi, 259, null], // int(string s)
  ["itos", pfItos, 260, null], // string(int i)
  ["stoh", pfStoh, 261, null], // int(string s)
  ["htos", pfHtos, 262, null], // string(int i)
  ["print", pfPrint, 339, null], // void(string s, ...)
  ["cvar_string", pfCvarString, 448, null], // string(string cvarname)
  ["strlennocol", pfStrlennocol, 476, null], // float(string s)
  ["strdecolorize", pfStrdecolorize, 477, null], // string(string s)
  ["strftime", pfStrftime, 478, "DP_QC_STRFTIME"], // string(float uselocaltime, string format, ...)
  ["tokenizebyseparator", pfTokenizebyseparator, 479, null], // float(string s, string sep, ...)
  ["strtolower", pfStrtolower, 480, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["strtoupper", pfStrtoupper, 481, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["cvar_defstring", pfCvarDefstring, 482, null], // string(string cvarname)
  ["strreplace", pfStrreplace, 484, null], // string(string search, string replace, string s)
  ["strireplace", pfStrireplace, 485, null], // string(string search, string replace, string s)
  ["cvar_type", pfCvarType, 495, null], // float(string cvarname)
  ["crossproduct", pfCrossproduct, 0, null], // vector(vector v1, vector v2)
  ["fork", pfFork, 210, null], // float(optional float sleeptime)
  ["abort", pfAbort, 211, null], // void(optional __variant ret)
  ["sleep", pfSleep, 212, null], // void(float sleeptime)
  ["memalloc", pfMemalloc, 384, null], // __variant*(int size)
  ["memfree", pfMemfree, 385, null], // void(__variant *ptr)
  ["memcpy", pfMemcpy, 386, null], // void(__variant *dst, __variant *src, int size)
  ["memfill8", pfMemfill8, 387, null], // void(__variant *dst, int val, int size)
  ["memgetval", pfMemgetval, 388, null], // __variant(__variant *dst, float ofs)
  ["memsetval", pfMemsetval, 389, null], // void(__variant *dst, float ofs, __variant val)
  ["memptradd", pfMemptradd, 390, null], // __variant*(__variant *base, int ofs)
  // FTEQW's JSON builtins, numberless
  ["json_parse", pj.pfJsonParse, 0, null],
  ["json_free", pj.pfJsonFree, 0, null],
  ["json_get_value_type", pj.pfJsonGetValueType, 0, null],
  ["json_get_integer", pj.pfJsonGetInteger, 0, null],
  ["json_get_float", pj.pfJsonGetFloat, 0, null],
  ["json_get_string", pj.pfJsonGetString, 0, null],
  ["json_get_name", pj.pfJsonGetName, 0, null],
  ["json_get_length", pj.pfJsonGetLength, 0, null],
  ["json_get_child_at_index", pj.pfJsonGetChildAtIndex, 0, null],
  ["json_find_object_child", pj.pfJsonFindObjectChild, 0, null],
  // more numberless ones
  ["gettimef", pfGettime, 0, null],
  ["logarithm", pc.pfLogarithm, 0, null],
  ["strtrim", pc.pfStrtrim, 0, null],
  ["checkbuiltin", pc.pfCheckbuiltin, 0, null],
  ["ftou", pc.pfFtou, 0, null],
  ["utof", pc.pfUtof, 0, null],
  ["tokenize_menuqc", pfTokenize, 0, null],
  // files and searches, numberless
  ["fseek", pfFseek, 0, null],
  ["fseek64", pfFseek64, 0, null],
  ["fsize", pfFsize, 0, null],
  ["fsize64", pfFsize64, 0, null],
  ["fread", pfFread, 0, null],
  ["fwrite", pfFwrite, 0, null],
  ["search_packfile_begin", pfSearchBegin, 0, null],
  ["search_getfilesize", pfSearchGetfilesize, 0, null],
  ["search_getfilemtime", pfSearchGetfilemtime, 0, null],
  ["search_getpackagename", pfSearchGetpackagename, 0, null],
  ["search_fopen", pfSearchFopen, 0, null],
  ["stopsound", pfStopsound, 0, null], // void(entity e, float channel)
  ["te_muzzleflash", te.pfTeMuzzleflash, 0, null],
  // entity*(vector org, float rad, __out int foundcount, int sort)
  ["findradius_list", pfFindradiusList, 0, null],
];

/**
 * registercvar #93: the server's program is from the player's own files, and
 * may keep a setting where a player is at this machine (single player, or a
 * host); a dedicated room has no settings of a player's, so it makes the cvar
 * for the run only.
 */
function pfSvRegistercvar(): void {
  pfRegistercvarSaving(localClientPort.localClient().present);
}

/**
 * float(string name) builtin_find = #100: the number the builtin of that name
 * has, or 0
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_builtinsupported
 */
function pfBuiltinFind(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    prBuiltinNumbers.get(prGlobalString(OFS_PARM0)) ?? 0,
  );
}

/**
 * float(optional float timetype) gettime = #519: 0 the time at the frame's
 * start, 1 the time now, 5 the level's time. Other types are 0's.
 * Deviation: type 5. Quakespasm-Spiked and a dedicated FTEQW have no time for
 * it and give 0's.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gettimef
 */
function pfGettime(): void {
  const type = qcvm.prArgc > 0 ? Math.trunc(prGlobalFloat(OFS_PARM0)) : 0;
  prSetGlobalFloat(
    OFS_RETURN,
    type === 1 ?
      sysFloatTime() :
      type === 5 ?
      svServer().time :
      hostTiming.realtime,
  );
}

// Ironwail's MAX_BUILTINS. Every slot is filled (PF_Fixme where nothing is
// ported), so an unported extension number is "unimplemented builtin" when
// called, not "Bad builtin call number" when reached.

// name -> builtin number, for every builtin (id's and the extensions)
const prBuiltinNumbers = new Map<string, number>();

const prBuiltinTable = (function () {
  const table = new Array(MAX_BUILTINS).fill(pfFixme);
  for (let i = 0; i < prBuiltin.length; i++) {
    table[i] = prBuiltin[i];
    if (prBuiltinNames[i]) {
      prBuiltinNumbers.set(prBuiltinNames[i]!, i); // checked above
    }
  }

  // as Ironwail, numberless builtins count down from MAX_BUILTINS - 2
  let next = MAX_BUILTINS - 2;
  for (const [name, func, number] of prExtbuiltins) {
    const n = number !== 0 ? number : next--;
    table[n] = func;
    prBuiltinNumbers.set(name, n);
  }

  // Deliberate deviation from Ironwail: the re-release progs declare
  // "finaleFinished = #0:ex_finaleFinished" (capital F), but Ironwail
  // registers "ex_finalefinished", and the name match is case-sensitive.
  // Unbound, the "= #0" function returns 0 anyway; bind the progs' name
  // to the same slot so it reaches pfFinalefinished. Not a table row, so
  // the numberless slots above keep Ironwail's numbers.
  prBuiltinNumbers.set(
    "ex_finaleFinished",
    prBuiltinNumbers.get("ex_finalefinished")!, // a prExtbuiltins row
  );

  return table;
})();

/**
 * Called by prLoadProgs once the server's progs is parsed. Mirrors the second
 * half of Ironwail's PR_InitBuiltins: a function declared "= #0" (no
 * statements, parms or locals) is bound by name to the builtin with that name.
 * Also resets the clientstat registrations, which are the server's, not the
 * VM's: what the VM's builtins keep goes when prLoadProgs clears the VM.
 */
export function prInitProgsBuiltins(): void {
  for (let i = 0; i < qcvm.prFunctions.length; i++) {
    const func = qcvm.prFunctions[i];
    if (
      func.firstStatement !== 0 || func.parmStart !== 0 || func.locals !== 0
    ) {
      continue;
    }

    const number = prBuiltinNumbers.get(prGetString(func.sName));
    if (number !== undefined) {
      func.firstStatement = -number;
    }
  }

  svCustomstats.length = 0;
}

/**
 * Registers the builtin function table. Called during prInit.
 * @see Ironwail Quake/pr_edict.c PR_InitBuiltins
 */
export function prInitBuiltins(): void {
  qcvm.prBuiltins = prBuiltinTable;
  qcvm.prNumbuiltins = MAX_BUILTINS;
}
