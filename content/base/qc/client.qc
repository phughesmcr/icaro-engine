// Icaro's base game: the player (GPL-2.0-or-later).
// Written for Icaro, but parts follow id Software's QuakeC (GPL-2.0-or-later,
// Copyright (C) 1996-1997 Id Software, Inc.), so this file stays on that
// licence (content/LICENSE.md).
//
// A player who can walk, jump and change map. The engine does the walking
// (MOVETYPE_WALK, SV_WalkMove) and the view angles, and the server does the
// connection; this file is what the engine asks QuakeC for.

// the player's run: checkpoints, the clock and the results (run.qc)
void() RunEnter;
void() RunLeave;
void() RunFrame;
void() ResultsFrame;
void() Respawn;
void() DayFrame; // sky.qc
.float sky_told; // the player has been sent the sky
float results_at; // the results have been up since this time, or 0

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

/*
The engine keeps the slot's edict, so it stops being a player here: otherwise
it would stay solid where it was and hold a spawn point.
*/
void() ClientDisconnect =
{
	bprint(self.netname);
	bprint(" left the game\n");

	RunLeave();
	self.classname = "";
	self.solid = SOLID_NOT;
	self.movetype = MOVETYPE_NONE;
	self.modelindex = 0;
	self.model = "";
	setorigin(self, self.origin);
};

/*
Spawn points, following SelectSpawnPoint in id's QW/progs/client.qc and
spawn_tdeath in its triggers.qc.
*/

// is a player other than self within QW's 84 units of the spot?
float(entity spot) SpotTaken =
{
	local entity thing;

	thing = findradius(spot.origin, 84);
	while (thing != world)
	{
		if (thing != self && thing.classname == STR_PLAYER)
			return TRUE;
		thing = thing.chain;
	}
	return FALSE;
};

/*
As in QW: a random info_player_deathmatch with no player near it, or any one of
them when all are taken (the telefrag then makes room). world if the map has
none.
*/
entity() SelectDeathmatchSpot =
{
	local entity spot, spots;
	local float numspots, totalspots, n;

	// QuakeC locals keep their last values
	spots = world;
	numspots = 0;
	totalspots = 0;
	spot = find(world, classname, STR_DEATHMATCH);
	while (spot != world)
	{
		totalspots = totalspots + 1;
		if (!SpotTaken(spot))
		{
			spot.goalentity = spots;
			spots = spot;
			numspots = numspots + 1;
		}
		spot = find(spot, classname, STR_DEATHMATCH);
	}
	if (!totalspots)
		return world;

	if (numspots)
	{
		n = rint(random() * (numspots - 1));
		spot = spots;
		while (n > 0)
		{
			spot = spot.goalentity;
			n = n - 1;
		}
		return spot;
	}

	n = rint(random() * (totalspots - 1));
	spot = find(world, classname, STR_DEATHMATCH);
	while (n > 0)
	{
		spot = find(spot, classname, STR_DEATHMATCH);
		n = n - 1;
	}
	return spot;
};

/*
Deathmatch uses the spots above. Otherwise the player gets info_player_start,
or the first info_player_coop with no player near when someone is at the start.
Deviation: id's progs hand coop spots out in turn, whoever is on them, and the
base has nobody dying to make that matter less.
*/
entity() SelectSpawnPoint =
{
	local entity start, spot;

	if (deathmatch && !coop)
	{
		spot = SelectDeathmatchSpot();
		if (spot != world)
			return spot;
	}

	start = find(world, classname, STR_START);
	if (start == world)
		bprint("no info_player_start in this map\n");
	else if (!SpotTaken(start))
		return start;

	spot = find(world, classname, STR_COOP);
	while (spot != world)
	{
		if (!SpotTaken(spot))
			return spot;
		spot = find(spot, classname, STR_COOP);
	}
	return start;
};

// the first spot of a class that no other player's hull reaches, or world
entity(string spotclass) ClearSpot =
{
	local entity spot, thing;
	local vector d;
	local float clear;

	spot = find(world, classname, spotclass);
	while (spot != world)
	{
		clear = TRUE;
		thing = find(world, classname, STR_PLAYER);
		while (thing != world)
		{
			// a little over the hull's size (32 x 32 x 56), so the
			// telefrag box of a player moved here touches nobody
			d = thing.origin - spot.origin;
			if (thing != self && d_x > -36 && d_x < 36 && d_y > -36 && d_y < 36
				&& d_z > -60 && d_z < 60)
				clear = FALSE;
			thing = find(thing, classname, STR_PLAYER);
		}
		if (clear)
			return spot;
		spot = find(spot, classname, spotclass);
	}
	return world;
};

void(entity spot) SpawnPlayer;

/*
The base has no damage, so where id's telefrag kills the player in the way,
this one moves them to a clear spot, as their kill would. With no clear spot
they stay: moving onto somebody would telefrag them back, forever.
*/
void() tdeath_touch =
{
	local entity trigger, spot;

	if (other == self.owner || other.classname != STR_PLAYER)
		return;

	trigger = self;
	self = other;
	spot = world;
	if (deathmatch && !coop)
		spot = ClearSpot(STR_DEATHMATCH);
	if (spot == world)
		spot = ClearSpot(STR_START);
	if (spot == world)
		spot = ClearSpot(STR_COOP);
	if (spot != world)
	{
		SpawnPlayer(spot);
		self.run_moved = TRUE;
		self.run_ready = time;
	}
	self = trigger;
};

/*
A trigger a unit larger than the arriving player's hull, gone after 0.2 s.
force_retouch makes the engine relink entities that are standing still, so one
already there touches it. The trigger of somebody who arrived there less than
0.2 s ago goes first, or it would send this player away as well: two players who
use a teleporter together.
*/
void(vector org, entity arrival) spawn_tdeath =
{
	local entity box;

	box = find(world, classname, "teledeath");
	while (box != world)
	{
		if (vlen(box.origin - org) < 64)
			remove(box);
		box = find(box, classname, "teledeath");
	}

	box = spawn();
	box.classname = "teledeath";
	box.owner = arrival;
	box.solid = SOLID_TRIGGER;
	box.touch = tdeath_touch;
	setsize(box, arrival.mins - '1 1 1', arrival.maxs + '1 1 1');
	setorigin(box, org);
	box.think = SUB_Remove;
	box.nextthink = time + 0.2;
	force_retouch = 2;
};

/*
PlacePlayer: self is a new player at the spot, standing one unit above its
origin, looking along its angles.
*/
void(entity spot) PlacePlayer =
{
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
SpawnPlayer: the same, and whoever is in the way there is moved.
*/
void(entity spot) SpawnPlayer =
{
	PlacePlayer(spot);
	spawn_tdeath(self.origin, self);
};

/*
PutClientInServer: the player enters the level at a spawn point.
*/
void() PutClientInServer =
{
	SpawnPlayer(SelectSpawnPoint());
	RunEnter();
	self.sky_told = FALSE;
};

/*
There is no damage in the base: kill puts the player back at their last
checkpoint, or at a spawn point.
*/
void() ClientKill =
{
	if (results_at)
		return;
	bprint(self.netname);
	bprint(" suicides\n");
	Respawn();
};

void() InviteFrame;

/*
A jump needs the ground under the player and the key released since the last
one, so holding it doesn't bounce (id's PlayerJump, without water).
*/
void() PlayerPreThink =
{
	DayFrame();
	if (results_at)
	{
		ResultsFrame();
		return;
	}
	RunFrame();
	InviteFrame();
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
