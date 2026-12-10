// Origin: Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/common.c; Quakespasm-Spiked Quake/sv_main.c; Quakespasm-Spiked Quake/host_cmd.c
// The server's side of scripted particle effects: the effect names it has
// numbered (sv.particle_precache), the builtins that send an effect by number,
// and the names' way to late joiners and savegames.

import {
  Con_Warning,
  MSG_WriteByte,
  MSG_WriteCoord,
  MSG_WriteShort,
  MSG_WriteString,
} from "../common/common.ts";
import { COM_LoadFileAsString } from "../pak/pak.ts";
import { Q_atoi, scanComToken } from "../common/parse.ts";
import { Cvar_VariableString } from "../console/cvar.ts";
import { vec3_origin } from "../common/mathlib.ts";
import { MAX_EDICTS, MAX_PARTICLETYPES } from "../common/engine_defs.ts";
import {
  PROTOCOL_ICARO,
  svcdp_pointparticles,
  svcdp_pointparticles1,
  svcdp_precache,
  svcdp_trailparticles,
} from "../common/protocol_defs.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import {
  G_EDICTNUM,
  G_FLOAT,
  G_FLOAT_SET,
  G_INT,
  G_STRING,
  G_VECTOR,
} from "../progs/progs.ts";
import { qcvm } from "../progs/progs_state.ts";
import { PR_RunError } from "../progs/pr_exec.ts";
import { pr_checkextension } from "../progs/pr_builtins.ts";
import { server_context, SV_Server } from "../host/server_context.ts";
import { pr_extfields } from "../progs/pr_edict.ts";
import type { edict_t } from "../progs/progs.ts";
import { type client_t, ss_loading, svs } from "./server.ts";

/** The names effectinfo gives engine events, precached ahead of the file's */
const EFFECTINFO_NAMES: readonly string[] = [
  "TE_GUNSHOT",
  "TE_GUNSHOTQUAD",
  "TE_SPIKE",
  "TE_SPIKEQUAD",
  "TE_SUPERSPIKE",
  "TE_SUPERSPIKEQUAD",
  "TE_WIZSPIKE",
  "TE_KNIGHTSPIKE",
  "TE_EXPLOSION",
  "TE_EXPLOSIONQUAD",
  "TE_TAREXPLOSION",
  "TE_TELEPORT",
  "TE_LAVASPLASH",
  "TE_SMALLFLASH",
  "TE_FLAMEJET",
  "EF_FLAME",
  "TE_BLOOD",
  "TE_SPARK",
  "TE_PLASMABURN",
  "TE_TEI_G3",
  "TE_TEI_SMOKE",
  "TE_TEI_BIGEXPLOSION",
  "TE_TEI_PLASMAHIT",
  "EF_STARDUST",
  "TR_ROCKET",
  "TR_GRENADE",
  "TR_BLOOD",
  "TR_WIZSPIKE",
  "TR_SLIGHTBLOOD",
  "TR_KNIGHTSPIKE",
  "TR_VORESPIKE",
  "TR_NEHAHRASMOKE",
  "TR_NEXUIZPLASMA",
  "TR_GLOWTRAIL",
  "SVC_PARTICLE",
];

let warnings = 0;

function warnLate(name: string): void {
  if (warnings++ < 3) {
    Con_Warning(
      `particleeffectnum(${name}): Precache should only be done in spawn functions\n`,
    );
  }
}

/**
 * The name's number, giving it the next free one if it has none, or 0 with
 * the table full. Each client is sent the table from a new number on, which
 * reaches those already playing (QSS multicasts the one name).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_SV_ForceParticlePrecache
 */
function precache(name: string): number {
  const sv = SV_Server();
  const names = sv.particle_precache;
  for (let i = 1; i < MAX_PARTICLETYPES; i++) {
    const have = names[i];
    if (have === name) return i;
    if (have !== null) continue;
    names[i] = name;
    for (const client of svs.clients) {
      client.particleidx = Math.min(client.particleidx, i);
    }
    return i;
  }
  return 0;
}

