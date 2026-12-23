// Icaro's base game: a run from the start of a map to its finish, with
// checkpoints, a clock, pickups and results (GPL-2.0-or-later, written for
// Icaro). None of these entities is Quake's, but info_intermission.

// .run_state: what the player's clock is doing
float RUN_NONE = 0;    // the map has no clock
float RUN_WAITING = 1; // in the start area
float RUN_GOING = 2;
float RUN_DONE = 3;

// What the HUD reads (content/base/csqc/defs.qc has the same numbers). 32 and
// up are free for the game; each is sent when it changes, so a clock is sent as
// the time it started.
float STAT_RUN_STATE = 32;
float STAT_RUN_CLOCK = 33;
float STAT_RUN_END = 34;
float STAT_PICKUPS = 35;
float STAT_PICKUPS_ALL = 36;
float STAT_RUN_TIMES = 40; // and 23 more, one for each player (40 to 63)

float RUN_PLAYERS = 24; // the most a room holds (ROOM_MAX_PLAYERS)
float run_times[24]; // each player's finishing time, or 0

float run_stats;    // the HUD's numbers are set up
float run_timed;    // the map has a clock
float run_first;    // somebody has finished
float run_end;      // when the results come, or 0: once everyone has finished
string run_next;    // the map after the results
float pickups_all;  // what every pickup of the map is worth, together

float RESULTS_LEAST = 3; // seconds before a button ends the results,
float RESULTS_MOST = 20; // and before they end by themselves

/*
RunStats: the map has something to show on the HUD. A map without sends nothing.
*/
void() RunStats =
{
	local float i;

	if (run_stats)
		return;
	run_stats = TRUE;
	clientstat(STAT_RUN_STATE, EV_FLOAT, run_state);
	clientstat(STAT_RUN_CLOCK, EV_FLOAT, run_clock);
	clientstat(STAT_PICKUPS, EV_FLOAT, frags);
	globalstat(STAT_RUN_END, EV_FLOAT, "run_end");
	globalstat(STAT_PICKUPS_ALL, EV_FLOAT, "pickups_all");
	for (i = 0; i < RUN_PLAYERS; i++)
		globalstat(STAT_RUN_TIMES + i, EV_FLOAT,
			strcat3("run_times[", ftos(i), "]"));
};

// the player's place in run_times: the engine's colormap is their slot, from 1
void(entity player, float seconds) SetRunTime =
{
	if (player.colormap >= 1 && player.colormap <= RUN_PLAYERS)
		run_times[player.colormap - 1] = seconds;
};

void(entity player, string samp) PlaySound =
{
	sound(player, CHAN_ITEM, samp, 1, ATTN_NORM);
};

/*
Checkpoints. Each trigger has a mark of its own, made when a player first
reaches it: a killtarget can remove the trigger, or the entity that it targets,
and the players who were there still have somewhere to come back to.
*/

// does the entity meet the box, as the engine asks before a touch?
float(entity thing, vector lo, vector hi) InBox =
{
	return lo_x <= thing.absmax_x && hi_x >= thing.absmin_x
		&& lo_y <= thing.absmax_y && hi_y >= thing.absmin_y
		&& lo_z <= thing.absmax_z && hi_z >= thing.absmin_z;
};

// does anything of that class, other than self, meet the box?
float(string kind, vector lo, vector hi) HasInBox =
{
	local entity thing;

	thing = find(world, classname, kind);
	while (thing != world)
	{
		if (thing != self && InBox(thing, lo, hi))
			return TRUE;
		thing = find(thing, classname, kind);
	}
	return FALSE;
};

// is self where a trigger_respawn would send them away again?
float() InHazard =
{
	return HasInBox("trigger_respawn", self.absmin, self.absmax);
};

