// Origin: WinQuake/cl_main.c; WinQuake/cl_input.c; WinQuake/client.h; Ironwail Quake/cl_main.c
// the cl_main.c and cl_input.c cvars that the client's lower
// modules (cl_input.ts, cl_parse.ts, view.ts) use. In C they are extern'd in
// client.h. Here they live in this leaf, so those modules don't import
// cl_main.ts or cl_input.ts, which import them: the client's modules form no
// import cycle. cl_main.ts and cl_input.ts re-export them under their own
// names; the cl_main.c functions those modules call are cl_state's.

import { cvar_t } from "../console/cvar.ts";
import { URL_SAFE } from "../../platform/trust.ts";

/** cl_main.c cl_shownet: 0, 1 or 2 */
export const cl_shownet = new cvar_t("cl_shownet", "0");
/** Ironwail cl_main.c freelook: the mouse looks without +mlook */
export const freelook = new cvar_t("freelook", "1", true);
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
