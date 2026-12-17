// Icaro's base game: the world
// (CC0-1.0 OR GPL-2.0-or-later, written for Icaro).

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
void() StartFrame =
{
	tic = time;
};

/*
worldspawn runs first, for entity 0. SV_CreateBaseline gives every client slot
progs/player.mdl, so the base precaches it, and misc/talk.wav for the map
entities' messages. It ships no other model. An entity that makes a sound
precaches it, and the base's other sounds are the engine's own: menus, the
console and the temporary entities.

A light's "style" key says how it flickers, by Quake's numbers: each string is
played at ten letters a second, from a (dark) over m (normal) to z. Style 0 is
the normal light level. 32 and up are the switchable lights' (triggers.qc).
*/
void() worldspawn =
{
	precache_model("progs/player.mdl");
	precache_sound("misc/talk.wav");

	lightstyle(0, "m");
	// flicker
	lightstyle(1, "mmnmmolmmnmmkmmqnmmlmm");
	// slow, strong pulse
	lightstyle(2, "aabbcdeghikmnprstvwxyyzzzzyyxwvtsrpnmkihgedcbbaa");
	// candle
	lightstyle(3, "mmmmnljmmmmnmmkgmmnmmmmoomhmmm");
	// fast strobe
	lightstyle(4, "pab");
	// gentle pulse
	lightstyle(5, "jjklmoprtuwxyzzzzyxwutrpomlkjj");
	// another flicker
	lightstyle(6, "mnpmmonlmnmqmmnkm");
	// other candles
	lightstyle(7, "mmmoomnmmhkmmmmnmmjlmnmm");
	lightstyle(8, "mmnmmfjmmmmmokmmmnmmmemnmmmmhlmm");
	// slow strobe
	lightstyle(9, "zzzzzzzzzzaaaaaaaaaa");
	// failing fluorescent tube
	lightstyle(10, "mmmammmmmmaamammmmmammaam");
	// slow pulse that stays lit
	lightstyle(11, "efghijklmnopqrstutsrqponmlkjihgf");
};