/*
StandAt: moves self to org, if a player has room and a floor there and no
trigger_respawn. walkmove tries a step of no length, which fails in a wall, in
another player or over an edge. It also touches what is there, so the hazard is
looked for first, and again since the step can go down.
*/
float(vector org) StandAt =
{
	setorigin(self, org);
	if (InHazard())
		return FALSE;
	self.flags = self.flags | FL_ONGROUND;
	if (walkmove(0, 0))
		return !InHazard();
	self.flags = self.flags - (self.flags & FL_ONGROUND);
	return FALSE;
};

/*
StandNear: moves self to org, or near it when somebody is standing there: two
players who fall together come back side by side. FALSE leaves self at org.
*/
float(vector org) StandNear =
{
	local float i;
	local vector way, spot;

	if (StandAt(org))
		return TRUE;
	// walkmove also fails where a corner has no floor: a post to stand on
	setorigin(self, org);
	if (!HasInBox(STR_PLAYER, self.absmin, self.absmax))
		if (droptofloor())
			if (!InHazard())
				return TRUE;
	for (i = 0; i < 16; i++)
	{
		// eight ways round, then eight further out
		way_x = way_z = 0;
		way_y = i * 45;
		makevectors(way);
		spot = org + v_forward * 48;
		if (i >= 8)
			spot = org + v_forward * 96;
		traceline(org, spot, TRUE, self);
		// in QuakeC, && works out both its sides
		if (trace_fraction == 1)
			if (StandAt(spot))
				return TRUE;
	}
	setorigin(self, org);
	return FALSE;
};

/*
Respawn: self goes back to their last checkpoint, or to a spawn point. The clock
goes on, so a fall costs time, unless that spawn point is in a trigger_timer.
Where a checkpoint is too crowded to stand near, whoever is on it is moved to a
spawn point, as at a teleporter's destination, and their run goes on. A
checkpoint with no floor, or in a trigger_respawn, is no use to anybody: its
bridge may have been removed, or its "target" may be over a pit.
*/
float respawning; // a trigger_respawn met on the way doesn't start again

void() Respawn =
{
	respawning = TRUE;
	if (self.checkpoint == world)
		SpawnPlayer(SelectSpawnPoint());
	else
	{
		PlacePlayer(self.checkpoint);
		if (!StandNear(self.origin))
		{
			if (HasInBox(STR_PLAYER, self.absmin, self.absmax) && !InHazard())
				spawn_tdeath(self.origin, self);
			else
				SpawnPlayer(SelectSpawnPoint());
		}
	}
	respawning = FALSE;
};

/*
trigger_checkpoint: a player who touches it comes back here when they next fall
(trigger_respawn) or use kill: at the entity its "target" names, such as an
info_teleport_destination, else on the floor under the middle of the brush,
looking along its "angle". Where the middle is over a drop, it is where the
first player to stand in it stood. Nothing that moves is a floor to come back to.
*/

float(entity ground) Moves =
{
	return ground.classname == "func_train" || ground.classname == "func_plat"
		|| ground.classname == "func_door";
};

// makes self.enemy, unless other is where there is nowhere to come back to
void() MakeMark =
{
	local entity mark, spot;
	local vector org, facing, top;
	local float firm;

	facing = self.mangle;
	spot = world;
	if (self.target != "")
	{
		spot = find(world, targetname, self.target);
		if (spot == world)
		{
			dprint("trigger_checkpoint: nothing called ");
			dprint(self.target);
			dprint("\n");
			self.target = "";
		}
	}
	if (spot != world)
	{
		org = spot.origin;
		facing = spot.angles;
	}
	else
	{
		// down from other's height, wherever the brush itself ends
		firm = (other.flags & FL_ONGROUND && !Moves(other.groundentity));
		org = (self.absmin + self.absmax) * 0.5;
		org_z = other.origin_z;
		traceline(org, org - '0 0 64', TRUE, self);
		top = org + VEC_HULL_MAX;
		org_z = trace_endpos_z - VEC_HULL_MIN_z + 1;
		if (trace_startsolid || trace_fraction == 1 || Moves(trace_ent)
			|| HasInBox("trigger_respawn", org + VEC_HULL_MIN, top))
		{
			if (!firm)
				return;
			org = other.origin;
		}
	}

	mark = spawn();
	mark.classname = "checkpoint";
	mark.angles = facing;
	// the size of the trigger, for checkpoint_touch
	setsize(mark, self.absmin - org, self.absmax - org);
	setorigin(mark, org);
	self.enemy = mark;
};

