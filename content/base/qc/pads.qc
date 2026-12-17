// Icaro's base game: pads that players open a way with together
// (CC0-1.0 OR GPL-2.0-or-later, written for Icaro).

/*
func_pad: a brush to stand on. The pads with the same "target" work together:
once "count" players stand on them, on one or on several, they fire it, and keep
a func_door of that name open until too few are left. count is never more than
the players who are still on their way, so one who plays alone gets through;
-1 is all of them.

The first pad of a group does its work, and looks for the players 10 times a
second, since a touch is only for a player who moves. All of them keep whether
the group has fired, so a killtarget can remove any pad.
*/

// is the player standing on the pad? their middle has to be over it
float(entity player, entity pad) IsOnPad =
{
	local vector at;

	if (!(player.flags & FL_ONGROUND))
		return FALSE;
	at = player.origin;
	at_z = at_z + player.mins_z;
	return at_x > pad.absmin_x && at_x < pad.absmax_x
		&& at_y > pad.absmin_y && at_y < pad.absmax_y
		&& at_z > pad.absmax_z - 4 && at_z < pad.absmax_z + 4;
};

// how many stand on the pad, which shows its other texture while any do
float(entity pad) CountOnPad =
{
	local entity player;
	local float on;

	on = 0;
	player = find(world, classname, STR_PLAYER);
	while (player != world)
	{
		if (IsOnPad(player, pad))
		{
			on = on + 1;
			activator = player;
		}
		player = find(player, classname, STR_PLAYER);
	}
	if (on && !pad.frame)
		sound(pad, CHAN_VOICE, "movers/stop.wav", 1, ATTN_NORM);
	pad.frame = on > 0;
	return on;
};

// the players who haven't finished
float() CountPlaying =
{
	local entity player;
	local float playing;

	playing = 0;
	player = find(world, classname, STR_PLAYER);
	while (player != world)
	{
		if (player.run_state != RUN_DONE)
			playing = playing + 1;
		player = find(player, classname, STR_PLAYER);
	}
	return playing;
};

// tells the players on the pads of self's group how many are missing
void(float missing) TellWaiting =
{
	local entity player, pad;
	local string text;

	text = " more player needed";
	if (missing > 1)
		text = " more players needed";
	pad = find(world, classname, "func_pad");
	while (pad != world)
	{
		player = world;
		if (pad.target == self.target)
			player = find(world, classname, STR_PLAYER);
		while (player != world)
		{
			if (IsOnPad(player, pad))
				centerprint2(player, ftos(missing), text);
			player = find(player, classname, STR_PLAYER);
		}
		pad = find(pad, classname, "func_pad");
	}
};

// whether self's group has fired, and when it reaches its target
void(float fired) SetGroup =
{
	local entity pad;

	pad = find(world, classname, "func_pad");
	while (pad != world)
	{
		if (pad.target == self.target)
		{
			pad.state = fired;
			pad.fired_at = time + self.delay;
		}
		pad = find(pad, classname, "func_pad");
	}
};

// A door that is open starts its wait again; a toggled one would shut. One that
// met a player opens again, without firing its own target each time.
void() HoldDoors =
{
	local entity door, pad;

	pad = self;
	holding_doors = TRUE;
	door = find(world, targetname, pad.target);
	while (door != world)
	{
		if (door.classname == "func_door" && !(door.spawnflags & DOOR_TOGGLE))
		{
			self = door;
			door_use();
		}
		door = find(door, targetname, pad.target);
	}
	self = pad;
	holding_doors = FALSE;
};

void() pad_think =
{
	local entity pad;
	local float on, needed, playing;

	self.nextthink = self.ltime + 0.1;
	pad = find(world, classname, "func_pad");
	while (pad != self && pad.target != self.target)
		pad = find(pad, classname, "func_pad");
	if (pad != self)
		return;

	on = 0;
	while (pad != world)
	{
		if (pad.target == self.target)
			on = on + CountOnPad(pad);
		pad = find(pad, classname, "func_pad");
	}

	playing = CountPlaying();
	needed = self.count;
	if (needed < 0 || needed > playing)
		needed = playing;
	if (!on || on < needed)
	{
		SetGroup(AT_REST);
		if (on && time >= self.quiet_until)
		{
			self.quiet_until = time + 1;
			TellWaiting(needed - on);
		}
		return;
	}
	if (self.state == AT_REST)
	{
		SetGroup(AWAY);
		FireTargets();
	}
	else if (self.target != "" && time > self.fired_at + 0.1)
		HoldDoors();
};

void() func_pad =
{
	precache_sound("movers/stop.wav");
	InitMover();
	if (!self.count)
		self.count = 2;
	self.think = pad_think;
	self.nextthink = self.ltime + 0.1;
};
