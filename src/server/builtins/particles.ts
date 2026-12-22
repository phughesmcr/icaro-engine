// Origin: Quakespasm-Spiked Quake/pr_ext.c; WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/common.c; Quakespasm-Spiked Quake/sv_main.c; Quakespasm-Spiked Quake/host_cmd.c
// The server's side of scripted particle effects: the effect names it has
// numbered (sv.particlePrecache), the builtins that send an effect by number,
// and the names' way to late joiners and savegames.

import { conWarning } from "../../console/print.ts";
import {
  msgWriteByte,
  msgWriteCoord,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { svStartParticle } from "../messages.ts";
import { comLoadFileAsString } from "../../fs/game_files.ts";
import { qAtoi, scanComToken } from "../../util/tokenize.ts";
import { cvarVariableString } from "../../console/cvar.ts";
import { vec3Origin } from "../../sim/mathlib.ts";
import {
  MAX_EDICTS,
  MAX_PARTICLETYPES,
  MAX_SV_LIGHTSTYLES,
} from "../../sim/limits.ts";
import {
  svc_temp_entity,
  svcdp_pointparticles,
  svcdp_pointparticles1,
  svcdp_precache,
  svcdp_trailparticles,
  TEDP_PARTICLERAIN,
  TEDP_PARTICLESNOW,
} from "../../net/protocol/protocol_defs.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { type Edict, prGlobalEdictNum } from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { prRunError } from "../../vm/exec.ts";
import { pr_checkextension } from "../../vm/progs_init.ts";
import { prExtfields } from "../../vm/edict.ts";
import { type Client, svs, svServer } from "../state.ts";
import { ss_loading } from "../../sim/edict_constants.ts";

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
    conWarning(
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
  const sv = svServer();
  const names = sv.particlePrecache;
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
export function svParseEffectKey(
  ent: Edict,
  key: string,
  value: string,
): boolean {
  const trail = key === "traileffect" || key === "traileffectnum";
  if (!trail && key !== "emiteffect" && key !== "emiteffectnum") return false;
  let num: number;
  if (key.endsWith("num")) {
    num = qAtoi(value);
  } else {
    // only a map's names; a client's own edicts number nothing
    if (svServer().state !== ss_loading) return false;
    num = precache(value);
  }
  const ofs = trail ? prExtfields.traileffectnum : prExtfields.emiteffectnum;
  if (ofs >= 0) ent._fieldAccessor.setFloat(ofs, num);
  else if (trail) ent.traileffectnum = num;
  else ent.emiteffectnum = num;
  return true;
}

/** An entity's particle effect number, from its field if the progs has one */
function effectNum(ent: Edict, ofs: number, own: number): number {
  const num = ofs < 0 ? own : ent._fieldAccessor.getFloat(ofs) | 0;
  return num > 0 && num < MAX_PARTICLETYPES ? num : 0;
}

/** @see Quakespasm-Spiked Quake/sv_main.c SVFTE_BuildSnapshotForClient */
export function svTrailEffect(ent: Edict): number {
  return effectNum(ent, prExtfields.traileffectnum, ent.traileffectnum);
}

/** @see Quakespasm-Spiked Quake/sv_main.c SVFTE_BuildSnapshotForClient */
export function svEmitEffect(ent: Edict): number {
  return effectNum(ent, prExtfields.emiteffectnum, ent.emiteffectnum);
}

/**
 * Numbers effectinfo.txt's effects, after the names of the engine events.
 * @see Quakespasm-Spiked Quake/common.c COM_Effectinfo_Enumerate
 */
function precacheEffectInfo(): void {
  const text = comLoadFileAsString("effectinfo.txt");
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
export function pfParticleeffectnum(): void {
  const s = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, 0);
  if (!s) return;
  const sv = svServer();
  if (
    sv.particlePrecache[1] === null &&
    (s.startsWith("effectinfo.") ||
      cvarVariableString("r_particledesc").includes("effectinfo"))
  ) {
    precacheEffectInfo();
  }
  const known = sv.particlePrecache.includes(s);
  const index = precache(s);
  if (index === 0) prRunError("PF_particleeffectnum: overflow");
  if (
    sv.state !== ss_loading && (!known || pr_checkextension.value === 0)
  ) {
    warnLate(s);
  }
  prSetGlobalFloat(OFS_RETURN, index);
}

/**
 * trailparticles = #336:
 * void(float effectnum, entity ent, vector start, vector end), or DarkPlaces'
 * order with the entity first. A float's bits are no entity number, which
 * tells them apart.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_trailparticles
 */
export function pfTrailparticles(): void {
  const entityFirst = prGlobalInt(OFS_PARM1) >>> 0 >= MAX_EDICTS;
  const entity = prGlobalEdictNum(entityFirst ? OFS_PARM0 : OFS_PARM1);
  const effect = prGlobalFloat(entityFirst ? OFS_PARM1 : OFS_PARM0) | 0;
  const start = prGlobalVector(OFS_PARM2);
  const end = prGlobalVector(OFS_PARM3);
  const { datagram } = svServer();
  if (effect <= 0 || datagram.cursize > datagram.maxsize - 32) return;
  msgWriteByte(datagram, svcdp_trailparticles);
  msgWriteShort(datagram, entity);
  msgWriteShort(datagram, effect);
  for (let i = 0; i < 3; i++) msgWriteCoord(datagram, start[i]);
  for (let i = 0; i < 3; i++) msgWriteCoord(datagram, end[i]);
}

/**
 * pointparticles = #337:
 * void(float effectnum, vector origin, optional vector dir, optional float count)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_pointparticles
 */
export function pfPointparticles(): void {
  const effect = prGlobalFloat(OFS_PARM0) | 0;
  const org = prGlobalVector(OFS_PARM1);
  const vel = qcvm.prArgc < 3 ? vec3Origin : prGlobalVector(OFS_PARM2);
  const count = Math.min(
    qcvm.prArgc < 4 ? 1 : prGlobalFloat(OFS_PARM3) | 0,
    65535,
  );
  const { datagram } = svServer();
  // 32: more than the message takes
  if (effect <= 0 || count < 1 || datagram.cursize > datagram.maxsize - 32) {
    return;
  }
  const one = count === 1 && vel[0] === 0 && vel[1] === 0 && vel[2] === 0;
  msgWriteByte(datagram, one ? svcdp_pointparticles1 : svcdp_pointparticles);
  msgWriteShort(datagram, effect);
  for (let i = 0; i < 3; i++) msgWriteCoord(datagram, org[i]);
  if (one) return;
  for (let i = 0; i < 3; i++) msgWriteCoord(datagram, vel[i]);
  msgWriteShort(datagram, count);
}

/**
 * Writes the client the numbered names that fit its message, from
 * `client.particleidx` on: all of them at signon, later the new ones. True
 * once all are written.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SendPrespawnParticlePrecaches
 */
export function svSendParticlePrecaches(client: Client): boolean {
  const { particlePrecache } = svServer();
  const msg = client.message;
  for (; client.particleidx < MAX_PARTICLETYPES; client.particleidx++) {
    const name = particlePrecache[client.particleidx];
    if (name === null) continue;
    if (msg.cursize + name.length + 4 > msg.maxsize) return false;
    msgWriteByte(msg, svcdp_precache);
    msgWriteShort(msg, client.particleidx | 0x4000);
    msgWriteString(msg, name);
  }
  return true;
}

/** Opens QSS's extended savegame, a comment to engines that don't read it */
const SAVE_BLOCK = "// QuakeSpasm extended savegame";

/**
 * The savegame lines that keep the light styles past 63 and the names' numbers, which entity fields and
 * QC globals hold; none when nothing is numbered.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Savegame_f sv.particle_precache
 */
export function svSaveParticlePrecaches(
  lines: string[],
  extra: readonly string[] = [],
): void {
  const names = svServer().particlePrecache;
  const block: string[] = [...extra];
  for (let i = 1; i < MAX_PARTICLETYPES; i++) {
    const name = names[i];
    // a name that would end the string or the comment is not stored
    if (name === null || /["\n]|\*\//.test(name)) continue;
    block.push(`sv.particle_precache ${i} "${name}"`);
  }
  if (block.length > 0) lines.push("/*", SAVE_BLOCK, ...block, "*/");
}

/** @see Quakespasm-Spiked Quake/host_cmd.c Host_Loadgame_f sv.particle_precache */
export function svLoadParticlePrecaches(lines: readonly string[]): void {
  const names = svServer().particlePrecache;
  const start = lines.lastIndexOf(SAVE_BLOCK);
  if (start < 0) return;
  for (const line of lines.slice(start + 1)) {
    const ls = /^sv\.lightstyles (\d+) "([^"]*)"/.exec(line);
    if (ls !== null) {
      const style = Number(ls[1]);
      if (style < MAX_SV_LIGHTSTYLES) svServer().lightstyles[style] = ls[2];
      continue;
    }
    const m = /^sv\.particle_precache (\d+) "([^"]*)"/.exec(line);
    if (m === null) break;
    const index = Number(m[1]);
    if (index >= 1 && index < MAX_PARTICLETYPES) names[index] = m[2];
  }
}

