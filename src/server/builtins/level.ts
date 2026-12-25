// Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_cmds.c; FTEQW engine/server/pr_cmds.c; QuakeSpasm Quake/pr_cmds.c
// Level builtins: lightstyle, static entities (and the spawn fallback), spawn parameters, changelevel and the finale.

import { EntityState } from "../../sim/entity_types.ts";
import { SV_DELTA_MAX_BYTES, svWriteDeltaFromNull } from "../entity_delta.ts";
import {
  svc_icaro_static,
  svc_lightstyle,
} from "../../net/protocol/protocol_defs.ts";
import {
  ENTALPHA_ZERO,
  MAX_SV_LIGHTSTYLES,
  SOLID_BSP,
} from "../../sim/limits.ts";
import {
  type Edict,
  prEdictToProg,
  prGlobalEdict,
  prNumForEdict,
} from "../../vm/edict_mem.ts";
import { prGetString, prGlobalString } from "../../vm/progs_strings.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../../vm/progs.ts";
import { MOVETYPE_PUSH, ss_active } from "../../sim/edict_constants.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../vm/opcodes.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { edFindFieldOffset, edFree } from "../../vm/edict.ts";
import { modForName } from "../../sim/model/load.ts";
import { mod_brush } from "../../sim/model/types.ts";
import {
  msgWriteByte,
  msgWriteChar,
  msgWriteString,
} from "../../net/msg_write.ts";
import { prParmKey } from "../../vm/progdefs.ts";
import { prRunError } from "../../vm/exec.ts";
import { svEmitEffect } from "./particles.ts";
import { svEntColormod, svEntScale, svWireEffects } from "../entity_send.ts";
import { svModelIndex } from "../precache.ts";
import { svReserveSignonSpace } from "../signon_buffer.ts";
import { svs, svServer } from "../state.ts";
import { sysRandom } from "../../platform/sys.ts";
import { pfPrecacheModel, pfSetmodel } from "./entity.ts";
import { pfSignon } from "./write.ts";

/**
 * void(float style, string value) lightstyle
 * @see WinQuake/pr_cmds.c PF_lightstyle
 */
export function pfLightstyle(): void {
  const style = prGlobalFloat(OFS_PARM0) | 0;
  const val = prGlobalString(OFS_PARM1);

  // Deliberate deviation from id: bounds check the style, which id used
  // unchecked to index sv.lightstyles. Quakespasm-Spiked and FTEQW take
  // more than id's 64; Icaro takes every style svc_lightstyle's byte names.
  if (style < 0 || style >= MAX_SV_LIGHTSTYLES) {
    conDPrintf("PF_lightstyle: invalid style " + style + "\n");
    return;
  }

  // change the string in sv
  if (svServer().lightstyles) {
    svServer().lightstyles[style] = val;
  }

  // send message to all clients on this server
  if (svServer().state !== ss_active) {
    return;
  }

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client) continue;
    if (client.active || client.spawned) {
      msgWriteChar(client.message, svc_lightstyle);
      msgWriteChar(client.message, style);
      msgWriteString(client.message, val);
    }
  }
}

// makestatic's entity as the wire takes it (svc_icaro_static)
const _static = new EntityState();

/** @see WinQuake/pr_cmds.c PF_makestatic */
export function pfMakestatic(): void {
  const ent = prGlobalEdict(OFS_PARM0);

  //johnfitz -- don't send invisible static entities
  if (ent.alpha === ENTALPHA_ZERO) {
    edFree(ent);
    return;
  }
  //johnfitz

  // svc_icaro_static: what the client draws, as a delta from nothing
  const state = _static;
  state.modelindex = ent.v.modelindex | 0;
  state.frame = ent.v.frame | 0;
  state.colormap = ent.v.colormap | 0;
  state.skin = ent.v.skin | 0;
  for (let i = 0; i < 3; i++) {
    state.origin[i] = ent.v.origin[i];
    state.angles[i] = ent.v.angles[i];
  }
  // Quakespasm-Spiked's PF_sv_makestatic keeps the entity's state, effects
  // included (EF_FULLBRIGHT, EF_ADDITIVE ...), so a static glows or adds as
  // a moving entity does
  state.effects = svWireEffects(ent.v.effects);
  state.alpha = ent.alpha; //johnfitz -- alpha
  state.scale = svEntScale(ent);
  state.colormod = svEntColormod(ent);
  state.emitEffect = svEmitEffect(ent);
  svReserveSignonSpace(1 + SV_DELTA_MAX_BYTES);

  const signon = pfSignon();
  msgWriteByte(signon, svc_icaro_static);
  svWriteDeltaFromNull(state, signon);

  // throw the entity away now
  edFree(ent);
}

/**
 * What an entity the progs has no spawn function for becomes: misc_model and
 * func_detail_illusionary a static entity, and the other ericw-tools detail
 * classes, left in a map compiled without them, a solid brush model. False if
 * the classname is none of these; otherwise the entity is spawned or freed.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PR_spawnfunc_misc_model
 * @see FTEQW engine/server/pr_cmds.c PR_FallbackSpawn_Misc_Model,
 *   PR_FallbackSpawn_Func_Detail
 */
