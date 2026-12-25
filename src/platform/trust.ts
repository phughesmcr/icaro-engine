// Origin: Icaro
// Web-only addition: the trust flags of commands and
// cvars. This module imports nothing, so any layer can import it and a
// module can use the flags in a top-level cvar definition without an
// import-cycle (TDZ) problem.

/**
 * Who other than the player may run a command or set a cvar. A command takes
 * the flags as cmdAddCommand's third argument (cmd.ts); a cvar as cvar_t's
 * fifth argument, or as a `flags` property on a cvar defined as an object
 * literal (cvar.ts). A command or cvar without a flag is untrusted: only the
 * player, their configs and their own local server may use it. Each flag is
 * declared where its command or cvar is defined, with a comment saying who
 * needs it.
 *
 * - SERVER_OK: a remote server's svc_stufftext, or a localcmd line the
 *   player's own server hands to the page (server_worker_link.ts), may run
 *   the command or set the cvar (cmd.ts cmdExecuteString, cmdServerMayRun).
 *   Names are compared lowercased. A cvar a server sets is never saved and is put back
 *   on disconnect (cvar.ts cvarRestoreServerChanges).
 * - CLIENT_OK: a remote client's clc_stringcmd may start with the command's
 *   name (client_messages.ts svClientCommandAllowed, also used by
 *   pfClientcommand). id's check matches text prefixes, so "sayfoo" passes
 *   on say's flag. Commands only, never cvars.
 * - URL_SAFE: a shared link's ?cfg.<name>= may set the cvar for this page
 *   load (cvar.ts cvarSetTransient refuses any other). Cvars only. A link
 *   is read before any cvar is registered, so url_config.ts also keeps a
 *   value check for each of these names and refuses names without one;
 *   tests/platform/trust_flags_test.ts keeps the two in step.
 */
/**
 * Bitmask of trust flags (`0` = untrusted, or bitwise OR of `SERVER_OK`,
 * `CLIENT_OK`, `URL_SAFE`).
 */
export type TrustFlags = number;

export const SERVER_OK: TrustFlags = 1;
/** See SERVER_OK */
export const CLIENT_OK: TrustFlags = 2;
/** See SERVER_OK */
export const URL_SAFE: TrustFlags = 4;