void() checkpoint_touch =
{
	if (other.classname != STR_PLAYER)
		return;
	if (self.enemy == world)
		MakeMark();
	if (self.enemy == world || other.checkpoint == self.enemy)
		return;
	// in two at once: the first one, until they leave it
	if (other.checkpoint != world)
		if (InBox(other.checkpoint, other.absmin, other.absmax))
			return;

	other.checkpoint = self.enemy;
	centerprint(other, self.message);
	PlaySound(other, "misc/talk.wav");
};

void() trigger_checkpoint =
{
	self.mangle = self.angles;
	self.angles = '0 0 0';
	InitTrigger();
	if (self.message == "")
		self.message = "Checkpoint";
	self.touch = checkpoint_touch;
};

/*
trigger_respawn: sends the player who touches it back to their last checkpoint:
a pit, lava, or the world outside.
*/
void() respawn_touch =
{
	local entity trigger;

	if (other.classname != STR_PLAYER || respawning)
		return;

	if (self.message != "")
		centerprint(other, self.message);
	trigger = self;
	self = other;
	Respawn();
	TeleportFlash(self.origin);
	self = trigger;
};

void() trigger_respawn =
{
	InitTrigger();
	self.touch = respawn_touch;
};

/*
The clock. It starts when the player enters the map, or, in a map with a
trigger_timer, when they leave that. It stops at a trigger_finish.
*/
void() RunClock =
{
	RunStats();
	run_timed = TRUE;
};

void(entity player) ReturnPickups;

/*
trigger_timer: the start area. A player in it has their clock at 0, and one who
comes back to it begins again, from the start. Not one who was moved there to
make room for somebody (tdeath_touch), until they have left it.
*/
void() timer_touch =
{
	if (other.classname != STR_PLAYER || other.run_state == RUN_DONE)
		return;

	if (other.run_moved)
	{
		other.run_ready = time;
		return;
	}
	if (other.run_state != RUN_WAITING)
	{
		ReturnPickups(other);
		other.run_state = RUN_WAITING;
		other.run_clock = 0;
		other.checkpoint = world;
	}
	other.run_ready = time;
};

void() trigger_timer =
{
	InitTrigger();
	self.touch = timer_touch;
	RunClock();
};

/*
RunFrame: self is about to move. A player who is in the start area touches it
in every one of their moves.
*/
void() RunFrame =
{
	if (self.run_state == RUN_WAITING && time > self.run_ready + 0.1)
	{
		self.run_state = RUN_GOING;
		self.run_clock = self.run_ready;
	}
	if (self.run_moved && time > self.run_ready + 0.1)
		self.run_moved = FALSE;
};

/*
info_intermission: where the results are seen from, looking along "mangle". In a
map with none each player sees them from where they are.
*/
void() info_intermission = {};

/*
WatchResults: self, a player, stops and is no longer seen. ResultsFrame then has
their HUD draw the results.
*/
void() WatchResults =
{
	local entity camera;

	camera = find(world, classname, "info_intermission");
	if (camera != world)
	{
		self.origin = camera.origin;
		self.angles = camera.mangle;
	}
	else
	{
		self.origin = self.origin + self.view_ofs;
		self.angles = self.v_angle;
	}
	self.fixangle = TRUE;
	self.view_ofs = '0 0 0';
	self.velocity = '0 0 0';
	self.movetype = MOVETYPE_NONE;
	self.solid = SOLID_NOT;
	self.modelindex = 0;
	self.model = "";
	setorigin(self, self.origin);
};

