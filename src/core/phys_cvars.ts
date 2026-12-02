// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Ported from: WinQuake/sv_phys.c (sv_gravity)
// Physics cvars the client reads as well as the server. They live here, not
// in server/sv_phys.ts, so client code (cl_frame.ts, for particle fall) does
// not import the server. sv_phys.ts re-exports them and SV_Init still
// registers them.

import { cvar_t } from "./cvar.ts";

export const sv_gravity = new cvar_t("sv_gravity", "800", false, true);
