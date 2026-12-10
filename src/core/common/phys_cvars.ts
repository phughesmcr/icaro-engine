// Origin: WinQuake/sv_phys.c
// Physics cvars the client reads as well as the server. They live here, not
// in src/core/server/sv_phys.ts, so client code
// (src/core/client/cl_frame.ts, for particle fall) does not import the
// server. sv_phys.ts re-exports them and SV_Init still registers them.

import { Cvar } from "../console/cvar.ts";

export const sv_gravity = new Cvar("sv_gravity", "800", false, true);