/**
 * DarkPlaces' rain and snow: (vector min, vector max, vector velocity,
 * float count, float colour), unreliably to every client. Quakespasm-Spiked
 * leaves out the clients without FTE's protocol extensions; all of Icaro's
 * speak PROTOCOL_ICARO.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlerain
 */
function sendWeather(type: number): void {
  const count = Math.min(prGlobalFloat(OFS_PARM3), 65535);
  // 43: more than the message takes
  const { datagram } = svServer();
  if (count < 1 || datagram.cursize > datagram.maxsize - 43) return;
  msgWriteByte(datagram, svc_temp_entity);
  msgWriteByte(datagram, type);
  for (let parm = OFS_PARM0; parm <= OFS_PARM2; parm += 3) {
    const v = prGlobalVector(parm);
    for (let i = 0; i < 3; i++) msgWriteCoord(datagram, v[i]);
  }
  msgWriteShort(datagram, count | 0);
  msgWriteByte(datagram, prGlobalFloat(OFS_PARM4) | 0);
}

/**
 * te_particlerain = #409
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlerain
 */
export function pfTeParticlerain(): void {
  sendWeather(TEDP_PARTICLERAIN);
}

/**
 * te_particlesnow = #410
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlesnow
 */
export function pfTeParticlesnow(): void {
  sendWeather(TEDP_PARTICLESNOW);
}

/**
 * particle(origin, color, count)
 * @see WinQuake/pr_cmds.c PF_particle
 */
export function pfParticle(): void {
  const org = prGlobalVector(OFS_PARM0);
  const dir = prGlobalVector(OFS_PARM1);
  const color = prGlobalFloat(OFS_PARM2);
  const count = prGlobalFloat(OFS_PARM3);
  svStartParticle(org, dir, color, count);
}
