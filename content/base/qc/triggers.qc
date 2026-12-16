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
InitTrigger: self is a brush that players pass through and touch. An "angle"
goes to movedir.
*/
void() InitTrigger =
{
	if (self.angles != '0 0 0')
		SetMoveDir();
	self.solid = SOLID_TRIGGER;
	setmodel(self, self.model);
	self.movetype = MOVETYPE_NONE;
	self.modelindex = 0;
	self.model = "";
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
	{
		objerror("trigger_changelevel has no map");
		return;
	}

	InitTrigger();
	self.touch = changelevel_touch;
};

/*
trigger_multiple: fires its targets when a player touches it, or when it is
fired itself, then rests for "wait". With an "angle", a player has to face that
way. trigger_once does so one time.
*/
float TRIGGER_NOTOUCH = 1;

void(entity by) SetOff =
{
	if (self.nextthink > time)
		return;

	// rest first, so triggers that fire each other stop here
	if (self.wait > 0)
	{
		self.think = SUB_Null;
		self.nextthink = time + self.wait;
	}
	else
	{
		// not removed yet: the engine is in the middle of its touch
		self.touch = SUB_Null;
		self.use = SUB_Null;
		self.think = SUB_Remove;
		self.nextthink = time + 0.1;
	}
	activator = by;
	FireTargets();
};

void() multiple_touch =
{
	if (other.classname != STR_PLAYER)
		return;
	if (self.movedir != '0 0 0')
	{
		makevectors(other.angles);
		if (v_forward * self.movedir < 0)
			return;
	}
	SetOff(other);
};

void() multiple_use =
{
	SetOff(activator);
};

void() trigger_multiple =
{
	InitTrigger();
	if (!self.wait)
		self.wait = 0.2;
	self.use = multiple_use;
	if (!(self.spawnflags & TRIGGER_NOTOUCH))
		self.touch = multiple_touch;
};

void() trigger_once =
{
	self.wait = -1;
	trigger_multiple();
};

/*
trigger_teleport: moves the player who touches it to the
info_teleport_destination whose targetname is its target. With a targetname of
its own it works only for a moment after it is fired.

The base has no damage, so a player standing at the destination isn't killed:
spawn_tdeath (client.qc) moves them to a spawn point.
*/
void(vector org) TeleportFlash =
{
	WriteByte(MSG_BROADCAST, SVC_TEMPENTITY);
	WriteByte(MSG_BROADCAST, TE_TELEPORT);
	WriteCoord(MSG_BROADCAST, org_x);
	WriteCoord(MSG_BROADCAST, org_y);
	WriteCoord(MSG_BROADCAST, org_z);
};

void() teleport_touch =
{
	local entity spot;

	if (other.classname != STR_PLAYER)
		return;
	if (self.targetname != "" && self.nextthink < time)
		return;

	activator = other;
	FireTargets();

	spot = find(world, targetname, self.target);
	if (spot == world)
	{
		dprint("trigger_teleport: no destination called ");
		dprint(self.target);
		dprint("\n");
		self.touch = SUB_Null;
		return;
	}

	TeleportFlash(other.origin);
	makevectors(spot.angles);
	TeleportFlash(spot.origin + v_forward * 32);
	spawn_tdeath(spot.origin, other);

	// out of the far side, with no steering back for a moment
	setorigin(other, spot.origin);
	other.angles = spot.angles;
	other.fixangle = TRUE;
	other.teleport_time = time + 0.7;
	other.flags = other.flags - (other.flags & FL_ONGROUND);
	other.velocity = v_forward * 300;
};

void() teleport_use =
{
	self.think = SUB_Null;
	self.nextthink = time + 0.2;
	// so that it takes a player who is standing still in it
	force_retouch = 2;
};

void() trigger_teleport =
{
	if (self.target == "")
	{
		objerror("trigger_teleport has no target");
		return;
	}

	InitTrigger();
	self.touch = teleport_touch;
	self.use = teleport_use;
};

/*
info_teleport_destination: its box reaches 8 units below its origin, and a
player's 24, so the player arrives 27 units up, just off the floor.
*/
void() info_teleport_destination =
{
	self.origin = self.origin + '0 0 27';
};
