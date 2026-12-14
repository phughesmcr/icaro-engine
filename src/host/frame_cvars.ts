// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c
// The host cvars no server tick reads; hostInitLocal (startup.ts) registers
// them. The rest are sim/rules_cvars.ts's.

import { Cvar } from "../console/cvar_registry.ts";

export const host_framerate = new Cvar("host_framerate", "0"); // set for slow motion
// johnfitz: scales game time (0.5 = half speed); 0 is off
export const host_timescale = new Cvar("host_timescale", "0");
export const host_speeds = new Cvar("host_speeds", "0"); // set for running times

export const developer = new Cvar("developer", "0");

export const pausable = new Cvar("pausable", "1");

export const temp1 = new Cvar("temp1", "0");
