// Origin: WinQuake/sv_main.c; Ironwail Quake/sv_main.c
// A client's own state (svc_clientdata).

import { svTeleportNote, svTeleportWrite } from "./teleport.ts";
import type { SizeBufLike } from "../net/framing.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteLong,
  msgWriteShort,
} from "../net/msg_write.ts";
import { entAlphaEncode } from "../sim/limits.ts";
import {
  CD_ACTIVEWEAPON,
  CD_AMMO,
  CD_ARMOR,
  CD_HEALTH,
  CD_IDEALPITCH,
  CD_ITEMS,
  CD_PUNCH,
  CD_SHELLS,
  CD_VELOCITY,
  CD_VIEWHEIGHT,
  CD_WEAPON,
  CD_WEAPONALPHA,
  CD_WEAPONFRAME,
  cdSetDefault,
  QUAKE_CLIENTDATA_FIELDS,
  wireChar,
  wireShort,
} from "../net/protocol/snapshot_state.ts";
import {
  SU_ACTIVEWEAPON,
  SU_AMMO,
  SU_ARMOR,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_HEALTH,
  SU_ICARO_WEAPONALPHA,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_SHELLS,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPONFRAME,
  svc_clientdata,
  svc_damage,
  svc_setangle,
} from "../net/protocol/protocol_defs.ts";
import { svs, svUser } from "./state.ts";
import { svGame } from "./server_init.ts";
import { FL_ONGROUND } from "../sim/edict_constants.ts";
import { prExtfields } from "../vm/edict.ts";
import { type Edict, prProgToEdict } from "../vm/edict_mem.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prHostError, qcvm } from "../vm/progs.ts";
import { svSetIdealPitch } from "./client_think.ts";
import { comArgsState } from "../console/args_state.ts";
import { svModelIndex } from "./precache.ts";

/**
 * Ironwail sv_main.c SV_WriteEntitiesToClient, which refreshes ent->alpha
 * from the progs field while it builds the entity list. Players are sent
 * with svc_playerinfo here, not in that list, so svWritePlayersToClient
 * and SV_WriteClientdataToMessage call this too. Ironwail's clientdata reads
 * the alpha from the previous frame's svWriteEntitiesToClient.
 */
export function svUpdateEntAlpha(ent: Edict): void {
  if (prExtfields.alpha >= 0) {
    ent.alpha = entAlphaEncode(
      ent._fieldAccessor.getFloat(prExtfields.alpha),
    );
  }
}

// An ammo or armour count as the wire holds it, a short. Not in C, whose byte
// wraps (300 shells show as 44); a count past what two bytes hold stops there.
function statWire(v: number): number {
  v = v | 0;
  return v < 0 ? 0 : v > 0xFFFF ? 0xFFFF : v;
}

// What a message with no base writes its client data into: never a base
let _cdScratch = new Int32Array(0);

/** A scratch array of the game profile's client data size */
export function svClientdataScratch(): Int32Array {
  const n = svClientdataFields();
  if (_cdScratch.length !== n) _cdScratch = new Int32Array(n);
  return _cdScratch;
}

/** The game profile's client data size (GameModule.clientdataFields) */
export function svClientdataFields(): number {
  const game = svGame.module;
  return game === null ? QUAKE_CLIENTDATA_FIELDS : game.clientdataFields;
}

/**
 * Revision 21: `from` is the client data of the snapshot this datagram is a
 * delta from (null for none: the reliable signon's, or a full snapshot), and
 * `to` gets this message's, the frame's record (the scratch where it is never
 * a base).
 * setIdealPitch is false where an earlier datagram of the same send has run
 * svSetIdealPitch and no QuakeC has since, so its answer still holds.
 * @see WinQuake/sv_main.c SV_WriteClientdataToMessage
 */
