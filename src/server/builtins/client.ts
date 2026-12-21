// Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/cl_main.c; QW/server/pr_cmds.c
// Builtins that reach one client: stuffcmd, clientcommand, setcolors and infokey.

import { NUM_PING_TIMES, svs, svServer } from "../state.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../vm/opcodes.ts";
import { DATAGRAM_MTU, VERSION } from "../../sim/limits.ts";
import { conPrintf } from "../../console/print.ts";
import { cvarFindVar } from "../../console/cvar.ts";
import { msgWriteByte, msgWriteString } from "../../net/msg_write.ts";
import {
  prGlobalEdict,
  prGlobalEdictNum,
  prNumForEdict,
} from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../../vm/progs.ts";
import { prGlobalString, prSetTempString } from "../../vm/progs_strings.ts";
import { prRunError } from "../../vm/exec.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";
import { svExecuteUserCommand } from "../client_messages.ts";
import {
  svc_stufftext,
  svc_updatecolors,
} from "../../net/protocol/protocol_defs.ts";

/**
 * Sends text over to the client's execution buffer
 *
 * stuffcmd (clientent, value)
 * @see WinQuake/pr_cmds.c PF_stuffcmd
 */
export function pfStuffcmd(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    prRunError("Parm 0 not a client");
  }

  const str = prGlobalString(OFS_PARM1);
  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_stufftext);
    msgWriteString(client.message, str);
  }
}

/**
 * void(entity e, string s) clientcommand = #440: runs s as if client e had
 * sent it.
 *
 * Ironwail's Cmd_ExecuteString runs only client commands for src_client.
 * Icaro's runs anything, and the server checks a client's commands against
 * id's list first (svClientCommandAllowed), so svExecuteUserCommand checks
 * the same list here, and sets hostClient to the client and back.
 * @see Ironwail Quake/pr_cmds.c PF_clientcommand
 */
export function pfClientcommand(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  const str = prGlobalString(OFS_PARM1);
  const i = prNumForEdict(ed) - 1;
  if (i >= 0 && i < svs.maxclients && svs.clients[i].active) {
    svExecuteUserCommand(svs.clients[i], str, true);
  } else {
    conPrintf("PF_clientcommand: not a client\n");
  }
}

/**
 * void(entity e, float colors) setcolors = #401 (DP_SV_SETCOLOR): a player's
 * shirt (bits 4-7) and trouser (bits 0-3) colours, and with a change, its team
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_setcolors
 * @see Quakespasm-Spiked Quake/cl_main.c SV_UpdateInfo
 */
export function pfSetcolors(): void {
  const i = prGlobalEdictNum(OFS_PARM0) - 1;
  const colors = qFloatToInt(prGlobalFloat(OFS_PARM1)) & 255;
  if (i < 0 || i >= svs.maxclients) {
    conPrintf("tried to setcolor a non-client\n");
    return;
  }

  const client = svs.clients[i];
  if (client.colors === colors) return;
  client.colors = colors;
  prGlobalEdict(OFS_PARM0).v.team = (colors & 15) + 1;

  const datagram = svServer().reliableDatagram;
  msgWriteByte(datagram, svc_updatecolors);
  msgWriteByte(datagram, i);
  msgWriteByte(datagram, colors);
}

/**
 * float(entity player) isbackbuffered = #234: 1 when the player's reliable
 * message is too full to add more to this frame, or there is no such player.
 * Deviation: Quakespasm-Spiked lets the number one past maxclients through.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_isbackbuffered
 */
export function pfIsbackbuffered(): void {
  const i = prGlobalEdictNum(OFS_PARM0) - 1;
  const client = i >= 0 && i < svs.maxclients ? svs.clients[i] : null;
  const clogged = client === null || client.active === false ||
    client.message.cursize > DATAGRAM_MTU;
  prSetGlobalFloat(OFS_RETURN, clogged ? 1 : 0);
}

/**
 * The cvars Quakespasm-Spiked flags CVAR_SERVERINFO that Icaro has; their
 * values are its serverinfo (Cvar_SetQuick copies each change in, and an
 * empty value removes the key). Its pm_* movement cvars aren't ported.
 */
const SERVERINFO_CVARS: ReadonlySet<string> = new Set([
  "hostname",
  "fraglimit",
  "timelimit",
  "teamplay",
  "samelevel",
  "noexit",
  "skill",
  "deathmatch",
  "coop",
  "sv_maxspeed",
  "sv_friction",
  "sv_gravity",
]);

/**
 * infokey's lookup: a key of the serverinfo for `world`, or of a client's
 * userinfo for a player, or null where there is none. NetQuake has no
 * userinfo strings: a client has only the keys Quakespasm-Spiked answers
 * itself (ip, ping, protocol, name, topcolor, bottomcolor, team, *VIP,
 * *spectator, csqcactive), and the serverinfo only its cvars and *version.
 * Not ported: the `serverinfo` and `setinfo` commands that add other keys,
 * and Quakespasm-Spiked's *csprogs keys.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_internal
 */
function infoKey(entnum: number, key: string): string | null {
  if (entnum === 0) {
    if (key === "*version") {
      return "Icaro " + VERSION.toFixed(2); // QSS: ENGINE_NAME_AND_VER
    }
    if (SERVERINFO_CVARS.has(key) === false) return null;
    const cvar = cvarFindVar(key);
    return cvar !== null && cvar.string !== "" ? cvar.string : null;
  }
  if (entnum > svs.maxclients || svs.clients[entnum - 1].active === false) {
    return null;
  }
  const client = svs.clients[entnum - 1];
  switch (key) {
    case "ip":
      return client.netconnection !== null ? client.netconnection.address : "";
    case "ping": {
      let total = 0;
      for (let j = 0; j < NUM_PING_TIMES; j++) {
        total = Math.fround(total + client.pingTimes[j]);
      }
      return Math.fround(total / NUM_PING_TIMES).toFixed(6); // "%f"
    }
    case "protocol":
      // QSS names protocols 15, 666 and 999; anything else is ""
      return "";
    case "name":
      return client.name;
    case "topcolor":
      return String(client.colors >> 4);
    case "bottomcolor":
      return String(client.colors & 15);
    case "team": // "nq doesn't really do teams. qw does though. yay compat?"
      return "t" + ((client.colors & 15) + 1);
    case "*VIP":
    case "*spectator":
      return "";
    case "csqcactive": // it has sent enablecsqc (csqc.ts)
      return client.csqc.active ? "1" : "0";
    default:
      return null;
  }
}

/**
 * string(entity e, string key) infokey = #80 (FTE_QC_INFOKEY): a serverinfo
 * key for `world`, a userinfo key for a player, or the null string.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_s
 * @see QW/server/pr_cmds.c PF_infokey
 */
export function pfInfokey(): void {
  const r = infoKey(prGlobalEdictNum(OFS_PARM0), prGlobalString(OFS_PARM1));
  prSetGlobalInt(OFS_RETURN, r !== null ? prSetTempString(r) : 0);
}

/**
 * float(entity e, string key) infokeyf: infokey as a float (atof), 0 where
 * there is no key.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_f
 */
export function pfInfokeyf(): void {
  const r = infoKey(prGlobalEdictNum(OFS_PARM0), prGlobalString(OFS_PARM1));
  const f = r !== null ? parseFloat(r) : 0; // C's atof
  prSetGlobalFloat(OFS_RETURN, Number.isNaN(f) ? 0 : f);
}

// The registrations live in server/state.ts, where svWriteStats reads them.