/*
ResultsFrame: self would be about to move. SVC_INTERMISSION is sent from here,
since the engine drops what PutClientInServer writes to a player who joins.
*/
void() ResultsFrame =
{
	if (self.run_told)
		return;
	self.run_told = TRUE;
	msg_entity = self;
	WriteByte(MSG_ONE, SVC_INTERMISSION);
};

void() ShowResults =
{
	local entity controller;

	results_at = time;
	controller = self;
	self = find(world, classname, STR_PLAYER);
	while (self != world)
	{
		WatchResults();
		self = find(self, classname, STR_PLAYER);
	}
	self = controller;
};

/*
run_think: from the first finish on, waits for the others, then shows the
results, then goes to the next map.
*/
void() run_think =
{
	local entity player;
	local float running, pressed;

	self.nextthink = time + 0.1;
	running = pressed = FALSE;
	player = find(world, classname, STR_PLAYER);
	while (player != world)
	{
		if (player.run_state != RUN_DONE)
			running = TRUE;
		if (player.button0 || player.button2)
			pressed = TRUE;
		player = find(player, classname, STR_PLAYER);
	}

	if (!results_at)
	{
		if (!running || (run_end && time >= run_end))
			ShowResults();
		return;
	}
	if (time < results_at + RESULTS_LEAST)
		return;
	if (pressed || time >= results_at + RESULTS_MOST)
	{
		self.think = SUB_Null;
		changelevel(run_next);
	}
};

/*
bprint_time: says a time to everyone, as m:ss.cc.
*/
void(float seconds) bprint_time =
{
	local float minutes, part;

	seconds = floor(seconds * 100 + 0.5);
	minutes = floor(seconds / 6000);
	seconds = seconds - minutes * 6000;
	part = floor(seconds / 100);
	bprint(ftos(minutes));
	bprint(":");
	if (part < 10)
		bprint("0");
	bprint(ftos(part));
	part = seconds - part * 100;
	bprint(".");
	if (part < 10)
		bprint("0");
	bprint(ftos(part));
};

/*
trigger_finish: stops the clock of the player who touches it and fires its
targets. When everyone in the game has finished, or "wait" seconds after the
first, everybody sees the results, and then the server goes to "map", or plays
this one again.
*/
void() finish_touch =
{
	local entity controller;
	local float seconds;

	if (other.classname != STR_PLAYER || other.run_state != RUN_GOING)
		return;
	if (results_at)
		return;

	seconds = time - other.run_clock;
	if (seconds < 0.01)
		seconds = 0.01; // 0 is a player who hasn't finished
	other.run_state = RUN_DONE;
	other.run_clock = seconds;
	SetRunTime(other, seconds);
	PlaySound(other, "misc/talk.wav");
	bprint(other.netname);
	bprint(" finished in ");
	bprint_time(seconds);
	bprint("\n");

	if (!run_first)
	{
		// an entity of its own: a killtarget may remove this one
		run_first = TRUE;
		run_next = self.map;
		if (run_next == "")
			run_next = mapname;
		if (self.wait >= 0)
			run_end = time + self.wait;
		controller = spawn();
		controller.classname = "run";
		controller.think = run_think;
		controller.nextthink = time + 0.1;
	}

	activator = other;
	FireTargets();
};

void() trigger_finish =
{
	InitTrigger();
	if (!self.wait)
		self.wait = 30;
	self.touch = finish_touch;
	RunClock();
};

/*
item_pickup: something to collect, which turns in the air where the map has it
and adds its "count" to the player's score. With a "target", taking the last of
the pickups that share that target fires it.

Each is for the first who comes, or, with EACH, for every player once: one who
has it is no longer sent it.
*/
float PICKUP_EACH = 1;

