// Origin: Icaro
// What Host_Error and Host_EndGame throw, so a catch can tell them from any
// other Error with instanceof. The message keeps its "Host_Error: " or
// "Host_EndGame: " prefix. name stays "Error", so String(e) is still
// "Error: Host_Error: ...".

/** host.c Host_Error: shut down and unwind to Host_Frame. */
export class HostError extends Error {}

/** host.c Host_EndGame: end the game and unwind to Host_Frame. */
export class HostEndGame extends Error {}
