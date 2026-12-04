// Icaro's base game: the world (GPL-2.0-or-later, written for Icaro).

void() SUB_Null = {};

void() SUB_Remove =
{
	remove(self);
};

/*
main and StartFrame are in the engine's list of entry points and must exist
(the engine would run function 0 otherwise). The base has no per-frame rules.
*/
void() main = {};
void() StartFrame = {};

/*
worldspawn runs first, for entity 0. SV_CreateBaseline gives every client slot
progs/player.mdl, so the base precaches it and nothing else (it ships no other
model, and its sounds are the engine's own: menus, the console and the
temporary entities). Style 0 is the normal light level.
*/
void() worldspawn =
{
	precache_model("progs/player.mdl");
	lightstyle(0, "m");
};