float(entity player) PlayerBit =
{
	local float bit, slot;

	bit = 1;
	for (slot = 1; slot < player.colormap; slot++)
		bit = bit * 2;
	return bit;
};

float() pickup_shown =
{
	return !(self.taken & PlayerBit(other));
};

void() pickup_touch =
{
	local entity pickup;
	local float bit;

	if (other.classname != STR_PLAYER)
		return;
	bit = PlayerBit(other);
	if (self.taken & bit)
		return;

	self.taken = self.taken + bit;
	other.frags = other.frags + self.count;
	PlaySound(other, "items/pickup.wav");
	if (!(self.spawnflags & PICKUP_EACH))
	{
		// not removed yet: the engine is in the middle of its touch
		self.touch = SUB_Null;
		self.classname = "";
		self.modelindex = 0;
		self.model = "";
		self.think = SUB_Remove;
		self.nextthink = time + 0.1;
	}

	// the last one?
	if (self.target != "")
	{
		pickup = find(world, target, self.target);
		while (pickup != world)
		{
			if (pickup.classname == "item_pickup" && !(pickup.taken & bit))
				return;
			pickup = find(pickup, target, self.target);
		}
	}
	activator = other;
	FireTargets();
};

void() item_pickup =
{
	precache_model("progs/pickup.mdl");
	precache_sound("items/pickup.wav");
	if (!self.count)
		self.count = 1;
	RunStats();
	pickups_all = pickups_all + self.count;

	self.solid = SOLID_TRIGGER;
	self.movetype = MOVETYPE_NONE;
	setmodel(self, "progs/pickup.mdl");
	setsize(self, '-16 -16 -16', '16 16 16');
	setorigin(self, self.origin);
	self.touch = pickup_touch;
	if (self.spawnflags & PICKUP_EACH)
		self.customizeentityforclient = pickup_shown;
};

// a killtarget is about to remove a pickup: nobody can have it any more
void(entity pickup) UncountPickup =
{
	if (!pickup.taken)
		pickups_all = pickups_all - pickup.count;
};

/*
ReturnPickups: the player begins again, so what only they had taken is there for
them once more.
*/
void(entity player) ReturnPickups =
{
	local entity pickup;
	local float bit;

	bit = PlayerBit(player);
	pickup = find(world, classname, "item_pickup");
	while (pickup != world)
	{
		if (pickup.taken & bit)
		{
			pickup.taken = pickup.taken - bit;
			player.frags = player.frags - pickup.count;
		}
		pickup = find(pickup, classname, "item_pickup");
	}
};

/*
RunEnter: self, a player, has entered the level.
*/
void() RunEnter =
{
	self.checkpoint = world;
	self.run_moved = self.run_told = FALSE;
	self.run_state = RUN_NONE;
	self.run_clock = 0;
	SetRunTime(self, 0);
	if (run_timed)
	{
		self.run_state = RUN_GOING;
		self.run_clock = time;
	}

	if (results_at)
		WatchResults();
};

/*
RunLeave: self, a player, is leaving the game. The others no longer wait for
them, since they stop being a player.
*/
void() RunLeave =
{
	SetRunTime(self, 0);
	ReturnPickups(self);
	self.run_state = RUN_NONE;
};

/*
trigger_invite: opens the invite screen, with the room's link and its code, for
the player who walks in. Once: again when they have left it and come back.
*/
void() invite_touch =
{
	if (other.classname != STR_PLAYER || other.invited != world)
		return;
	other.invited = self;
	stuffcmd(other, "menu_invite\n");
};

// self is a player, at the start of their move
void() InviteFrame =
{
	if (self.invited == world)
		return;
	if (self.invited.classname == "trigger_invite")
		if (InBox(self, self.invited.absmin, self.invited.absmax))
			return;
	self.invited = world;
};

void() trigger_invite =
{
	InitTrigger();
	self.touch = invite_touch;
};
