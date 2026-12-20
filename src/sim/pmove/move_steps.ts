// Origin: Icaro
/**
 * The one rule for cutting a move into steps, which the server (client_move.ts
 * svRunMoveSteps) and the client's prediction (prediction.ts
 * clPredictUsercmd) both follow, so a move is predicted in the steps it is
 * run in.
 * @module
 */

/**
 * The longest step a move runs as, in ms: the server's longest frame
 * (_hostFilterTime clamps hostFrametime to 0.1 s)
 */
export const MOVE_STEP_MSEC = 100;

/**
 * How many equal steps a move of msec runs as: halved, in float, until a
 * step is no longer than MOVE_STEP_MSEC, so each step is msec / steps. A
 * length that isn't over the limit (0, NaN) is one step. The caller bounds
 * msec; Infinity would halve forever.
 *
 * Deviation from QW: CL_PredictUsercmd (cl_pred.c) halves above 50 ms in
 * whole msec, which the server here never did.
 */
export function moveSteps(msec: number): number {
  let step = msec;
  let steps = 1;
  while (step > MOVE_STEP_MSEC) {
    step = step / 2;
    steps *= 2;
  }
  return steps;
}
