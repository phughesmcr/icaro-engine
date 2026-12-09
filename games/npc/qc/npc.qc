// The NPC of the npc game (GPL-2.0-or-later, written for Icaro).
//
// icaro_npc walks and turns here, in QuakeC, ten times a second. The server's
// brain (server/npc_brain.ts), when it runs, only picks where it goes: it
// writes goalentity (and npc_use) and reads npc_arrived and npc_reached,
// which it clears. With no brain the NPC stands where it is.
//
//   goalentity   the place, the button or the player to walk to; world stops it
//   npc_use      press the button on arrival (the brain sets it with the goal)
//   npc_arrived  0, NPC_ARRIVED or NPC_GAVE_UP: set by the think, cleared by
//                the brain
//   npc_reached  the goal that npc_arrived is about
//
// The names it knows are entities: info_npc_place (netname is its name,
// message says what it is) and npc_button (a wall button anyone can walk into,
// and the NPC presses on arrival).

float MOVETYPE_STEP = 4;
float FL_MONSTER = 32;
float CHAN_VOICE = 2;
float ATTN_NORM = 1;

float NPC_ARRIVED = 1;
float NPC_GAVE_UP = 2;

// units walked per think (ten a second), and how near counts as there: a place
// or button within 28 horizontally, a player 60 (outside their own box)
float NPC_WALK = 14;
float NPC_STOP_PLACE = 28;
float NPC_STOP_PLAYER = 60;
// seconds without moving 24 units before it gives up
float NPC_TIMEOUT = 2.5;
// the degrees it may be off its heading and still walk
float NPC_FACING = 20;

.float npc_arrived;
.entity npc_reached;
.float npc_use;
.entity npc_lastgoal;
.entity npc_look;
.float npc_checktime;
.vector npc_checkpos;
.float npc_step;
.float npc_cooldown;

/*
npc_button: a button on a wall. A player walking into it, or the NPC arriving
with npc_use set, presses it: the cap sinks, and a tune plays.
*/
void() button_release =
{
	self.frame = 0;
};

void(entity btn) npc_press =
{
	if (time < btn.npc_cooldown)
		return;

	btn.npc_cooldown = time + 2;
	btn.frame = 1;
	btn.think = button_release;
	btn.nextthink = time + 0.5;
	sound(btn, CHAN_VOICE, "npc/tune.wav", 1, ATTN_NORM);
	bprint("The red button plays a tune\n");
};

void() button_touch =
{
	if (other.classname != STR_PLAYER)
		return;

	npc_press(self);
};

void() npc_button =
{
	precache_model("progs/button.mdl");
	precache_sound("npc/tune.wav");
	setmodel(self, "progs/button.mdl");
	setsize(self, '-20 -20 -20', '20 20 20');
	self.solid = SOLID_TRIGGER;
	self.movetype = MOVETYPE_NONE;
	self.touch = button_touch;
	if (!self.netname)
		self.netname = "Red button";
	if (!self.message)
		self.message = "a big red button on the wall; pressing it plays a tune";
};

/*
info_npc_place: a spot the NPC can be sent to by name. It has no body.
*/
void() info_npc_place =
{
	if (!self.netname)
		objerror("info_npc_place has no netname");

	self.solid = SOLID_NOT;
	self.movetype = MOVETYPE_NONE;
	setsize(self, '0 0 0', '0 0 0');
};

/*
The goal is done: tell the brain how it went, press the button if asked, and
stand. Facing the player it came to is what makes it look like talking.
*/
void(float state) npc_finish =
{
	local entity goal;

	goal = self.goalentity;
	self.npc_arrived = state;
	self.npc_reached = goal;
	if (state == NPC_ARRIVED)
	{
		if (self.npc_use && goal.classname == "npc_button")
			npc_press(goal);
		if (goal.classname == STR_PLAYER)
			self.npc_look = goal;
	}
	self.npc_use = FALSE;
	self.goalentity = world;
	self.npc_lastgoal = world;
	self.frame = 0;
};

void() npc_lookat =
{
	local entity who;

	who = self.npc_look;
	if (who == world)
		return;
	if (who.classname != STR_PLAYER)
	{
		self.npc_look = world;
		return;
	}
	self.ideal_yaw = vectoyaw(who.origin - self.origin);
	changeyaw();
};

void() npc_think =
{
	local entity goal;
	local vector delta, old;
	local float d, stop, diff;

	self.nextthink = time + 0.1;
	goal = self.goalentity;

	if (goal == world)
	{
		self.frame = 0;
		npc_lookat();
		return;
	}
	self.npc_look = world;

	// a new goal from the brain
	if (goal != self.npc_lastgoal)
	{
		self.npc_lastgoal = goal;
		self.npc_checktime = time + NPC_TIMEOUT;
		self.npc_checkpos = self.origin;
	}

	// a player who left, or a goal that was removed
	if (goal.classname == "")
	{
		npc_finish(NPC_GAVE_UP);
		return;
	}

	// arrival is checked before stepping, on the floor plane: without it the
	// NPC would shuffle around its goal for ever
	delta = goal.origin - self.origin;
	delta_z = 0;
	d = vlen(delta);
	if (goal.classname == STR_PLAYER)
		stop = NPC_STOP_PLAYER;
	else
		stop = NPC_STOP_PLACE;
	if (d <= stop)
	{
		npc_finish(NPC_ARRIVED);
		return;
	}

	// no progress for a while: it cannot get there
	if (time >= self.npc_checktime)
	{
		if (vlen(self.origin - self.npc_checkpos) < 24)
		{
			npc_finish(NPC_GAVE_UP);
			return;
		}
		self.npc_checkpos = self.origin;
		self.npc_checktime = time + NPC_TIMEOUT;
	}

	// turn toward the goal, and walk once it faces that way
	self.ideal_yaw = vectoyaw(delta);
	changeyaw();
	diff = self.ideal_yaw - self.angles_y;
	if (diff > 180)
		diff = diff - 360;
	if (diff < -180)
		diff = diff + 360;
	if (diff < 0)
		diff = 0 - diff;
	if (diff > NPC_FACING)
	{
		self.frame = 0;
		return;
	}

	old = self.origin;
	if (!walkmove(self.ideal_yaw, NPC_WALK))
		movetogoal(NPC_WALK);

	if (vlen(self.origin - old) > 1)
	{
		self.npc_step = self.npc_step + 1;
		if (self.npc_step > 4)
			self.npc_step = 1;
		self.frame = self.npc_step;
	}
	else
		self.frame = 0;
};

/*
icaro_npc: on the floor, a body of its own and a think that never stops.
netname and message (its persona, which the brain's prompt reads) have
defaults here.
*/
void() icaro_npc =
{
	precache_model("progs/npc.mdl");
	setmodel(self, "progs/npc.mdl");
	setsize(self, VEC_HULL_MIN, VEC_HULL_MAX);
	self.solid = SOLID_SLIDEBOX;
	self.movetype = MOVETYPE_STEP;
	self.flags = self.flags | FL_MONSTER;
	if (!self.netname)
		self.netname = "Grix";
	if (!self.message)
		self.message = "A gruff but friendly dwarf caretaker who lives in a small stone hall. You like the fountain, you distrust the armory's old door, and you love when someone presses the red button because it plays a tune. You speak in one or two short sentences.";
	self.view_ofs = VEC_VIEW_OFS;
	self.yaw_speed = 25;
	self.ideal_yaw = self.angles_y;
	self.origin_z = self.origin_z + 1;
	if (!droptofloor())
		dprint("icaro_npc is not on the floor\n");

	self.think = npc_think;
	self.nextthink = time + 0.1;
};
