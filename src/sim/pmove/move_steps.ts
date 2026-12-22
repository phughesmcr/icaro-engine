// Origin: Icaro
/**
 * The one rule for cutting a move into steps, which the server (client_move.ts
 * svRunMoveSteps) and the client's prediction (prediction.ts
 * clPredictUsercmd) both follow, so a move is predicted in the steps it is
 * run in.
 * @module
 */

/**
 * The longest step a move runs as, in ms: QuakeWorld's limit (sv_user.c
 * SV_RunCmd, cl_pred.c CL_PredictUsercmd). A long frame then jumps as high as a
 * short one, nearly: 100 ms steps lose height at low frame rates.
 */
export const MOVE_STEP_MSEC = 50;

/**
 * How many equal steps a move of msec runs as: halved, in float, until a
 * step is no longer than MOVE_STEP_MSEC, so each step is msec / steps. A
 * length that isn't over the limit (0, NaN) is one step. The caller bounds
 * msec; Infinity would halve forever.
 *
 * Deviation from QW: it halves in float, where QW halves whole msec.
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
