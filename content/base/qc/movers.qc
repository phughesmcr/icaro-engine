// Icaro's base game: the brushes that move (GPL-2.0-or-later, written for
// Icaro).
//
// They take the keys and spawnflags of Quake's entities of the same names. The
// base has no damage, no keys to find and no sounds for them, so "health",
// "dmg", "sounds" and the gold and silver key flags do nothing: what would be
// shot is touched, a key door opens to anyone, and a mover that meets a player
// turns back without hurting them.

// .state: where a mover is between pos1, its rest, and pos2
float AT_REST = 0;
float GOING = 1;
float AWAY = 2;
float RETURNING = 3;

/*
func_door: slides by its size less "lip" along "angle", waits, and comes back.
Doors that touch each other work as one; owner is the same door for all of
them. A door without a targetname opens to a player who comes near, one with a
targetname only when it is fired.

owner only names the group and is never read, since a killtarget can remove that
door.
*/
float DOOR_START_OPEN = 1;
float DOOR_DONT_LINK = 4;
float DOOR_TOGGLE = 32;

void() door_close;

void() door_wait =
{
	self.state = AWAY;
	if (self.spawnflags & DOOR_TOGGLE)
		return;
	if (self.wait < 0)
		return;
	self.think = door_close;
	self.nextthink = self.ltime + self.wait;
};

void() door_closed =
{
	self.state = AT_REST;
};

void() door_close =
{
	if (self.state == AT_REST || self.state == RETURNING)
		return;
	self.state = RETURNING;
	MoveTo(self.pos1, self.speed, door_closed);
};

void() door_open =
{
	if (self.state == GOING)
		return;
	if (self.state == AWAY)
	{
		// somebody is still there: wait again
		door_wait();
		return;
	}
	self.state = GOING;
	MoveTo(self.pos2, self.speed, door_wait);
	FireTargets();
};

void() door_blocked =
{
	// it would never come back, so it waits for the player to move
	if (self.wait < 0)
		return;
	if (self.state == RETURNING)
		door_open();
	else
		door_close();
};

/*
All doors of a group open, or close if they are toggled and open. One event can
reach several doors of a group, which counts once.
*/
void(entity group) FireDoors =
{
	local entity door, user;
	local float closing;

	closing = FALSE;
	door = find(world, classname, "func_door");
	while (door != world)
	{
		if (door.owner == group)
		{
			if (door.fired_at == time)
				return;
			door.fired_at = time;
			// the message is for a door that hasn't opened yet
			door.message = "";
			if (door.spawnflags & DOOR_TOGGLE)
				if (door.state == GOING || door.state == AWAY)
					closing = TRUE;
		}
		door = find(door, classname, "func_door");
	}

	user = self;
	door = find(world, classname, "func_door");
	while (door != world)
	{
		if (door.owner == group)
		{
			self = door;
			if (closing)
				door_close();
			else
				door_open();
		}
		door = find(door, classname, "func_door");
	}
	self = user;
};

void() door_field_touch =
{
	if (other.classname != STR_PLAYER)
		return;
	if (time < self.quiet_until)
		return;
	self.quiet_until = time + 1;
	activator = other;
	FireDoors(self.owner);
};

void() door_touch =
{
	if (other.classname != STR_PLAYER)
		return;
	if (self.message == "" || time < self.quiet_until)
		return;
	self.quiet_until = time + 2;
	ShowMessage(other, self.message);
};

/*
Once every door has spawned, the first of each group finds the rest: the doors
whose boxes touch one already in it. They share a message, and a trigger around
them all opens them unless one has a targetname.
*/
void() door_link =
{
	local entity door, member, last, field;
	local vector low, high;
	local string text;
	local float remote;

	if (self.owner != world)
		return;

	low = self.mins;
	high = self.maxs;
	text = "";
	remote = FALSE;
	self.owner = self;
	self.goalentity = world;
	last = self;
	member = self;
	while (member != world)
	{
		if (member.message != "")
			text = member.message;
		if (member.targetname != "")
			remote = TRUE;
		if (member.mins_x < low_x) low_x = member.mins_x;
		if (member.mins_y < low_y) low_y = member.mins_y;
		if (member.mins_z < low_z) low_z = member.mins_z;
		if (member.maxs_x > high_x) high_x = member.maxs_x;
		if (member.maxs_y > high_y) high_y = member.maxs_y;
		if (member.maxs_z > high_z) high_z = member.maxs_z;

		door = world;
		if (!(self.spawnflags & DOOR_DONT_LINK))
			door = find(world, classname, "func_door");
		while (door != world)
		{
			if (door.owner == world && !(door.spawnflags & DOOR_DONT_LINK)
				&& door.mins_x <= member.maxs_x && door.maxs_x >= member.mins_x
				&& door.mins_y <= member.maxs_y && door.maxs_y >= member.mins_y
				&& door.mins_z <= member.maxs_z && door.maxs_z >= member.mins_z)
			{
				door.owner = self;
				door.goalentity = world;
				last.goalentity = door;
				last = door;
			}
			door = find(door, classname, "func_door");
		}
		member = member.goalentity;
	}

	member = self;
	while (member != world)
	{
		member.message = text;
		member = member.goalentity;
	}

	if (remote)
		return;
	field = spawn();
	field.classname = "door_field";
	field.owner = self;
	field.solid = SOLID_TRIGGER;
	field.touch = door_field_touch;
	setsize(field, low - '60 60 8', high + '60 60 8');
};

