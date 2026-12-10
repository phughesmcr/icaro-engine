/**
 * Unwind error classes thrown by `Host_Error` and `Host_EndGame`, allowing
 * catches to distinguish them from arbitrary `Error` instances with
 * `instanceof`. Messages retain their `"Host_Error: "` or `"Host_EndGame: "`
 * prefix and `name` stays `"Error"` so `String(e)` matches `"Error: Host_Error: ..."`.
 *
 * Origin: Icaro
 *
 * @module
 */

/** `host.c` `Host_Error`: shut down and unwind to `Host_Frame`. */
export class HostError extends Error {}

/** `host.c` `Host_EndGame`: end the game and unwind to `Host_Frame`. */
export class HostEndGame extends Error {}
