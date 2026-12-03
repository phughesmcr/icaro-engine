// Icaro's base game: the player (GPL-2.0-or-later, written for Icaro).
//
// A player who can walk, jump and change map. The engine does the walking
// (MOVETYPE_WALK, SV_WalkMove) and the view angles, and the server does the
// connection; this file is what the engine asks QuakeC for.

/*
The parms carry the player's health from one map to the next: SetNewParms for
a new game, SetChangeParms when the server changes level. parm1 is the only
one the base uses.
*/
void() SetNewParms =
{
	parm1 = 100;
};

void() SetChangeParms =
{
	if (self.health <= 0)
		parm1 = 100;
	else
		parm1 = self.health;
};

void() ClientConnect =
{
	bprint(self.netname);
	bprint(" entered the game\n");
};

void() ClientDisconnect =
{
	bprint(self.netname);
	bprint(" left the game\n");
};

/*
PutClientInServer: the player enters the level at info_player_start, standing
one unit above its origin, looking along its angles. It is also how a player
respawns (ClientKill).
*/
void() PutClientInServer =
{
	local entity spot;

	spot = find(world, classname, STR_START);
	if (spot == world)
		bprint("no info_player_start in this map\n");

	self.classname = STR_PLAYER;
	self.health = parm1;
	if (self.health <= 0)
		self.health = 100;
	self.max_health = 100;
	self.takedamage = 0;
	self.solid = SOLID_SLIDEBOX;
	self.movetype = MOVETYPE_WALK;
	self.flags = FL_CLIENT;
	self.deadflag = 0;
	self.weaponmodel = "";
	self.weaponframe = 0;
	self.frame = FRAME_STAND;

	setmodel(self, "progs/player.mdl");
	setsize(self, VEC_HULL_MIN, VEC_HULL_MAX);
	self.view_ofs = VEC_VIEW_OFS;

	self.origin = spot.origin + '0 0 1';
	self.angles = spot.angles;
	self.fixangle = TRUE;
	self.velocity = '0 0 0';
	self.punchangle = '0 0 0';
	setorigin(self, self.origin);
};

/*
There is no damage in the base: kill puts the player back at the start.
*/
void() ClientKill =
{
	bprint(self.netname);
	bprint(" suicides\n");
	PutClientInServer();
};

/*
A jump needs the ground under the player and the key released since the last
one, so holding it doesn't bounce (id's PlayerJump, without water).
*/
void() PlayerPreThink =
{
	if (self.button2)
	{
		if (!(self.flags & FL_ONGROUND))
			return;
		if (!(self.flags & FL_JUMPRELEASED))
			return;

		self.flags = self.flags - (self.flags & FL_JUMPRELEASED);
		self.flags = self.flags - (self.flags & FL_ONGROUND);
		self.button2 = 0;
		self.velocity_z = self.velocity_z + JUMP_SPEED;
	}
	else
		self.flags = self.flags | FL_JUMPRELEASED;
};

/*
Wings out in the air, folded on the ground.
*/
void() PlayerPostThink =
{
	if (self.flags & FL_ONGROUND)
		self.frame = FRAME_STAND;
	else
		self.frame = FRAME_AIR;
};
