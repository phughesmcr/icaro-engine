// Icaro's base game: entities placed by the maps (GPL-2.0-or-later, written
// for Icaro).

/*
info_player_start, info_player_coop, info_player_deathmatch: where players
enter the level. SelectSpawnPoint (client.qc) reads their origins and angles;
they need no code of their own.
*/
void() info_player_start = {};
void() info_player_coop = {};
void() info_player_deathmatch = {};

/*
light: for the map compiler, which has already lit the map with it. The base
has no switchable lights.
*/
void() light =
{
	remove(self);
};

/*
trigger_changelevel: a brush the player touches to go to the map named by its
"map" key. The map goes through the engine's changelevel, so the server keeps
the player's parms (SetChangeParms). The base has no intermission screen.
*/
void() changelevel_touch =
{
	if (other.classname != STR_PLAYER)
		return;

	self.touch = SUB_Null;
	bprint(other.netname);
	bprint(" exits the level\n");
	changelevel(self.map);
};

void() trigger_changelevel =
{
	if (!self.map)
		objerror("trigger_changelevel has no map");

	self.solid = SOLID_TRIGGER;
	setmodel(self, self.model);
	self.movetype = MOVETYPE_NONE;
	self.modelindex = 0;
	self.model = "";
	self.touch = changelevel_touch;
};