/**
 * A map's `traileffect` and `emiteffect` keys name particle effects, and a
 * savegame keeps their numbers, for progs without the fields. True if the key
 * was one of these.
 * @see Quakespasm-Spiked Quake/pr_edict.c ED_ParseEdict
 */
export function SV_ParseEffectKey(
  ent: edict_t,
  key: string,
  value: string,
): boolean {
  const trail = key === "traileffect" || key === "traileffectnum";
  if (!trail && key !== "emiteffect" && key !== "emiteffectnum") return false;
  let num: number;
  if (key.endsWith("num")) {
    num = Q_atoi(value);
  } else {
    // only a map's names; a client's own edicts number nothing
    if (SV_Server().state !== ss_loading) return false;
    num = precache(value);
  }
  const ofs = trail ? pr_extfields.traileffectnum : pr_extfields.emiteffectnum;
  if (ofs >= 0) ent._fieldAccessor.setFloat(ofs, num);
  else if (trail) ent.traileffectnum = num;
  else ent.emiteffectnum = num;
  return true;
}

server_context.SV_ParseEffectKey = SV_ParseEffectKey;

/** An entity's particle effect number, from its field if the progs has one */
function effectNum(ent: edict_t, ofs: number, own: number): number {
  // only PROTOCOL_ICARO carries them
  if (SV_Server().protocol !== PROTOCOL_ICARO) return 0;
  const num = ofs < 0 ? own : ent._fieldAccessor.getFloat(ofs) | 0;
  return num > 0 && num < MAX_PARTICLETYPES ? num : 0;
}

/** @see Quakespasm-Spiked Quake/sv_main.c SVFTE_BuildSnapshotForClient */
export function SV_TrailEffect(ent: edict_t): number {
  return effectNum(ent, pr_extfields.traileffectnum, ent.traileffectnum);
}

/** @see Quakespasm-Spiked Quake/sv_main.c SVFTE_BuildSnapshotForClient */
export function SV_EmitEffect(ent: edict_t): number {
  return effectNum(ent, pr_extfields.emiteffectnum, ent.emiteffectnum);
}

/**
 * Numbers effectinfo.txt's effects, after the names of the engine events.
 * @see Quakespasm-Spiked Quake/common.c COM_Effectinfo_Enumerate
 */
function precacheEffectInfo(): void {
  const text = COM_LoadFileAsString("effectinfo.txt");
  if (text === null) return;
  for (const name of EFFECTINFO_NAMES) precache(name);
  let pos = 0;
  while (true) {
    const word = scanComToken(text, pos);
    if (word.nextPos === -1) break;
    pos = word.nextPos;
    if (word.token === "effect") {
      const name = scanComToken(text, pos);
      if (name.nextPos === -1) break;
      pos = name.nextPos;
      precache(name.token);
    }
    pos = text.indexOf("\n", pos);
    if (pos === -1) break;
  }
}

/**
 * particleeffectnum = #335: float(string effectname)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_particleeffectnum
 */
export function PF_particleeffectnum(): void {
  const s = G_STRING(OFS_PARM0);
  G_FLOAT_SET(OFS_RETURN, 0);
  if (!s) return;
  const sv = SV_Server();
  if (
    sv.particle_precache[1] === null &&
    (s.startsWith("effectinfo.") ||
      Cvar_VariableString("r_particledesc").includes("effectinfo"))
  ) {
    precacheEffectInfo();
  }
  const known = sv.particle_precache.includes(s);
  const index = precache(s);
  if (index === 0) PR_RunError("PF_particleeffectnum: overflow");
  if (
    sv.state !== ss_loading && (!known || pr_checkextension.value === 0)
  ) {
    warnLate(s);
  }
  G_FLOAT_SET(OFS_RETURN, index);
}

/**
 * trailparticles = #336:
 * void(float effectnum, entity ent, vector start, vector end), or DarkPlaces'
 * order with the entity first. A float's bits are no entity number, which
 * tells them apart.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_trailparticles
 */
