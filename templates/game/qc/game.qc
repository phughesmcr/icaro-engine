// A starter game on Icaro's base: what this game adds to content/base/qc/
// (GPL-2.0-or-later, written for Icaro). progs.src compiles it after the
// base's files, so it can use their definitions.

// The base's defs.qc declares only the builtins the base calls; a game
// declares the others it needs, with the engine's numbers
// (src/server/builtins/server_builtins.ts).
void(entity client, string s) centerprint = #73;

/*
light: the map compiler's light source. It has done its work once the map is
lit, so the entity goes.
*/
void() light =
{
	remove(self);
};

/*
trigger_message: a brush that shows its "message" key to the first player who
touches it.
*/
void() message_touch =
{
	if (other.classname != STR_PLAYER)
		return;

	centerprint(other, self.message);
	self.touch = SUB_Null;
};

void() trigger_message =
{
	if (!self.message)
		objerror("trigger_message has no message");

	self.solid = SOLID_TRIGGER;
	setmodel(self, self.model);
	self.movetype = MOVETYPE_NONE;
	self.modelindex = 0;
	self.model = "";
	self.touch = message_touch;
};
