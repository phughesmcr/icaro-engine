// Icaro's base game: what the map entities share, firing targets and moving
// brushes (GPL-2.0-or-later).
// Written for Icaro, but parts follow id Software's QuakeC (GPL-2.0-or-later,
// Copyright (C) 1996-1997 Id Software, Inc.), so this file stays on that
// licence (content/LICENSE.md).

/*
FireTargets: self has been set off by activator. After self.delay seconds it
shows its message to the player, removes every entity whose targetname is its
killtarget, then calls use on every entity whose targetname is its target.
*/
void() FireTargets;
void(entity pickup) UncountPickup; // run.qc

void() fire_later =
{
	activator = self.enemy;
	FireTargets();
	remove(self);
};

void(entity player, string text) ShowMessage =
{
	centerprint(player, text);
	sound(player, CHAN_VOICE, "misc/talk.wav", 1, ATTN_NORM);
};

void() FireTargets =
{
	local entity e, by, user, previous;

	if (self.delay > 0)
	{
		e = spawn();
		e.classname = "fire_later";
		e.enemy = activator;
		e.message = self.message;
		e.killtarget = self.killtarget;
		e.target = self.target;
		e.think = fire_later;
		e.nextthink = time + self.delay;
		return;
	}

	if (self.message != "" && activator.classname == STR_PLAYER)
		ShowMessage(activator, self.message);

	if (self.killtarget != "")
	{
		e = find(world, targetname, self.killtarget);
		while (e != world)
		{
			if (e.classname == "item_pickup")
				UncountPickup(e);
			remove(e);
			e = find(e, targetname, self.killtarget);
		}
	}

	if (self.target == "")
		return;

	user = self;
	previous = other;
	by = activator;
	e = find(world, targetname, user.target);
	while (e != world)
	{
		if (e.use)
		{
			self = e;
			other = user;
			activator = by;
			e.use();
		}
		e = find(e, targetname, user.target);
	}
	self = user;
	other = previous;
	activator = by;
};

/*
SetMoveDir: the way self's "angle" points, as a unit vector in movedir. -1 is
up and -2 is down, which the engine reads as '0 -1 0' and '0 -2 0'.
*/
void() SetMoveDir =
{
	if (self.angles == '0 -1 0')
		self.movedir = '0 0 1';
	else if (self.angles == '0 -2 0')
		self.movedir = '0 0 -1';
	else
	{
		makevectors(self.angles);
		self.movedir = v_forward;
	}
	self.angles = '0 0 0';
};

/*
InitMover: self is a solid brush that can move. The engine runs its think by
its own clock, ltime, which stops while something blocks it.
*/
void() InitMover =
{
	self.solid = SOLID_BSP;
	self.movetype = MOVETYPE_PUSH;
	self.noise = "";
	self.noise1 = "";
	setorigin(self, self.origin);
	setmodel(self, self.model);
};

/*
MoverSounds: self is heard when it sets off and when it stops. Neither sound
loops: a client that misses the packet with the second one, or a killtarget
that removes the brush on its way, would leave a loop playing for good. One
that turns back, or goes straight on at a corner, has not set off again.
*/
void() MoverSounds =
{
	precache_sound("movers/move.wav");
	precache_sound("movers/stop.wav");
	self.noise1 = "movers/move.wav";
	self.noise = "movers/stop.wav";
};

void() move_arrive =
{
	setorigin(self, self.move_end);
	self.velocity = '0 0 0';
	self.think = SUB_Null;
	self.move_done();
	// a train that goes straight on hasn't stopped
	if (self.think == move_arrive)
		return;
	self.moving = FALSE;
	if (self.noise != "")
		sound(self, CHAN_VOICE, self.noise, 1, ATTN_NORM);
};

/*
MoveTo: moves self to dest at a speed, then calls done. No move takes less than
0.1 s, so a short one pushes players along instead of jumping into them.
*/
void(vector dest, float units, void() done) MoveTo =
{
	local vector way;
	local float seconds;

	way = dest - self.origin;
	seconds = vlen(way) / units;
	if (seconds < 0.1)
		seconds = 0.1;
	self.velocity = way * (1 / seconds);
	self.move_end = dest;
	self.move_done = done;
	self.think = move_arrive;
	self.nextthink = self.ltime + seconds;
	if (!self.moving && self.noise1 != "")
		sound(self, CHAN_VOICE, self.noise1, 1, ATTN_NORM);
	self.moving = TRUE;
};
