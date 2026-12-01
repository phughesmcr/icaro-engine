// Not in C: the cl_main.c and cl_input.c cvars that the client's lower
// modules (cl_input.js, cl_parse.js, view.js) use. In C they are extern'd in
// client.h. Here they live in this leaf, so those modules don't import
// cl_main.js or cl_input.js, which import them: the client's modules form no
// import cycle. cl_main.js and cl_input.js re-export them under their own
// names; the cl_main.c functions those modules call are cl_state's.

import { cvar_t } from "../../core/cvar.js";
import { URL_SAFE } from "../../platform/trust.ts";

/** cl_main.c cl_shownet: 0, 1 or 2 */
export const cl_shownet = new cvar_t("cl_shownet", "0");
/** cl_main.c lookspring */
export const lookspring = new cvar_t("lookspring", "0", true, false, URL_SAFE);
/** cl_main.c lookstrafe */
export const lookstrafe = new cvar_t("lookstrafe", "0", true, false, URL_SAFE);
/** cl_input.c cl_forwardspeed */
export const cl_forwardspeed = new cvar_t(
  "cl_forwardspeed",
  "200",
  true,
  false,
  URL_SAFE,
);
