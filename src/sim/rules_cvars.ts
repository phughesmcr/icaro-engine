// Origin: WinQuake/host.c; WinQuake/server.h; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// The game rule cvars, and the other host cvars a server reads. C defines them
// in host.c and extern's them in server.h; they live here so their readers
// needn't import the host, which registers them (hostInitLocal).

import { Cvar } from "../console/cvar_registry.ts";
import { SERVER_OK, URL_SAFE } from "../platform/trust.ts";

export const fraglimit = new Cvar("fraglimit", "0", false, true);
export const timelimit = new Cvar("timelimit", "0", false, true);
// SERVER_OK: quakec_rogue motd.qc
export const teamplay = new Cvar("teamplay", "0", false, true, SERVER_OK);
export const skill = new Cvar("skill", "1"); // 0 - 3
export const deathmatch = new Cvar("deathmatch", "0"); // 0, 1, or 2
export const coop = new Cvar("coop", "0"); // 0 or 1

// QuakeSpasm/Ironwail: render frame cap. Values above 72, or 0 (uncapped),
// turn on renderer/network isolation (see _Host_FilterTime): frames draw at
// the display's rate (requestAnimationFrame) while the game ticks at 72 Hz.
// The default is Ironwail's 250 (QuakeSpasm's is 72), so 90/120/165 Hz
// displays don't skip frames; 72 or below keeps WinQuake's single loop, and
// 0 removes the cap for displays above 250 Hz.
export const host_maxfps = new Cvar(
  "host_maxfps",
  "250",
  true,
  false,
  URL_SAFE,
);
// The dedicated server's fixed tick (apps/room-server/game_server.ts). Deliberate
// deviation: WinQuake's default is 0.05 (20 Hz); Icaro's rooms tick at 60 Hz.
// The string is 1/60 to the last digit, so the tick is exactly 1/60 s.
export const sys_ticrate = new Cvar("sys_ticrate", String(1 / 60));
export const serverprofile = new Cvar("serverprofile", "0");

export const samelevel = new Cvar("samelevel", "0");
export const noexit = new Cvar("noexit", "0", false, true);

// Ironwail host.c (it registers them in sv_main.c SV_Init)
export const sv_autosave = new Cvar("sv_autosave", "1", true);
export const sv_autosave_interval = new Cvar(
  "sv_autosave_interval",
  "30",
  true,
);

// for the 2021 re-release (Ironwail host.c): its StartFrame writes campaign
// every frame, mg1 reads horde, and every progs reads sv_cheats
export const campaign = new Cvar("campaign", "0");
export const horde = new Cvar("horde", "0");
export const sv_cheats = new Cvar("sv_cheats", "0");
