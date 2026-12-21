// Origin: Quakespasm-Spiked Quake/cl_main.c; Quakespasm-Spiked Quake/host_cmd.c; Quakespasm-Spiked Quake/cvar.c; Quakespasm-Spiked Quake/sv_main.c
// Server. The serverinfo string: its cvars, the keys `serverinfo` sets, the
// command, and what the server's clients are sent of it.

import { cmdArgc, cmdArgv } from "../console/cmd.ts";
import { type CmdExecutionContext, srcClient } from "../console/cmd_state.ts";
import { cvarFindVar, cvarSet, cvarSetCallback } from "../console/cvar.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import {
  infoEnumerate,
  infoGetKey,
  infoPrint,
  infoSetKey,
} from "../console/info_string.ts";
import { conPrintf, conWarning } from "../console/print.ts";
import { sprintf } from "../console/sprintf.ts";
import { msgWriteByte, msgWriteString } from "../net/msg_write.ts";
import type { SizeBuf } from "../net/sizebuf.ts";
import { svc_stufftext } from "../net/protocol/protocol_defs.ts";
import { SERVERINFO_CVARS, SV_SERVERINFO_SIZE } from "../sim/serverinfo.ts";
import { svClientPrintf } from "./messages.ts";
import { hostCtxClient } from "./commands/permissions.ts";
import { sv, svs } from "./state.ts";

/** Sends text as svc_stufftext to every active client. */
function svStuffAll(text: string): void {
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client.active === false) continue;
    msgWriteByte(client.message, svc_stufftext);
    msgWriteString(client.message, text);
  }
}

// a quote or line break, which would end a `//svi` line's quoted string
const UNQUOTABLE = /["\r\n]/;

/**
 * Info_SetKey on the server's serverinfo, kept to SV_SERVERINFO_SIZE.
 * Deviation: a value with a quote or a line break is refused as Info_SetKey
 * refuses a backslash (the key is removed, with its warning), as
 * Quakespasm-Spiked's would end the quoted string of the `//svi` and
 * `//fullserverinfo` lines early. svUpdateServerinfo refuses such a key.
 * @see Quakespasm-Spiked Quake/common.c Info_SetKey
 */
function svInfoSetKey(key: string, value: string): void {
  const refused = UNQUOTABLE.test(value);
  svs.serverinfo = infoSetKey(
    svs.serverinfo,
    SV_SERVERINFO_SIZE,
    key,
    refused === true ? "" : value,
  );
  if (refused === true) {
    conWarning("Info_SetKey(%s): invalid key/value\n", key);
  }
}

/**
 * A serverinfo cvar changed: its value replaces its key, and the clients are
 * told. Quakespasm-Spiked sends the line to every active client.
 * @see Quakespasm-Spiked Quake/cvar.c Cvar_SetQuick
 */
function svServerinfoCvarChanged(variable: Cvar): void {
  svInfoSetKey(variable.name, variable.string);
  // what was kept, which a refused value isn't
  const value = infoGetKey(svs.serverinfo, variable.name);
  svStuffAll('//svi "' + variable.name + '" "' + value + '"\n');
}

/**
 * Puts the serverinfo cvars' values in the serverinfo and follows their
 * changes. Quakespasm-Spiked copies each value in as the cvar is registered;
 * here the cvars are registered before the server starts, so svInit calls
 * this once they are (netInit registers hostname before it).
 */
export function svServerinfoInit(): void {
  for (const name of SERVERINFO_CVARS) {
    const variable = cvarFindVar(name);
    if (variable === null) continue;
    svInfoSetKey(name, variable.string);
    cvarSetCallback(variable, svServerinfoCvarChanged);
  }
}

/**
 * SV_UpdateInfo for the world (edict 0): a serverinfo cvar's name sets the
 * cvar; any other key is set in the serverinfo, and while the server runs
 * a change is sent to its clients, but not a key starting with "_", which is
 * private. Quakespasm-Spiked sends that line only to clients with
 * PEXT2_PREDINFO; every Icaro client reads it, and the others' consoles take
 * the "//" line for a comment.
 * @see Quakespasm-Spiked Quake/cl_main.c SV_UpdateInfo
 */
export function svUpdateServerinfo(key: string, value: string): void {
  // Deviation: the clients would be sent the line it breaks (svInfoSetKey)
  if (UNQUOTABLE.test(key) === true) {
    conWarning("Info_SetKey(%s): invalid key/value\n", key);
    return;
  }
  if (SERVERINFO_CVARS.includes(key)) {
    const variable = cvarFindVar(key);
    if (variable !== null) {
      cvarSet(variable.name, value);
      return;
    }
  }
  if (value === infoGetKey(svs.serverinfo, key)) return;
  svInfoSetKey(key, value);
  if (key.startsWith("_") || sv.active === false) return;
  // what was kept, which a refused value isn't
  value = infoGetKey(svs.serverinfo, key);
  svStuffAll('//svi "' + key + '" "' + value + '"\n');
}

/**
 * The whole serverinfo, in the client's serverinfo message after the sound
 * precaches: a "//" line, a comment to a client that doesn't read it.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SendServerinfo
 */
export function svWriteFullServerinfo(msg: SizeBuf): void {
  msgWriteByte(msg, svc_stufftext);
  msgWriteString(msg, '//fullserverinfo "' + svs.serverinfo + '"\n');
}

/**
 * serverinfo: a client's command prints the server's keys to it. From the
 * console, with a key and value it sets the key (not one starting with "*",
 * the engine's), and otherwise prints the keys. This is the server's half: in
 * a realm with a client, the page half prints the client's copy while it is
 * connected (host/commands/client.ts hostServerinfoF). C's "Serverinfo may
 * not be changed here" is for its other command sources, which Icaro hasn't.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Serverinfo_f
 */
export function svServerinfoF(ctx: CmdExecutionContext): void {
  if (ctx.source === srcClient) {
    const client = hostCtxClient(ctx);
    infoEnumerate(svs.serverinfo, (key, value) => {
      svClientPrintf(client, sprintf("%20s: %s\n", key, value));
    });
    return;
  }
  if (cmdArgc() !== 3) {
    conPrintf("Serverinfo:\n");
    infoPrint(svs.serverinfo);
    return;
  }
  const key = cmdArgv(1);
  if (key.startsWith("*")) {
    conPrintf('Refusing to set key "%s"\n', key);
    return;
  }
  svUpdateServerinfo(key, cmdArgv(2));
}
