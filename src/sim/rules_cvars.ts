// Origin: WinQuake/host.c; WinQuake/server.h
// The game rule cvars. C defines them in host.c and extern's them in
// server.h; they live here so their readers needn't import the host, which
// registers them (hostInitLocal).

import { Cvar } from "../console/cvar_registry.ts";
import { SERVER_OK } from "../platform/trust.ts";

export const fraglimit = new Cvar("fraglimit", "0", false, true);
export const timelimit = new Cvar("timelimit", "0", false, true);
// SERVER_OK: quakec_rogue motd.qc
export const teamplay = new Cvar("teamplay", "0", false, true, SERVER_OK);
export const skill = new Cvar("skill", "1"); // 0 - 3
export const deathmatch = new Cvar("deathmatch", "0"); // 0, 1, or 2
export const coop = new Cvar("coop", "0"); // 0 or 1
