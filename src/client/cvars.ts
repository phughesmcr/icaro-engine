// Origin: WinQuake/cl_main.c; WinQuake/cl_input.c; WinQuake/client.h; Ironwail Quake/cl_main.c; WinQuake/gl_screen.c
// the cl_main.c and cl_input.c cvars that the client's lower
// modules (input.ts, cl_parse.ts, view.ts) use. In C they are extern'd in
// client.h. Here they live in this leaf, so those modules don't import
// cl_main.ts or input.ts, which import them: the client's modules form no
// import cycle. The cl_main.c functions those modules call are cl_state's.

import { Cvar } from "../console/cvar_registry.ts";
import { URL_SAFE } from "../platform/trust.ts";

/** cl_main.c cl_shownet: 0, 1 or 2 */
export const cl_shownet = new Cvar("cl_shownet", "0");
/** Ironwail cl_main.c freelook: the mouse looks without +mlook */
export const freelook = new Cvar("freelook", "1", true);
/** cl_main.c lookspring */
export const lookspring = new Cvar("lookspring", "0", true, false, URL_SAFE);
/** cl_main.c lookstrafe */
export const lookstrafe = new Cvar("lookstrafe", "0", true, false, URL_SAFE);
/** cl_input.c cl_forwardspeed */
export const cl_forwardspeed = new Cvar(
  "cl_forwardspeed",
  "200",
  true,
  false,
  URL_SAFE,
);

/** gl_screen.c scr_viewsize, the "viewsize" cvar (SCR_Init registers it) */
export const scr_viewsize = {
  name: "viewsize",
  string: "100",
  value: 100,
  archive: true,
  flags: URL_SAFE,
};