void() door_use =
{
	if (self.owner == world)
		door_link();
	FireDoors(self.owner);
};

void() func_door =
{
	SetMoveDir();
	InitMover();
	self.touch = door_touch;
	self.use = door_use;
	self.blocked = door_blocked;

	if (!self.speed)
		self.speed = 100;
	if (!self.wait)
		self.wait = 3;
	if (!self.lip)
		self.lip = 8;

	self.pos1 = self.origin;
	self.pos2 = self.origin
		+ self.movedir * (fabs(self.movedir * self.size) - self.lip);
	if (self.spawnflags & DOOR_START_OPEN)
	{
		// placed where it ends, so the light tool lights it shut
		self.pos1 = self.pos2;
		self.pos2 = self.origin;
		setorigin(self, self.pos1);
	}

	self.think = door_link;
	self.nextthink = self.ltime + 0.1;
};

/*
func_button: a player's touch pushes it in along "angle"; there it fires its
targets, shows its other texture, and comes back after "wait".
*/
void() button_ready =
{
	self.state = AT_REST;
};

void() button_return =
{
	self.state = RETURNING;
	self.frame = 0;
	MoveTo(self.pos1, self.speed, button_ready);
};

void() button_pressed =
{
	self.state = AWAY;
	self.frame = 1;
	if (self.wait >= 0)
	{
		self.think = button_return;
		self.nextthink = self.ltime + self.wait;
	}
	activator = self.enemy;
	FireTargets();
};

void(entity presser) PressButton =
{
	if (self.state == GOING || self.state == AWAY)
		return;
	self.enemy = presser;
	self.state = GOING;
	MoveTo(self.pos2, self.speed, button_pressed);
};

void() button_touch =
{
	if (other.classname == STR_PLAYER)
		PressButton(other);
};

void() button_use =
{
	PressButton(activator);
};

void() func_button =
{
	SetMoveDir();
	InitMover();
	self.touch = button_touch;
	self.use = button_use;

	if (!self.speed)
		self.speed = 40;
	if (!self.wait)
		self.wait = 1;
	if (!self.lip)
		self.lip = 4;

	self.pos1 = self.origin;
	self.pos2 = self.origin
		+ self.movedir * (fabs(self.movedir * self.size) - self.lip);
};

/*
func_plat: a lift, placed in the map at the top and waiting at the bottom. It
goes up when a player steps on, and down 3 s later, or 1 s after the last player
has left its middle. With a targetname it stays at the top until it is fired,
and is an ordinary lift from then on.
*/
float PLAT_LOW_TRIGGER = 1;

void() plat_at_bottom =
{
	self.state = AT_REST;
};

void() plat_lower =
{
	self.state = RETURNING;
	MoveTo(self.pos1, self.speed, plat_at_bottom);
};

void() plat_at_top =
{
	self.state = AWAY;
	self.think = plat_lower;
	self.nextthink = self.ltime + 3;
};

void() plat_raise =
{
	self.state = GOING;
	MoveTo(self.pos2, self.speed, plat_at_top);
};

void() plat_blocked =
{
	if (self.state == GOING)
		plat_lower();
	else
		plat_raise();
};

void() plat_middle_touch =
{
	if (other.classname != STR_PLAYER)
		return;

	self = self.enemy;
	// a killtarget removed the lift, and its edict may be something else now
	if (self.classname != "func_plat")
		return;
	if (self.state == AT_REST)
		plat_raise();
	else if (self.state == AWAY)
		self.nextthink = self.ltime + 1;
};

// the trigger over the middle of the plat, from the lowered top to the raised
void() plat_spawn_middle =
{
	local entity middle;
	local vector low, high;

	low = self.mins + '25 25 0';
	high = self.maxs - '25 25 0';
	if (self.size_x <= 50)
	{
		low_x = (self.mins_x + self.maxs_x) / 2;
		high_x = low_x + 1;
	}
	if (self.size_y <= 50)
	{
		low_y = (self.mins_y + self.maxs_y) / 2;
		high_y = low_y + 1;
	}
	low_z = self.maxs_z - (self.pos2_z - self.pos1_z);
	high_z = self.maxs_z + 8;
	if (self.spawnflags & PLAT_LOW_TRIGGER)
		high_z = low_z + 8;

	middle = spawn();
	middle.classname = "plat_middle";
	middle.enemy = self;
	middle.solid = SOLID_TRIGGER;
	middle.touch = plat_middle_touch;
	setsize(middle, low, high);
	setorigin(middle, self.pos2);
};

void() plat_first_use =
{
	self.use = SUB_Null;
	plat_spawn_middle();
	plat_lower();
};

void() func_plat =
{
	self.angles = '0 0 0';
	InitMover();
	self.blocked = plat_blocked;

	if (!self.speed)
		self.speed = 150;
	if (!self.height)
		self.height = self.size_z - 8;

	self.pos2 = self.origin;
	self.pos1 = self.origin;
	self.pos1_z = self.origin_z - self.height;

	if (self.targetname != "")
	{
		self.state = AWAY;
		self.use = plat_first_use;
		return;
	}
	setorigin(self, self.pos1);
	plat_spawn_middle();
};

/*
func_wall: a solid brush that stays put. Firing it swaps its texture for the
other one, as a pressed button's, and a killtarget removes it.
*/
void() wall_use =
{
	self.frame = 1 - self.frame;
};

void() func_wall =
{
	self.angles = '0 0 0';
	InitMover();
	self.use = wall_use;
};