export function PF_trailparticles(): void {
  const entityFirst = G_INT(OFS_PARM1) >>> 0 >= MAX_EDICTS;
  const entity = G_EDICTNUM(entityFirst ? OFS_PARM0 : OFS_PARM1);
  const effect = G_FLOAT(entityFirst ? OFS_PARM1 : OFS_PARM0) | 0;
  const start = G_VECTOR(OFS_PARM2);
  const end = G_VECTOR(OFS_PARM3);
  const { datagram } = SV_Server();
  if (effect <= 0 || datagram.cursize > datagram.maxsize - 32) return;
  MSG_WriteByte(datagram, svcdp_trailparticles);
  MSG_WriteShort(datagram, entity);
  MSG_WriteShort(datagram, effect);
  for (let i = 0; i < 3; i++) MSG_WriteCoord(datagram, start[i]);
  for (let i = 0; i < 3; i++) MSG_WriteCoord(datagram, end[i]);
}

/**
 * pointparticles = #337:
 * void(float effectnum, vector origin, optional vector dir, optional float count)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_pointparticles
 */
export function PF_pointparticles(): void {
  const effect = G_FLOAT(OFS_PARM0) | 0;
  const org = G_VECTOR(OFS_PARM1);
  const vel = qcvm.pr_argc < 3 ? vec3_origin : G_VECTOR(OFS_PARM2);
  const count = Math.min(
    qcvm.pr_argc < 4 ? 1 : G_FLOAT(OFS_PARM3) | 0,
    65535,
  );
  const { datagram } = SV_Server();
  // 32: more than the message takes
  if (effect <= 0 || count < 1 || datagram.cursize > datagram.maxsize - 32) {
    return;
  }
  const one = count === 1 && vel[0] === 0 && vel[1] === 0 && vel[2] === 0;
  MSG_WriteByte(datagram, one ? svcdp_pointparticles1 : svcdp_pointparticles);
  MSG_WriteShort(datagram, effect);
  for (let i = 0; i < 3; i++) MSG_WriteCoord(datagram, org[i]);
  if (one) return;
  for (let i = 0; i < 3; i++) MSG_WriteCoord(datagram, vel[i]);
  MSG_WriteShort(datagram, count);
}

/**
 * Writes the client the numbered names that fit its message, from
 * `client.particleidx` on: all of them at signon, later the new ones. True
 * once all are written.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SendPrespawnParticlePrecaches
 */
export function SV_SendParticlePrecaches(client: client_t): boolean {
  const { particle_precache } = SV_Server();
  const msg = client.message;
  for (; client.particleidx < MAX_PARTICLETYPES; client.particleidx++) {
    const name = particle_precache[client.particleidx];
    if (name === null) continue;
    if (msg.cursize + name.length + 4 > msg.maxsize) return false;
    MSG_WriteByte(msg, svcdp_precache);
    MSG_WriteShort(msg, client.particleidx | 0x4000);
    MSG_WriteString(msg, name);
  }
  return true;
}

/** Opens QSS's extended savegame, a comment to engines that don't read it */
const SAVE_BLOCK = "// QuakeSpasm extended savegame";

/**
 * The savegame lines that keep the names' numbers, which entity fields and
 * QC globals hold; none when nothing is numbered.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Savegame_f sv.particle_precache
 */
export function SV_SaveParticlePrecaches(lines: string[]): void {
  const names = SV_Server().particle_precache;
  const block: string[] = [];
  for (let i = 1; i < MAX_PARTICLETYPES; i++) {
    const name = names[i];
    // a name that would end the string or the comment is not stored
    if (name === null || /["\n]|\*\//.test(name)) continue;
    block.push(`sv.particle_precache ${i} "${name}"`);
  }
  if (block.length > 0) lines.push("/*", SAVE_BLOCK, ...block, "*/");
}

/** @see Quakespasm-Spiked Quake/host_cmd.c Host_Loadgame_f sv.particle_precache */
export function SV_LoadParticlePrecaches(lines: readonly string[]): void {
  const names = SV_Server().particle_precache;
  const start = lines.lastIndexOf(SAVE_BLOCK);
  if (start < 0) return;
  for (const line of lines.slice(start + 1)) {
    const m = /^sv\.particle_precache (\d+) "([^"]*)"/.exec(line);
    if (m === null) break;
    const index = Number(m[1]);
    if (index >= 1 && index < MAX_PARTICLETYPES) names[index] = m[2];
  }
}
