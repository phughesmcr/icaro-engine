// Origin: Quakespasm-Spiked Quake/server.h; Quakespasm-Spiked Quake/host.c
// What the server's serverinfo string is made of, for the server, which holds
// it, and the page, whose `serverinfo` command sets its cvars itself.

/**
 * The client's copy of the serverinfo (cl.serverinfo) holds up to this.
 * @see Quakespasm-Spiked Quake/server.h server_static_t serverinfo
 */
export const MAX_SERVERINFO_STRING = 8192;

/**
 * The longest stuffed line every client and recording takes whole: a
 * recording's stuffed-text message is under 1000 bytes (client/net/record.ts
 * writeStuffLines), within the 1023 of the client's stuffed-text buffer
 * (cl.stuffcmdbuf) and the 2047 of MSG_ReadString.
 */
const MAX_STUFFED_LINE = 999;

/**
 * The size of the server's serverinfo (Info_SetKey's infosize): the most that
 * `//fullserverinfo "<info>"\n` carries in one stuffed line.
 * Deviation: Quakespasm-Spiked's is MAX_SERVERINFO_STRING. Past about 1000
 * characters its line is cut in the client's buffer, which then drops the
 * level's later stuffed text (`reconnect` too), and past 2047 the client
 * can't read its serverinfo message and never signs on. Here `serverinfo`
 * refuses a key past this, with Info_SetKey's "length exceeds max".
 */
export const SV_SERVERINFO_SIZE = MAX_STUFFED_LINE -
  '//fullserverinfo ""\n'.length + 2;

/**
 * The cvars Quakespasm-Spiked flags CVAR_SERVERINFO that Icaro has: each
 * change is copied into the serverinfo (Cvar_SetQuick, where an empty value
 * removes the key), and `serverinfo` with one of their names sets the cvar.
 * Its pm_* movement cvars aren't ported.
 */
export const SERVERINFO_CVARS: readonly string[] = [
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
];