export function pfSpawnFallback(ent: Edict, classname: string): boolean {
  const isStatic = classname === "misc_model" ||
    classname === "func_detail_illusionary";
  if (
    !isStatic && classname !== "func_detail" &&
    classname !== "func_detail_wall" && classname !== "func_detail_fence" &&
    classname !== "func_group"
  ) {
    return false;
  }

  const mdl = edFindFieldOffset("mdl");
  if (ent.v.model === 0 && mdl >= 0) {
    ent.v.model = ent._fieldAccessor.getInt32(mdl);
  }

  // Deviations: QSS and FTE give an entity with no model "*null", and a
  // missing model costs them a warning. Here such an entity is freed, as is
  // one naming a format the model loader can't read (a map's .md3). An .iqm
  // is kept: the loader reads it.
  const name = prGetString(ent.v.model);
  const mod = /^\*|\.(mdl|iqm|spr|bsp)$/i.test(name) ?
    modForName(name, false) :
    null;
  if (mod === null || (!isStatic && mod.type !== mod_brush)) {
    if (name !== "") conPrintf("%s: can't use model %s\n", classname, name);
    edFree(ent);
    return true;
  }

  if (isStatic && ent.v.angles[1] < 0) {
    ent.v.angles[1] = sysRandom() * 360; // as Arcane Dimensions
  }

  prSetGlobalInt(OFS_PARM0, ent.v.model);
  pfPrecacheModel();

  if (isStatic) {
    ent.v.modelindex = svModelIndex(name);
    prSetGlobalInt(OFS_PARM0, prEdictToProg(ent));
    pfMakestatic();
  } else {
    ent.v.solid = SOLID_BSP;
    ent.v.movetype = MOVETYPE_PUSH;
    prSetGlobalInt(OFS_PARM0, prEdictToProg(ent));
    prSetGlobalInt(OFS_PARM1, ent.v.model);
    pfSetmodel();
  }
  return true;
}

/** @see WinQuake/pr_cmds.c PF_setspawnparms */
export function pfSetspawnparms(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  const i = prNumForEdict(ent);
  if (i < 1 || i > svs.maxclients) {
    prRunError("Entity is not a client");
  }

  // copy spawn parms out of the Client
  const client = svs.clients[i - 1];
  for (let j = 0; j < 16; j++) { // NUM_SPAWN_PARMS = 16
    prGlobalStruct()[prParmKey(j)] = client.spawnParms[j];
  }
}

/** @see WinQuake/pr_cmds.c PF_changelevel */
export function pfChangelevel(): void {
  // make sure we don't issue two changelevels
  if (svs.changelevelIssued) {
    return;
  }
  svs.changelevelIssued = true;

  let s = prGlobalString(OFS_PARM0);
  // Deviation: a server with a map list plays the next one, whatever map
  // QuakeC asks for when a match ends (with samelevel, the same one again)
  if (svs.mapRotation.length > 0) {
    svs.mapRotationIndex = (svs.mapRotationIndex + 1) % svs.mapRotation.length;
    s = svs.mapRotation[svs.mapRotationIndex];
  }
  cbufAddText("changelevel " + s + "\n");
}

// EXTENSION BUILT-INS
//
// Not in id's Quake. Ported from Ironwail's pr_cmds.c, with its builtin
// numbers but for #79 and #80 (Quakespasm-Spiked's; pr_extbuiltins), so that mods written for QuakeSpasm-family engines (Arcane
// Dimensions and others) load. Before these, any call past #78 ended the map
// with "Bad builtin call number".

// 2021 re-release: float() ex_finaleFinished. The KEX progs bind it by name
// (Ironwail numbers it #79, Quakespasm-Spiked doesn't; pr_extbuiltins).
// QuakeSpasm and Ironwail return 0, so an ending that asks stays on its text;
// as FTEQW, it is over once any player holds attack.
/** @see FTEQW engine/server/pr_cmds.c PF_finaleFinished_qex */
export function pfFinalefinished(): void {
  let finished = 0;
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    // Not in FTEQW: a player who has left keeps the last move they sent
    if (client.active === true && (client.move.last.buttons & 1) !== 0) {
      finished = 1;
      break;
    }
  }
  prSetGlobalFloat(OFS_RETURN, finished);
}

// 2021 re-release update 3: float( entity playerEnt ) ex_CheckPlayerEXFlags.
// The KEX engine returns the player's PEF_CHANGEONLYNEW / PEF_CHANGENEVER
// weapon-switch preferences; Ironwail (pr_cmds.c PF_CheckPlayerEXFlags) has
// no such settings and returns 0, so pickups switch weapons as in id's QC.
/** @see QuakeSpasm Quake/pr_cmds.c PF_CheckPlayerEXFlags */
export function pfCheckPlayerEXFlags(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
}
