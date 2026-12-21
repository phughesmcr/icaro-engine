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
import { ENTALPHA_DEFAULT, entAlphaEncode } from "../sim/limits.ts";
import {
  DEFAULT_VIEWHEIGHT,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
  SU_NAILS2,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_ROCKETS2,
  SU_SHELLS2,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPONALPHA,
  SU_WEAPONFRAME,
  SU_WEAPONFRAME2,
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

// An ammo or armour count as the wire holds it: the low byte, and the high
// byte under an SU_*2 bit. Not in C, whose byte wraps (300 shells show as 44);
// a count past what two bytes hold stops there.
function statWire(v: number): number {
  v = v | 0;
  return v < 0 ? 0 : v > 0xFFFF ? 0xFFFF : v;
}

/**
 * setIdealPitch is false where an earlier datagram of the same send has run
 * svSetIdealPitch and no QuakeC has since, so its answer still holds.
 * @see WinQuake/sv_main.c SV_WriteClientdataToMessage
 */
export function svWriteClientdataToMessage(
  ent: Edict,
  msg: SizeBufLike,
  setIdealPitch = true,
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
  if (game === null) svWriteQuakeClientdata(ent, msg);
  else game.writeClientdata(ent, msg);
}

/**
 * The "quake" profile's svc_clientdata: FitzQuake's layout with Icaro's wide
 * fields (GameModule.writeClientdata).
 * @see WinQuake/sv_main.c SV_WriteClientdataToMessage
 */
export function svWriteQuakeClientdata(ent: Edict, msg: SizeBufLike): void {
  let bits = 0;

  if (ent.v.view_ofs[2] !== DEFAULT_VIEWHEIGHT) {
    bits |= SU_VIEWHEIGHT;
  }

  if (ent.v.idealpitch !== 0) {
    bits |= SU_IDEALPITCH;
  }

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

  bits |= SU_ITEMS;

  if ((ent.v.flags | 0) & FL_ONGROUND) {
    bits |= SU_ONGROUND;
  }

  if (ent.v.waterlevel >= 2) {
    bits |= SU_INWATER;
  }

  for (let i = 0; i < 3; i++) {
    if (ent.v.punchangle[i]) {
      bits |= SU_PUNCH1 << i;
    }
    if (ent.v.velocity[i]) {
      bits |= SU_VELOCITY1 << i;
    }
  }

  if (ent.v.weaponframe) {
    bits |= SU_WEAPONFRAME;
  }

  if (ent.v.armorvalue) {
    bits |= SU_ARMOR;
  }

  // always send weapon
  bits |= SU_WEAPON;

  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail; Icaro sends only these, see
  // SU_EXTEND1 in protocol.ts)
  svUpdateEntAlpha(ent);
  if ((bits & SU_WEAPONFRAME) && ((ent.v.weaponframe | 0) & 0xFF00)) {
    bits |= SU_WEAPONFRAME2;
  }
  if ((bits & SU_WEAPON) && ent.alpha !== ENTALPHA_DEFAULT) {
    bits |= SU_WEAPONALPHA; //for now, weaponalpha = client entity alpha
  }
  // QuakeSpasm's SU_*2 bits, which Icaro sends for its other stats too
  if (statWire(ent.v.armorvalue) > 0xFF) bits |= SU_ARMOR2;
  if (statWire(ent.v.currentammo) > 0xFF) bits |= SU_AMMO2;
  if (statWire(ent.v.ammo_shells) > 0xFF) bits |= SU_SHELLS2;
  if (statWire(ent.v.ammo_nails) > 0xFF) bits |= SU_NAILS2;
  if (statWire(ent.v.ammo_rockets) > 0xFF) bits |= SU_ROCKETS2;
  if (statWire(ent.v.ammo_cells) > 0xFF) bits |= SU_CELLS2;
  if (bits >= 65536) {
    bits |= SU_EXTEND1;
  }
  if (bits >= 16777216) {
    bits |= SU_EXTEND2;
  }
  //johnfitz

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

  if (bits & SU_VIEWHEIGHT) {
    msgWriteChar(msg, ent.v.view_ofs[2]);
  }

  if (bits & SU_IDEALPITCH) {
    msgWriteChar(msg, ent.v.idealpitch);
  }

  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) {
      msgWriteChar(msg, ent.v.punchangle[i]);
    }
    if (bits & (SU_VELOCITY1 << i)) {
      msgWriteChar(msg, ent.v.velocity[i] / 16);
    }
  }

  // [always sent] if (bits & SU_ITEMS)
  msgWriteLong(msg, items);

  if (bits & SU_WEAPONFRAME) {
    msgWriteByte(msg, ent.v.weaponframe);
  }
  if (bits & SU_ARMOR) {
    msgWriteByte(msg, statWire(ent.v.armorvalue));
  }
  // C writes a byte; PROTOCOL_ICARO a short (MAX_MODELS 4096). Ironwail
  // sends the high byte with SU_WEAPON2 instead.
  if (bits & SU_WEAPON) {
    msgWriteShort(msg, svModelIndex(prGetString(ent.v.weaponmodel)));
  }

  msgWriteShort(msg, ent.v.health);
  msgWriteByte(msg, statWire(ent.v.currentammo));
  msgWriteByte(msg, statWire(ent.v.ammo_shells));
  msgWriteByte(msg, statWire(ent.v.ammo_nails));
  msgWriteByte(msg, statWire(ent.v.ammo_rockets));
  msgWriteByte(msg, statWire(ent.v.ammo_cells));

  if (comArgsState.missionPack === false) {
    msgWriteByte(msg, ent.v.weapon);
  } else {
    // Mission pack: send weapon as bit index. Not in C, whose loop writes
    // nothing for no weapon and leaves the message a byte short: 255 here,
    // which no bit has (the client shows no weapon).
    const weapon = ent.v.weapon | 0;
    msgWriteByte(msg, weapon === 0 ? 255 : 31 - Math.clz32(weapon & -weapon));
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & SU_ARMOR2) msgWriteByte(msg, statWire(ent.v.armorvalue) >> 8);
  if (bits & SU_AMMO2) msgWriteByte(msg, statWire(ent.v.currentammo) >> 8);
  if (bits & SU_SHELLS2) msgWriteByte(msg, statWire(ent.v.ammo_shells) >> 8);
  if (bits & SU_NAILS2) msgWriteByte(msg, statWire(ent.v.ammo_nails) >> 8);
  if (bits & SU_ROCKETS2) msgWriteByte(msg, statWire(ent.v.ammo_rockets) >> 8);
  if (bits & SU_CELLS2) msgWriteByte(msg, statWire(ent.v.ammo_cells) >> 8);
  if (bits & SU_WEAPONFRAME2) {
    msgWriteByte(msg, (ent.v.weaponframe | 0) >> 8);
  }
  if (bits & SU_WEAPONALPHA) {
    msgWriteByte(msg, ent.alpha); //for now, weaponalpha = client entity alpha
  }
  //johnfitz
}
