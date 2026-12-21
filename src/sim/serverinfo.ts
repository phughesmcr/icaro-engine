// Origin: Quakespasm-Spiked Quake/server.h; Quakespasm-Spiked Quake/host.c
// What the server's serverinfo string is made of, for the server, which holds
// it, and the page, whose `serverinfo` command sets its cvars itself.

/** @see Quakespasm-Spiked Quake/server.h server_static_t serverinfo */
export const MAX_SERVERINFO_STRING = 8192;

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