export function svWriteClientdataToMessage(
  ent: Edict,
  msg: SizeBufLike,
  setIdealPitch = true,
  from: Int32Array | null = null,
  to: Int32Array = svClientdataScratch(),
): void {
  // send a damage message
  if (ent.v.dmg_take || ent.v.dmg_save) {
    const other = prProgToEdict(ent.v.dmg_inflictor);
    // Not in C, which reads stray memory: a Host_Error, not a TypeError
    if (other === undefined) {
      prHostError("bad dmg_inflictor edict number " + ent.v.dmg_inflictor);
    }
    msgWriteByte(msg, svc_damage);
    msgWriteByte(msg, ent.v.dmg_save);
    msgWriteByte(msg, ent.v.dmg_take);
    for (let i = 0; i < 3; i++) {
      msgWriteCoord(
        msg,
        other.v.origin[i] + 0.5 * (other.v.mins[i] + other.v.maxs[i]),
      );
    }

    ent.v.dmg_take = 0;
    ent.v.dmg_save = 0;
  }

  // send the current viewpos offset from the view entity
  // C: sv_player, the last client SV_RunClients ran, not ent
  if (setIdealPitch) svSetIdealPitch(svUser.svPlayer!);

  // a fixangle might get lost in a dropped packet. Oh well.
  // Not in C: revision 9 numbers the turn and repeats it in svc_icaro_teleport
  // until the client's moves have seen it (teleport.ts)
  const client = ent.index >= 1 && ent.index <= svs.maxclients ?
    svs.clients[ent.index - 1] :
    undefined;
  if (ent.v.fixangle !== 0) {
    msgWriteByte(msg, svc_setangle);
    for (let i = 0; i < 3; i++) {
      msgWriteAngle(msg, ent.v.angles[i]);
    }
    ent.v.fixangle = 0;
    if (client !== undefined) svTeleportNote(client, ent);
  }
  if (client !== undefined) svTeleportWrite(client, msg);

  // the game's own layout; with no module (unit tests) Quake's
  const game = svGame.module;
  if (game === null) svWriteQuakeClientdata(ent, msg, from, to);
  else game.writeClientdata(ent, msg, from, to);
}

// The base of a message that has none: the defaults
const _cdDefault = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
cdSetDefault(_cdDefault);

/**
 * The "quake" profile's svc_clientdata (GameModule.writeClientdata):
 * FitzQuake's bits as a delta from `from`, the base's client data (null:
 * from the defaults), with Icaro's wide fields; `to` gets this message's.
 * @see WinQuake/sv_main.c SV_WriteClientdataToMessage
 */
