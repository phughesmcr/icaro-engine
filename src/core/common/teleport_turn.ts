// Origin: Icaro
/**
 * The one rule the server (sv_teleport.ts) and the client's prediction
 * (cl_pred.ts) share for turning a move made before a turn of the view
 * (svc_icaro_teleport), so both get the same float32 angles.
 *
 * @module
 */

/**
 * Degrees to add to a move's angle: the turns added up now, less those when
 * the move was made, taken to -180 to 180 so a pitch stays a pitch
 */
export function teleportOffset(now: number, then: number): number {
  const turn = now - then;
  return turn - 360 * Math.round(turn / 360);
}
