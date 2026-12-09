// The npc game on Icaro's base: what it adds to base/qc/ (GPL-2.0-or-later,
// written for Icaro). progs.src compiles it after the base's files, so it can
// use their definitions. npc.qc holds the NPC, its places and the button.

// The base's defs.qc declares only the builtins the base calls; a game
// declares the others it needs, with the engine's numbers
// (src/core/server/pr_cmds.ts).
void(entity e, float chan, string samp, float vol, float atten) sound = #8;
float(vector v) vlen = #12;
float(vector v) vectoyaw = #13;
void(string s) precache_sound = #19;
float(float yaw, float dist) walkmove = #32;
void() changeyaw = #49;
void(float dist) movetogoal = #67;

/*
light: the map compiler's light source. It has done its work once the map is
lit, so the entity goes.
*/
void() light =
{
	remove(self);
};