export function svWriteQuakeClientdata(
  ent: Edict,
  msg: SizeBufLike,
  from: Int32Array | null,
  to: Int32Array,
): void {
  const base = from !== null ? from : _cdDefault;

  // stuff the sigil bits into the high bits of items for sbar, or else
  // mix in the optional mission-pack items2 field
  let items;
  if (prExtfields.items2 >= 0) {
    const value = ent._fieldAccessor.getFloat(prExtfields.items2) | 0;
    items = (ent.v.items | 0) | (value << 23);
  } else {
    const serverflags =
      (qcvm.prGlobalStruct !== null ? qcvm.prGlobalStruct.serverflags : 0) |
      0;
    items = (ent.v.items | 0) | (serverflags << 28);
  }

  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail)
  svUpdateEntAlpha(ent);

  // the wire's values: a char wraps as C's does (velocity past 2047)
  to[CD_VIEWHEIGHT] = wireChar(ent.v.view_ofs[2] | 0);
  to[CD_IDEALPITCH] = wireChar(ent.v.idealpitch | 0);
  for (let i = 0; i < 3; i++) {
    to[CD_PUNCH + i] = wireChar(ent.v.punchangle[i] | 0);
    to[CD_VELOCITY + i] = wireChar((ent.v.velocity[i] / 16) | 0);
  }
  to[CD_HEALTH] = wireShort(ent.v.health | 0);
  to[CD_ITEMS] = items | 0;
  to[CD_WEAPONFRAME] = (ent.v.weaponframe | 0) & 0xFFFF;
  to[CD_ARMOR] = statWire(ent.v.armorvalue);
  // C writes a byte; PROTOCOL_ICARO a short (MAX_MODELS 4096). Ironwail
  // sends the high byte with SU_WEAPON2 instead.
  to[CD_WEAPON] = svModelIndex(prGetString(ent.v.weaponmodel)) & 0xFFFF;
  to[CD_AMMO] = statWire(ent.v.currentammo);
  to[CD_SHELLS] = statWire(ent.v.ammo_shells);
  to[CD_SHELLS + 1] = statWire(ent.v.ammo_nails);
  to[CD_SHELLS + 2] = statWire(ent.v.ammo_rockets);
  to[CD_SHELLS + 3] = statWire(ent.v.ammo_cells);
  if (comArgsState.missionPack === false) {
    to[CD_ACTIVEWEAPON] = (ent.v.weapon | 0) & 0xFF;
  } else {
    // Mission pack: send weapon as bit index. Not in C, whose loop writes
    // nothing for no weapon and leaves the message a byte short: 255 here,
    // which no bit has (the client shows no weapon).
    const weapon = ent.v.weapon | 0;
    to[CD_ACTIVEWEAPON] = weapon === 0 ?
      255 :
      31 - Math.clz32(weapon & -weapon);
  }
  //for now, weaponalpha = client entity alpha
  to[CD_WEAPONALPHA] = ent.alpha & 0xFF;

  // the delta bits, and the two that are the state
  let bits = 0;
  if (to[CD_VIEWHEIGHT] !== base[CD_VIEWHEIGHT]) bits |= SU_VIEWHEIGHT;
  if (to[CD_IDEALPITCH] !== base[CD_IDEALPITCH]) bits |= SU_IDEALPITCH;
  for (let i = 0; i < 3; i++) {
    if (to[CD_PUNCH + i] !== base[CD_PUNCH + i]) bits |= SU_PUNCH1 << i;
    if (to[CD_VELOCITY + i] !== base[CD_VELOCITY + i]) {
      bits |= SU_VELOCITY1 << i;
    }
  }
  if (to[CD_HEALTH] !== base[CD_HEALTH]) bits |= SU_HEALTH;
  if (to[CD_ITEMS] !== base[CD_ITEMS]) bits |= SU_ITEMS;
  if ((ent.v.flags | 0) & FL_ONGROUND) bits |= SU_ONGROUND;
  if (ent.v.waterlevel >= 2) bits |= SU_INWATER;
  if (to[CD_WEAPONFRAME] !== base[CD_WEAPONFRAME]) bits |= SU_WEAPONFRAME;
  if (to[CD_ARMOR] !== base[CD_ARMOR]) bits |= SU_ARMOR;
  if (to[CD_WEAPON] !== base[CD_WEAPON]) bits |= SU_WEAPON;
  if (to[CD_AMMO] !== base[CD_AMMO]) bits |= SU_AMMO;
  for (let i = 0; i < 4; i++) {
    if (to[CD_SHELLS + i] !== base[CD_SHELLS + i]) bits |= SU_SHELLS << i;
  }
  if (to[CD_ACTIVEWEAPON] !== base[CD_ACTIVEWEAPON]) bits |= SU_ACTIVEWEAPON;
  if (to[CD_WEAPONALPHA] !== base[CD_WEAPONALPHA]) {
    bits |= SU_ICARO_WEAPONALPHA;
  }
  if (bits >= 65536) {
    bits |= SU_EXTEND1;
  }
  if (bits >= 16777216) {
    bits |= SU_EXTEND2;
  }

  // send the data
  msgWriteByte(msg, svc_clientdata);
  msgWriteShort(msg, bits & 0xFFFF);
  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & SU_EXTEND1) {
    msgWriteByte(msg, (bits >> 16) & 0xFF);
  }
  if (bits & SU_EXTEND2) {
    msgWriteByte(msg, (bits >> 24) & 0xFF);
  }
  //johnfitz

  // the fields, in bit order
  if (bits & SU_VIEWHEIGHT) msgWriteChar(msg, to[CD_VIEWHEIGHT]);
  if (bits & SU_IDEALPITCH) msgWriteChar(msg, to[CD_IDEALPITCH]);
  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) msgWriteChar(msg, to[CD_PUNCH + i]);
  }
  for (let i = 0; i < 3; i++) {
    if (bits & (SU_VELOCITY1 << i)) msgWriteChar(msg, to[CD_VELOCITY + i]);
  }
  if (bits & SU_HEALTH) msgWriteShort(msg, to[CD_HEALTH]);
  if (bits & SU_ITEMS) msgWriteLong(msg, to[CD_ITEMS]);
  if (bits & SU_WEAPONFRAME) msgWriteShort(msg, to[CD_WEAPONFRAME]);
  if (bits & SU_ARMOR) msgWriteShort(msg, to[CD_ARMOR]);
  if (bits & SU_WEAPON) msgWriteShort(msg, to[CD_WEAPON]);
  if (bits & SU_AMMO) msgWriteShort(msg, to[CD_AMMO]);
  for (let i = 0; i < 4; i++) {
    if (bits & (SU_SHELLS << i)) msgWriteShort(msg, to[CD_SHELLS + i]);
  }
  if (bits & SU_ACTIVEWEAPON) msgWriteByte(msg, to[CD_ACTIVEWEAPON]);
  if (bits & SU_ICARO_WEAPONALPHA) msgWriteByte(msg, to[CD_WEAPONALPHA]);
}
