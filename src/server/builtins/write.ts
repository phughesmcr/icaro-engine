// Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// The builtins that write to a client's or the server's message streams: print messages, the write* family and multicast.

import { OFS_PARM0, OFS_PARM1 } from "../../vm/opcodes.ts";
import { type SizeBuf, szWrite } from "../../net/sizebuf.ts";
import { conPrintf } from "../../console/print.ts";
import { locGetString } from "../../console/loc.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { pfVarString } from "../../vm/builtins/core.ts";
import {
  prBuiltinEdict,
  prGlobalEdict,
  prGlobalEdictNum,
  prNumForEdict,
} from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prGlobalVector,
} from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { prRunError } from "../../vm/exec.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";
import { ss_loading } from "../../sim/edict_constants.ts";
import { svBroadcastPrintf } from "../messages.ts";
import {
  svCsqcEntityBuffer,
  svMulticastBuffer,
  svs,
  svServer,
} from "../state.ts";
import {
  svc_centerprint,
  svc_print,
} from "../../net/protocol/protocol_defs.ts";

/**
 * broadcast print to everyone on server
 *
 * bprint(value)
 * @see WinQuake/pr_cmds.c PF_bprint
 */
export function pfBprint(): void {
  const s = pfVarString(0);
  svBroadcastPrintf("%s", s);
}

/**
 * single print to a specific client
 *
 * sprint(clientent, value)
 * @see WinQuake/pr_cmds.c PF_sprint
 */
export function pfSprint(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const s = pfVarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    conPrintf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_print);
    msgWriteString(client.message, s);
  }
}

/**
 * single print to a specific client
 *
 * centerprint(clientent, value)
 * @see WinQuake/pr_cmds.c PF_centerprint
 */
export function pfCenterprint(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const s = pfVarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    conPrintf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_centerprint);
    msgWriteString(client.message, s);
  }
}

/** sv.signon, the buffer being filled; svSpawnServer makes the first one */
export function pfSignon(): SizeBuf {
  const signon = svServer().signon;
  if (signon === null) throw new Error("PF_Signon: no map loaded");
  return signon;
}

const MSG_BROADCAST = 0; // unreliable to all

const MSG_ONE = 1; // reliable to one (msg_entity)

const MSG_ALL = 2; // reliable to all

const MSG_INIT = 3; // write to the init string

/** What `multicast` sends (server/state.ts svMulticastBuffer) */
const MSG_MULTICAST = 4;

/** What SendEntity writes: the bytes of one CSQC entity update (csqc.ts) */
const MSG_ENTITY = 5;

/** @see WinQuake/pr_cmds.c WriteDest */
function writeDest(): SizeBuf | null {
  const dest = prGlobalFloat(OFS_PARM0) | 0;

  switch (dest) {
    case MSG_BROADCAST:
      return svServer().datagram;
    case MSG_ONE: {
      const ent = prBuiltinEdict(prGlobalStruct().msg_entity);
      const entnum = prNumForEdict(ent);
      if (entnum < 1 || entnum > (svs.maxclients || 1)) {
        prRunError("WriteDest: not a client");
        return null;
      }

      const client = svs.clients[entnum - 1];
      return client.message;
    }

    case MSG_ALL:
      return svServer().reliableDatagram;
    case MSG_INIT:
      return pfSignon();
    case MSG_MULTICAST:
      return svMulticastBuffer();
    case MSG_ENTITY: // Quakespasm-Spiked reuses its multicast buffer
      return svCsqcEntityBuffer();
    default:
      prRunError("WriteDest: bad destination");
      return null;
  }
}

// the targets of multicast, as Quakespasm-Spiked's multicast_t
const MULTICAST_ALL_U = 0;

export const MULTICAST_PHS_U = 1;

export const MULTICAST_PVS_U = 2;

const MULTICAST_ALL_R = 3;

const MULTICAST_PHS_R = 4;

const MULTICAST_PVS_R = 5;

const MULTICAST_ONE_U = 6;

const MULTICAST_ONE_R = 7;

const MULTICAST_INIT = 8;

