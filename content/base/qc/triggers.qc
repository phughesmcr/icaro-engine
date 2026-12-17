// Icaro's base game: entities placed by the maps
// (GPL-2.0-or-later).
// Written for Icaro, but parts follow id Software's QuakeC (GPL-2.0-or-later,
// Copyright (C) 1996-1997 Id Software, Inc.), so this file stays on that
// licence (content/LICENSE.md).

/*
info_player_start, info_player_coop, info_player_deathmatch: where players
enter the level. SelectSpawnPoint (client.qc) reads their origins and angles;
they need no code of their own.
*/
void() info_player_start = {};
void() info_player_coop = {};
void() info_player_deathmatch = {};

/*
light: for the map compiler, which has already lit the map with it. One with a
targetname goes on or off each time it is fired: the light tool gave it, and
every other light of that name, a style of their own from 32 up.
*/
float LIGHT_START_OFF = 1;
float LIGHT_SWITCHED = 32;

void() light_show =
{
	if (self.spawnflags & LIGHT_START_OFF)
		lightstyle(self.style, "a");
	else
		lightstyle(self.style, "m");
};

void() light_use =
{
	if (self.spawnflags & LIGHT_START_OFF)
		self.spawnflags = self.spawnflags - LIGHT_START_OFF;
	else
		self.spawnflags = self.spawnflags + LIGHT_START_OFF;
	light_show();
};

void() light =
{
	if (self.targetname == "" || self.style < LIGHT_SWITCHED)
	{
		remove(self);
		return;
	}
	self.use = light_use;
	light_show();
};

/*
ambient_water1, ambient_wind2: the sound of that name in sound/ambience/, heard
around the entity for the whole level. They are named as Quake names its
ambient_ entities, whose own sounds the base doesn't have.
*/
void(string loop) SpawnAmbient =
{
	precache_sound(loop);
	ambientsound(self.origin, loop, 0.5, ATTN_STATIC);
	remove(self);
};

void() ambient_water1 =
{
	SpawnAmbient("ambience/water1.wav");
};

void() ambient_wind2 =
{
	SpawnAmbient("ambience/wind2.wav");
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
the player's parms (SetChangeParms). It changes at once: results are for a trigger_finish.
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
trigger_relay: fires its targets when it is fired. Its own "delay", "message"
and "killtarget" are why a map has one.

With a delay it fires once a tic at most: of such relays that fire each other,
each would otherwise fire all of them again, and their number would double every
time. Without one it passes on every fire, which a trigger_counter may count.
*/
void() relay_use =
{
	if (self.delay > 0)
	{
		if (self.fired_tic == tic)
			return;
		self.fired_tic = tic;
		FireTargets();
		return;
	}

	// relays that fire each other stop here
	if (self.state)
		return;
	self.state = TRUE;
	FireTargets();
	self.state = FALSE;
};

void() trigger_relay =
{
	self.use = relay_use;
};

/*
trigger_counter: fires its targets when it has been fired "count" times, once,
and tells the player who fired it how many are left.
*/
float COUNTER_NOMESSAGE = 1;

void() counter_use =
{
	local float telling;

	// in QuakeC, = binds tighter than &&
	telling = (activator.classname == STR_PLAYER
		&& !(self.spawnflags & COUNTER_NOMESSAGE));
	self.count = self.count - 1;
	if (self.count > 0)
	{
		if (telling)
			centerprint2(activator, ftos(self.count), " to go");
		return;
	}
	if (telling && self.message == "")
		centerprint(activator, "That was the last one");
	SetOff(activator);
};

void() trigger_counter =
{
	if (!self.count)
		self.count = 2;
	self.wait = -1;
	self.use = counter_use;
};

/*
trigger_push: throws the player who touches it along "angle", at ten times its
"speed" in units a second, for as long as they are in it: wind, or a jump pad.
*/
float PUSH_ONCE = 1;

void() push_touch =
{
	if (other.classname != STR_PLAYER)
		return;

	other.velocity = self.movedir * (self.speed * 10);
	other.flags = other.flags - (other.flags & FL_ONGROUND);
	if (self.spawnflags & PUSH_ONCE)
	{
		// not removed yet: the engine is in the middle of its touch
		self.touch = SUB_Null;
		self.think = SUB_Remove;
		self.nextthink = time + 0.1;
	}
};

void() trigger_push =
{
	// first, so that an angle of 0 is east here, not none
	SetMoveDir();
	InitTrigger();
	if (!self.speed)
		self.speed = 1000;
	self.touch = push_touch;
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