/**
 * void(vector where, float to) multicast = #82 (EXT_CSQC): sends what
 * WriteByte and the rest wrote to MSG_MULTICAST to the clients `to` names,
 * and empties it.
 *
 * As Quakespasm-Spiked's `SV_Multicast`: the `_U` PVS form goes to the
 * private datagram of each client whose leaf the PVS of `where` sees, and the
 * `_R` one to its reliable message. `ALL` goes to `sv.datagram` and
 * `sv.reliableDatagram`, and so does PHS, which Quakespasm-Spiked does not
 * implement (a PHS message reaches every client, which costs bandwidth but
 * drops nothing a client could hear). `ONE_U` and `ONE_R` go to the client
 * `msg_entity` names.
 * @see Quakespasm-Spiked Quake/pr_ext.c SV_Multicast
 */
export function pfMulticast(): void {
  svMulticast(
    prGlobalVector(OFS_PARM0),
    qFloatToInt(prGlobalFloat(OFS_PARM1)),
  );
}

/** pfMulticast's sending, for the builtins that write a message of their own */
export function svMulticast(org: Float32Array, to: number): void {
  const sv = svServer();
  const buf = svMulticastBuffer();
  const msg = buf.data;
  const len = buf.cursize;
  const clients = svs.clients;
  const n = svs.maxclients;

  if (to === MULTICAST_INIT && sv.state !== ss_loading) {
    // a message for the signon, and for the players already on
    szWrite(pfSignon(), msg, len);
    to = MULTICAST_ALL_R;
  }

  switch (to) {
    case MULTICAST_INIT:
      szWrite(pfSignon(), msg, len);
      break;
    case MULTICAST_ALL_U:
    case MULTICAST_PHS_U:
      szWrite(sv.datagram, msg, len);
      break;
    case MULTICAST_ALL_R:
    case MULTICAST_PHS_R:
      szWrite(sv.reliableDatagram, msg, len);
      break;
    case MULTICAST_PVS_R:
    case MULTICAST_PVS_U: {
      const pvs = sv.worldmodel === null ?
        null :
        modLeafPVS(modPointInLeaf(org, sv.worldmodel), sv.worldmodel);
      for (let i = 0; i < n; i++) {
        const client = clients[i];
        if (client.active === false || client.edict === null) continue;
        if (pvs !== null) {
          const cluster =
            modPointInLeaf(client.edict.v.origin, sv.worldmodel!) -
            1;
          // the world's own leaf is 0, which sees everything
          if (
            cluster >= 0 && (pvs[cluster >> 3] & (1 << (cluster & 7))) === 0
          ) {
            continue;
          }
        }
        szWrite(
          to === MULTICAST_PVS_R ? client.message : client.datagram,
          msg,
          len,
        );
      }
      break;
    }
    case MULTICAST_ONE_U:
    case MULTICAST_ONE_R: {
      const ent = prBuiltinEdict(prGlobalStruct().msg_entity);
      const i = prNumForEdict(ent) - 1;
      if (i >= 0 && i < n && clients[i].active) {
        szWrite(
          to === MULTICAST_ONE_R ? clients[i].message : clients[i].datagram,
          msg,
          len,
        );
      }
      break;
    }
  }
  buf.cursize = 0;
  buf.overflowed = false;
}

/** @see WinQuake/pr_cmds.c PF_WriteByte */
export function pfWriteByte(): void {
  const dest = writeDest();
  if (dest) msgWriteByte(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteChar */
export function pfWriteChar(): void {
  const dest = writeDest();
  if (dest) msgWriteChar(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteShort */
export function pfWriteShort(): void {
  const dest = writeDest();
  if (dest) msgWriteShort(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteLong */
export function pfWriteLong(): void {
  const dest = writeDest();
  if (dest) msgWriteLong(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteCoord */
export function pfWriteCoord(): void {
  const dest = writeDest();
  if (dest) msgWriteCoord(dest, prGlobalFloat(OFS_PARM1));
}

/** @see WinQuake/pr_cmds.c PF_WriteAngle */
export function pfWriteAngle(): void {
  const dest = writeDest();
  if (dest) msgWriteAngle(dest, prGlobalFloat(OFS_PARM1));
}

/** @see WinQuake/pr_cmds.c PF_WriteString */
export function pfWriteString(): void {
  const dest = writeDest();
  // Ironwail localizes this too: svc_finale "$qc_finale_end"
  if (dest) msgWriteString(dest, locGetString(prGlobalString(OFS_PARM1)));
}

/** @see WinQuake/pr_cmds.c PF_WriteEntity */
export function pfWriteEntity(): void {
  const dest = writeDest();
  if (dest) msgWriteShort(dest, prNumForEdict(prGlobalEdict(OFS_PARM1)));
}
