// The companion (GPL-2.0-or-later, written for Icaro; the rest of this game's
// QuakeC is LibreQuake's, qc/lq/). Grix joins the first player to enter a map
// and follows the nearest one, walking the way the engine's walk graph says
// (nav_next, src/core/server/sv_nav.ts) ten times a second. He fights what he
// can see (comp_fight): the axe up close, LibreQuake's shotgun further out,
// through its T_Damage, so the monsters he hurts turn on him. No model: that
// is the next phase of docs/design/ai-npc.md.
//
// The engine plans and QuakeC walks, as FTEQW's route_calculate has it
// (engine/server/sv_move.c): nav_next gives the next point on the path from
// him to the leader, and walkmove takes a step toward it. He steps up stairs,
// drops off ledges and swims, along the links the graph has; jumps, plats and
// teleporters are denied, and key doors are never used. When he is lost or far
// behind and nobody can see him, he reappears behind the leader (nav_spot).

// LibreQuake's defs.qc leaves out this one of id's builtins
void() changeyaw = #49;

// Builtins the engine binds by name (src/core/server/pr_cmds.ts)
vector(entity e, vector dest, float deny) nav_next = #0:nav_next;
vector(entity e, float mind, float maxd) nav_spot = #0:nav_spot;

// NAV_LINK_* (src/core/nav.ts) he may not take: plat 4, teleport 8,
// slime 32, water 64, swim 128, exit 256, jump 512
float COMP_DENY = 796;

float COMP_WALK = 24;		// units per think (ten a second)
float COMP_STAND = 128;		// he stops this near the leader (on the floor plane)
float COMP_RESUME = 192;	// and starts again when farther than this
float COMP_LEVEL = 48;		// the leader counts as on his level within this height
float COMP_FAR = 1024;		// farther than this (3D) he is left behind
float COMP_LOST = 3;		// seconds without a path or progress before he is lost
float COMP_STUCK = 2;		// seconds without moving 24 units before he sidesteps
float COMP_FACING = 40;		// degrees off his heading at which he turns before walking
float COMP_SIGHT = 1000;	// he fights a monster this near that he can see
float COMP_LEASH = 300;		// and only while he is this near the leader (and within two
				// storeys' height of him, so a floor away does not count)
float COMP_MELEE = 72;		// axe range
float COMP_REVIVE = 15;		// seconds from his death to his return
float COMP_FOLLOW = 0;		// comp_mode: after the leader,
float COMP_HOLD = 1;		// standing at comp_post, fighting from there,
float COMP_GOTO = 2;		// walking to comp_post, then holding it
float COMP_O_FOLLOW = 1;	// comp_order, written by the server (server/npc_companion.ts)
float COMP_O_HOLD = 2;
float COMP_O_GOTO = 3;
float COMP_O_ATTACK = 4;
float COMP_SWIM = 160;		// units a second when he swims
float COMP_ARRIVE = 48;		// he has arrived this near (on the floor plane) the place he was sent to
float COMP_GOTO_TIME = 90;	// seconds he tries to get anywhere before he gives up
float COMP_ATTACK_TIME = 120;	// and to get to a monster he was told to kill
float COMP_ATTACK_RANGE = 700;	// he fires at the monster he was told to kill from this far
float COMP_DROP = 18;		// a waypoint this far below, out of walkmove's reach, is a drop

.float comp_bark_id;	// his waiting canned line (COMP_BARK_*)
.float comp_voiced;	// the server says his barks while time is before this
.float comp_mode;		// COMP_FOLLOW, COMP_HOLD or COMP_GOTO
.vector comp_post;		// where he holds, or is going
.entity comp_leaderent;		// the player he follows, or world for the nearest
.entity comp_enemy;		// the monster he was told to kill, or world
.entity comp_goalent;		// what he was sent to, to say what he reached
.float comp_gotostart;
.float comp_order;		// what the server asks (COMP_O_*), taken at his next think
.entity comp_orderent;		// and of what
.vector comp_orderpos;		// and where
.float npc_arrived;		// 1 he arrived, 2 he gave up: server/npc_brain.ts reads it and clears it
.entity npc_reached;		// at, or on the way to, what
.float comp_moving;
.float comp_rise;		// swimming up to a waypoint: straight up first, to a little above it
.float comp_step;
.float comp_lost;		// seconds since he last had a path and made progress
.float comp_checktime;
.vector comp_checkpos;
.float comp_side;		// which way he sidesteps when blocked
.float comp_blocked;
.float comp_dead;
.float comp_next;		// when he may next fire or swing
.float comp_animend;		// the attack frames play until then
.float comp_afr;		// first frame of the attack he is playing
.float comp_revive;		// when he returns, while dead
.float comp_hurt;		// he has barked about his health since last at full

// His own errands (server/npc_initiative.ts). The server writes these with an
// order; a player's order writes comp_errand and comp_flags 0.
float COMP_GIVE = 3;		// comp_mode: taking what he carries to a player
float COMP_O_GIVE = 5;		// comp_order, with the player in comp_orderent
float COMP_F_HUSH = 1;		// going: fight only what is on him
float COMP_F_EXACT = 8;		// going: stop on the spot itself, as for cover
float COMP_F_PACE = 2;		// going: wait for the player when they fall behind
float COMP_F_TAKE = 4;		// on arrival, pick comp_goalent up
float COMP_NEAR = 20;		// arrived, where the exact spot matters: out of sight
float COMP_PACE_WAIT = 350;	// that far behind he waits
float COMP_PACE_GO = 220;	// and this near he goes on
float COMP_TAKE_REACH = 128;	// how near an item must be to pick it up
float COMP_HAND_REACH = 96;	// and a player to be handed it
float COMP_CARRY_TIME = 60;	// he sets down what nobody has had by then
.float comp_errand;		// this order is his own: it ends in comp_done, and by comp_until
.float comp_flags;		// COMP_F_*
.float comp_until;		// an errand is over by then, whoever asked for it gone or not
.vector comp_facepos;	// what he watches while he holds, or '0 0 0'
.float comp_done;		// 1 the errand is done, 2 not: the server reads and clears it
.float comp_nocatch;		// not brought back by nav_spot before then: he is on his way back
.entity comp_carry;		// the item he carries for a player
.float comp_carrytime;
.string comp_model;		// on a carried item: its model, and where it lay
.vector comp_home;
.float comp_weapon;		// 2 once he has taken a super shotgun

#ifdef COMPANION_STATS
// What check/e1m1.js reads, compiled only with -DCOMPANION_STATS: seconds he has
// stood still while the nearest player was beyond COMP_RESUME, the longest such
// stretch, and how often he was brought back by nav_spot. It judges positions
// only, not why he stood.
.vector comp_statpos;
.float comp_still;
.float comp_still_max;
.float comp_teleports;
.float comp_kills;		// monsters his own attacks killed
.float comp_deaths;
.float comp_revives;
.float comp_friendly;		// hits between a player and him that were turned away
.float comp_probe_req;		// set by the check: try every kind of friendly fire
.float comp_probe_ok;		// 1 when none of them cost anyone health
.float comp_probe_blocked;	// how many T_Damage turned away
.float comp_kill_req;		// set by the check: he dies, to see him come back
#endif

float companion_spawned;
entity companion;

/*
A canned line. While server/npc_tactics.ts claims them (comp_voiced) it words
and says them, under one budget with all else he says, and clears the field;
of two in one think the higher number is said. Where no server code runs (a
browser-hosted or single-player game) the claim never comes, and he prints
them here, at most one every COMP_BARK seconds. No model either way: a fight
never waits on one.
*/
float COMP_BARK = 8;		// seconds between two barks printed here
float COMP_BARK_KILL = 1;
float COMP_BARK_BACK = 2;
float COMP_BARK_HURT = 3;
float comp_bark_time;
float comp_bark_n;		// kills, to take turns between three lines

void(string line) comp_print =
{
	if (time < comp_bark_time)
		return;
	comp_bark_time = time + COMP_BARK;
	bprint(PRINT_CHAT, "Grix: ");
	bprint(PRINT_CHAT, line);
	bprint(PRINT_CHAT, "\n");
};

void(float id) comp_bark =
{
	if (id == COMP_BARK_KILL)
	{
		comp_bark_n = comp_bark_n + 1;
		if (comp_bark_n > 3)
			comp_bark_n = 1;
	}
	if (time < self.comp_voiced)
	{
		if (id > self.comp_bark_id)
			self.comp_bark_id = id;
		return;
	}
	if (id == COMP_BARK_HURT)
		comp_print("I'm hurt!");
	else if (id == COMP_BARK_BACK)
		comp_print("I'm back.");
	else if (comp_bark_n == 1)
		comp_print("Got one!");
	else if (comp_bark_n == 2)
		comp_print("That's one less.");
	else
		comp_print("Next!");
};

/*
Picks up an item for a player: it is out of the world while he carries it. A
super shotgun he takes for himself, and it stays for the players, as weapons do
in co-op. Items are LibreQuake's own and untouched: handing over (comp_give)
runs the item's own touch.
*/
float(entity it) comp_take =
{
	local vector delta;

	if (it == world || it.solid != SOLID_TRIGGER || self.comp_carry != world)
		return FALSE;
	delta = it.origin - self.origin;
	if (vlen(delta) > COMP_TAKE_REACH || !visible(it))
		return FALSE;
	sound(self, CHAN_ITEM, "weapons/pkup.wav", 1, ATTN_NORM);
	if (it.classname == "weapon_supershotgun")
	{
		self.comp_weapon = 2;
		return TRUE;
	}
	it.comp_model = it.model;
	it.comp_home = it.origin;
	it.model = string_null;
	it.solid = SOLID_NOT;
	self.comp_carry = it;
	self.comp_carrytime = time;
	return TRUE;
};

/*
Sets down what he carries at `where`, to be picked up as any item.
*/
void(vector where) comp_drop =
{
	local entity it;

	it = self.comp_carry;
	if (it == world)
		return;
	self.comp_carry = world;
	it.model = it.comp_model;
	it.solid = SOLID_TRIGGER;
	setorigin(it, where);
};

/*
Hands what he carries to `p`, as if they had walked onto it: the item's own
touch gives it. One they have no use for stays at their feet; a key, which
co-op leaves for the others, goes back where it lay.
*/
void(entity p) comp_give =
{
	local entity it, oldself, oldother;

	it = self.comp_carry;
	if (it == world || p.health <= 0)
		return;
	comp_drop(p.origin);
	oldself = self;
	oldother = other;
	other = p;
	self = it;
	if (self.touch != SUB_Null)
		self.touch();
	self = oldself;
	other = oldother;
	if (it.solid == SOLID_TRIGGER && (it.classname == "item_key1" || it.classname == "item_key2"))
		setorigin(it, it.comp_home);
};

/*
The player nearest to him, or world when there is none.
*/
entity() comp_leader =
{
	local entity p, best;
	local float d, bestd;

	if (self.comp_leaderent != world && self.comp_leaderent.classname == "player" && self.comp_leaderent.health > 0)
		return self.comp_leaderent;
	best = world;
	bestd = 99999;
	p = find(world, classname, "player");
	while (p != world)
	{
		if (p.health > 0)
		{
			d = vlen(p.origin - self.origin);
			if (d < bestd)
			{
				bestd = d;
				best = p;
			}
		}
		p = find(p, classname, "player");
	}
	return best;
};

/*
Whether any player has a clear line to his origin.
*/
float() comp_seen =
{
	local entity p;

	p = find(world, classname, "player");
	while (p != world)
	{
		traceline(p.origin + p.view_ofs, self.origin, TRUE, p);
		if (trace_fraction == 1)
			return TRUE;
		p = find(p, classname, "player");
	}
	return FALSE;
};

/*
Behind the leader, where nobody sees him arrive.
*/
/*
Whether his origin is in water or slime. (A monster's waterlevel is only ever
set to 1 by the engine, as in id's SV_CheckWaterTransition, and is -1 out of
water, so it is no use here.)
*/
float(vector where) comp_wet =
{
	local float c;

	c = pointcontents(where);
	return c == CONTENT_WATER || c == CONTENT_SLIME;
};

float() comp_inwater =
{
	return comp_wet(self.origin);
};

/*
Stop swimming: he hovers where he is while in water, and drops back to walking
out of it.
*/
void() comp_unswim =
{
	if (self.movetype != MOVETYPE_FLY)
		return;
	self.velocity = '0 0 0';
	if (!comp_inwater())
		self.movetype = MOVETYPE_STEP;
};

/*
Walking again: whatever he was doing in the water is over.
*/
void() comp_land =
{
	if (self.movetype != MOVETYPE_FLY)
		return;
	self.velocity = '0 0 0';
	self.movetype = MOVETYPE_STEP;
	self.comp_rise = FALSE;
};

void(entity leader) comp_catchup =
{
	local vector spot;

	spot = nav_spot(leader, 160, 480);
	if (spot == '0 0 0')
		return;
	setorigin(self, spot);
	self.velocity = '0 0 0';
	self.movetype = MOVETYPE_STEP;
#ifdef COMPANION_STATS
	self.comp_teleports = self.comp_teleports + 1;
#endif
	self.comp_lost = 0;
	self.comp_checktime = time + COMP_STUCK;
	self.comp_checkpos = self.origin;
};

/*
A step toward `where` on the floor plane: straight, then to either side of it
(the sidestep that last worked first), so a post or a door frame does not stop
him.
*/
float(vector where) comp_walk =
{
	local float yaw, a;

	yaw = vectoyaw(where - self.origin);
	self.ideal_yaw = yaw;
	if (walkmove(yaw, COMP_WALK))
		return TRUE;
	a = 45;
	while (a <= 135)
	{
		if (walkmove(yaw + a * self.comp_side, COMP_WALK))
			return TRUE;
		if (walkmove(yaw - a * self.comp_side, COMP_WALK))
		{
			self.comp_side = 0 - self.comp_side;
			return TRUE;
		}
		a = a + 45;
	}
	return FALSE;
};

#ifdef COMPANION_STATS
/*
Every kind of hit between a player and him: a direct one each way and a blast
each way. None may cost either of them health (the player's god mode is
dropped for the test).
*/
void(entity p) comp_probe =
{
	local float ph, gh, blocked, pf;

	self.comp_probe_req = FALSE;
	ph = p.health;
	gh = self.health;
	pf = p.flags;
	blocked = friendly_blocked;
	p.flags = p.flags - (p.flags & FL_GODMODE);
	T_Damage(p, self, self, 10);
	T_Damage(self, p, p, 10);
	T_RadiusDamage(self, self, 100, self, "");
	T_RadiusDamage(p, p, 100, p, "");
	p.flags = pf;
	self.comp_probe_blocked = friendly_blocked - blocked;
	self.comp_probe_ok = (p.health == ph && self.health == gh);
};
#endif

/*
The nearest monster he can see within `reach`, or world.
*/
entity(float reach) comp_find_target =
{
	local entity head, best;
	local float d, bestd;

	best = world;
	bestd = reach + 1;
	head = findradius(self.origin, reach);
	while (head != world)
	{
		if ((head.flags & FL_MONSTER) && !(head.flags & FL_COMPANION) && head.health > 0 && head.takedamage)
		{
			d = vlen(head.origin - self.origin);
			if (d < bestd && visible(head))
			{
				bestd = d;
				best = head;
			}
		}
		head = head.chain;
	}
	return best;
};

/*
Turn to the target and, once facing it, swing the axe (within COMP_MELEE) or
fire LibreQuake's shotgun. The damage is LibreQuake's own: W_FireAxe and
FireBullets call T_Damage, so what he hits turns on him.
*/
void(entity t) comp_fight =
{
	local vector dir, org;
	local float d, diff;

	org = t.origin + (t.mins + t.maxs) * 0.5;
	dir = org - (self.origin + '0 0 22');
	d = vlen(dir);
	dir = normalize(dir);

	self.comp_moving = FALSE;
	self.comp_lost = 0;
	self.comp_checktime = time + COMP_STUCK;
	self.comp_checkpos = self.origin;
	self.ideal_yaw = vectoyaw(dir);
	changeyaw();

	if (time < self.comp_animend)
		self.frame = self.comp_afr + 5 - floor((self.comp_animend - time) * 10);
	else
		self.frame = 12;

	diff = self.ideal_yaw - self.angles_y;
	if (diff > 180)
		diff = diff - 360;
	if (diff < -180)
		diff = diff + 360;
	if (diff < 0)
		diff = 0 - diff;
	if (diff > 15 || time < self.comp_next)
		return;

	self.v_angle = self.angles;
	if (d > COMP_MELEE && d < 450 && self.comp_weapon == 2)
	{
		sound(self, CHAN_WEAPON, "weapons/shotgn2.wav", 1, ATTN_NORM);
		FireBullets(14, dir, '0.14 0.08 0', "supershotgun");
		self.comp_next = time + 0.9;
		self.comp_afr = 113;
	}
	else if (d <= COMP_MELEE)
	{
		sound(self, CHAN_WEAPON, "weapons/ax1.wav", 1, ATTN_NORM);
		W_FireAxe();
		self.comp_next = time + 0.5;
		self.comp_afr = 119;
	}
	else
	{
		sound(self, CHAN_WEAPON, "weapons/guncock.wav", 1, ATTN_NORM);
		FireBullets(6, dir, '0.04 0.04 0', "shotgun");
		self.comp_next = time + 1;
		self.comp_afr = 113;
	}
	self.comp_animend = time + 0.5;
	if (t.health <= 0)
	{
#ifdef COMPANION_STATS
		self.comp_kills = self.comp_kills + 1;
#endif
		comp_bark(COMP_BARK_KILL);
	}
};

/*
One step along the way to `dest`: the next waypoint of the graph, then a walk,
a drop off a ledge, or a swim.
*/
void(vector dest) comp_go =
{
	local vector wp, delta, old;
	local float diff, walked, swimming;

	// the next point of the way
	wp = nav_next(self, dest, COMP_DENY);
	if (wp == '0 0 0')
	{
		self.comp_lost = self.comp_lost + 0.1;
		wp = dest;
	}
	delta = wp - self.origin;
	self.ideal_yaw = vectoyaw(delta);
	changeyaw();

	// in water with the leader far below him, he dives for him: the graph's
	// way into a pool is a drop from the bank, whose node is above
	if (comp_inwater() && wp_z > self.origin_z + COMP_DROP && dest_z < self.origin_z - 48)
		wp = dest;

	// in water that is over his head, or with his feet off the floor, or with
	// a way up out of it, he swims straight at the waypoint; and he keeps on
	// to a waypoint above him until he is there
	swimming = FALSE;
	if (comp_inwater())
	{
		if (!(self.flags & FL_ONGROUND) || wp_z > self.origin_z + COMP_DROP)
			swimming = TRUE;
		else if (comp_wet(self.origin + '0 0 30'))
			swimming = TRUE;
	}
	else if (self.movetype == MOVETYPE_FLY && wp_z > self.origin_z - 16)
		swimming = TRUE;
	if (swimming)
	{
		self.movetype = MOVETYPE_FLY;
		self.flags = self.flags - (self.flags & FL_ONGROUND);
		if (wp_z > self.origin_z + COMP_DROP)
			self.comp_rise = TRUE;
		if (self.comp_rise && self.origin_z >= wp_z + 12)
			self.comp_rise = FALSE;
		if (self.comp_rise)
		{
			// up out of the water: straight up to a little above the
			// waypoint, then across to it, as the way from node to node cuts
			// the corner of the shaft's wall
			self.velocity = '0 0 1' * COMP_SWIM;
		}
		else if (wp_z < self.origin_z - COMP_DROP && vlen(wp - self.origin - ('0 0 1' * (wp_z - self.origin_z))) > 8)
		{
			// down to a waypoint below: across to it first (slowing as he
			// gets there, so he does not overshoot), then down
			delta = wp - self.origin;
			delta_z = 0;
			diff = vlen(delta) * 8;
			if (diff > COMP_SWIM)
				diff = COMP_SWIM;
			self.velocity = normalize(delta) * diff;
		}
		else
			self.velocity = normalize(wp - self.origin) * COMP_SWIM;
		walked = TRUE;
	}
	else
	{
		comp_land();
		diff = self.ideal_yaw - self.angles_y;
		if (diff > 180)
			diff = diff - 360;
		if (diff < -180)
			diff = diff + 360;
		if (diff < 0)
			diff = 0 - diff;
		if (diff > COMP_FACING)
		{
			self.frame = 0;
			return;
		}
		if (wp_z < self.origin_z - COMP_DROP)
		{
			// a drop: straight at it (a sidestep would only take him along the
			// ledge), and walkmove will not step off, so he goes off it
			walked = walkmove(self.ideal_yaw, COMP_WALK);
			if (!walked)
			{
				self.flags = self.flags - (self.flags & FL_ONGROUND);
				delta_z = 0;
				self.velocity = normalize(delta) * 160 + '0 0 40';
				walked = TRUE;
			}
		}
		else
			walked = comp_walk(wp);
	}

	// no progress for a while: lost
	if (time >= self.comp_checktime)
	{
		if (vlen(self.origin - self.comp_checkpos) < 24)
			self.comp_lost = self.comp_lost + COMP_STUCK;
		else
			self.comp_lost = 0;
		self.comp_checkpos = self.origin;
		self.comp_checktime = time + COMP_STUCK;
	}

	if (walked)
	{
		self.comp_step = self.comp_step + 1;
		if (self.comp_step > 5)
			self.comp_step = 0;
		self.frame = 6 + self.comp_step;	// player.mdl: 6 to 11 run with the axe
	}
	else
		self.frame = 0;
};


/*
An order the server wrote (comp_order and the fields with it), taken now.
*/
void() comp_obey =
{
	local float o;

	o = self.comp_order;
	self.comp_order = 0;
	self.comp_lost = 0;
	self.comp_checktime = time + COMP_STUCK;
	self.comp_checkpos = self.origin;
	if (o == COMP_O_FOLLOW)
	{
		self.comp_mode = COMP_FOLLOW;
		self.comp_enemy = world;
		self.comp_leaderent = world;
		if (self.comp_orderent != world && self.comp_orderent.classname == "player")
			self.comp_leaderent = self.comp_orderent;
	}
	else if (o == COMP_O_HOLD)
	{
		self.comp_mode = COMP_HOLD;
		self.comp_enemy = world;
		self.comp_post = self.origin;
	}
	else if (o == COMP_O_GOTO)
	{
		self.comp_mode = COMP_GOTO;
		self.comp_enemy = world;
		self.comp_post = self.comp_orderpos;
		self.comp_goalent = self.comp_orderent;
		self.comp_gotostart = time;
		self.comp_moving = TRUE;
	}
	else if (o == COMP_O_GIVE)
	{
		self.comp_mode = COMP_GIVE;
		self.comp_enemy = world;
		self.comp_goalent = self.comp_orderent;
		self.comp_gotostart = time;
	}
	else if (o == COMP_O_ATTACK)
	{
		self.comp_enemy = self.comp_orderent;
		self.comp_gotostart = time;
	}
};

/*
Tell the server how an order ended: 1 he is there, 2 he gave up. His own
errands are reported apart: the brain asks the model about a player's.
*/
void(float state, entity what) comp_report =
{
	if (self.comp_errand)
		self.comp_done = state;
	else
		self.npc_arrived = state;
	self.npc_reached = what;
};

/*
Back to following: an errand is over.
*/
void() comp_free =
{
	self.comp_mode = COMP_FOLLOW;
	self.comp_errand = FALSE;
	self.comp_flags = 0;
	self.comp_facepos = '0 0 0';
	self.comp_enemy = world;
	self.comp_lost = 0;
};

/*
A button he was sent to is pressed, as if a player touched it.
*/
void(entity b) comp_press =
{
	local entity oldself;

	if (b == world || b.classname != "func_button" || b.touch == SUB_Null)
		return;
	oldself = self;
	other = oldself;
	self = b;
	self.touch();
	self = oldself;
};

/*
He stands, facing `where`.
*/
void(vector where) comp_stand =
{
	local vector delta;

	comp_unswim();
	delta = where - self.origin;
	delta_z = 0;
	self.frame = 0;
	self.comp_lost = 0;
	if (vlen(delta) > 8)
	{
		self.ideal_yaw = vectoyaw(delta);
		changeyaw();
	}
	self.comp_checktime = time + COMP_STUCK;
	self.comp_checkpos = self.origin;
};

void() comp_think =
{
	local entity leader, target;
	local vector delta;
	local float dxy, dz, d;

	self.nextthink = time + 0.1;
	if (self.health < 50 && !self.comp_hurt)
	{
		self.comp_hurt = TRUE;
		comp_bark(COMP_BARK_HURT);
	}
	if (self.health >= 100)
		self.comp_hurt = FALSE;
	if (self.comp_order)
		comp_obey();
	leader = comp_leader();
	if (leader == world)
	{
		self.frame = 0;
		return;
	}
	// no errand outlives its time, whether the server still runs or not
	if (self.comp_errand && time > self.comp_until && !self.comp_order)
	{
		comp_report(2, self.comp_goalent);
		comp_free();
	}
	if (self.comp_carry != world && time - self.comp_carrytime > COMP_CARRY_TIME)
		comp_drop(self.origin);

	delta = leader.origin - self.origin;
	dz = delta_z;
	if (dz < 0)
		dz = 0 - dz;
	delta_z = 0;
	dxy = vlen(delta);

#ifdef COMPANION_STATS
	if (vlen(self.origin - self.comp_statpos) < 1 && dxy > COMP_RESUME + 32 && self.comp_mode == COMP_FOLLOW)
		self.comp_still = self.comp_still + 0.1;
	else
		self.comp_still = 0;
	self.comp_statpos = self.origin;
	if (self.comp_still > self.comp_still_max)
		self.comp_still_max = self.comp_still;
	self.comp_friendly = friendly_blocked;
	if (self.comp_probe_req)
		comp_probe(leader);
	if (self.comp_kill_req)
	{
		self.comp_kill_req = FALSE;
		T_Damage(self, self, self, 500);
		return;
	}
#endif

	// the monster he was told to kill: he fires from where he can see it,
	// else he goes to it, however far the leader
	if (self.comp_enemy != world)
	{
		if (self.comp_enemy.health <= 0 || !self.comp_enemy.takedamage)
		{
			comp_report(1, self.comp_enemy);
			self.comp_enemy = world;
		}
		else if (time - self.comp_gotostart > COMP_ATTACK_TIME || self.comp_lost >= COMP_LOST)
		{
			comp_report(2, self.comp_enemy);
			self.comp_enemy = world;
			self.comp_lost = 0;
		}
		else
		{
			if (visible(self.comp_enemy) && vlen(self.comp_enemy.origin - self.origin) < COMP_ATTACK_RANGE)
			{
				comp_unswim();
				comp_fight(self.comp_enemy);
			}
			else
				comp_go(self.comp_enemy.origin);
			return;
		}
	}

	// he fights what he sees: within the leash of the leader when he follows,
	// from his post when he holds, and what is close when he is on his way
	target = world;
	if (self.comp_mode == COMP_FOLLOW)
	{
		if (dxy < COMP_LEASH && dz < COMP_LEVEL * 2)
			target = comp_find_target(COMP_SIGHT);
	}
	else if (self.comp_mode == COMP_HOLD)
		target = comp_find_target(COMP_SIGHT);
	else if (self.comp_flags & COMP_F_HUSH)
		target = comp_find_target(COMP_MELEE + 24);
	else
		target = comp_find_target(COMP_LEASH);
	if (target != world)
	{
		comp_unswim();
		comp_fight(target);
		return;
	}
	if (time < self.comp_animend)
		self.comp_animend = 0;

	if (self.comp_mode == COMP_HOLD)
	{
		// at his post; put back if something moved him off it
		delta = self.comp_post - self.origin;
		dz = delta_z;
		if (dz < 0)
			dz = 0 - dz;
		delta_z = 0;
		if (vlen(delta) > COMP_ARRIVE + 16 || dz > COMP_LEVEL ||
			((self.comp_flags & COMP_F_EXACT) && vlen(delta) > COMP_NEAR + 8))
			comp_go(self.comp_post);
		else if (self.comp_facepos != '0 0 0')
			comp_stand(self.comp_facepos);
		else
			comp_stand(leader.origin);
		return;
	}
	if (self.comp_mode == COMP_GIVE)
	{
		target = self.comp_goalent;
		if (self.comp_carry == world || target.health <= 0 || self.comp_lost >= COMP_LOST)
		{
			comp_report(2, target);
			comp_free();
		}
		else if (vlen(target.origin - self.origin) < COMP_HAND_REACH && visible(target))
		{
			comp_give(target);
			comp_report(1, target);
			comp_free();
		}
		else
			comp_go(target.origin);
		return;
	}
	if (self.comp_mode == COMP_GOTO)
	{
		// leading: he waits for a player who has fallen behind him
		if (self.comp_flags & COMP_F_PACE)
		{
			delta = leader.origin - self.comp_post;
			dz = vlen(delta);
			delta = self.origin - self.comp_post;
			if (dxy > COMP_PACE_WAIT && dz > vlen(delta))
				self.comp_moving = FALSE;
			else if (dxy < COMP_PACE_GO)
				self.comp_moving = TRUE;
			if (!self.comp_moving)
			{
				comp_stand(leader.origin);
				self.comp_gotostart = time;
				return;
			}
		}
		delta = self.comp_post - self.origin;
		dz = delta_z;
		if (dz < 0)
			dz = 0 - dz;
		delta_z = 0;
		d = COMP_ARRIVE;
		if (self.comp_flags & COMP_F_EXACT)
			d = COMP_NEAR;
		if (vlen(delta) < d && dz < COMP_LEVEL)
		{
			if (self.comp_flags & COMP_F_TAKE)
				comp_report(2 - comp_take(self.comp_goalent), self.comp_goalent);
			else
			{
				comp_press(self.comp_goalent);
				comp_report(1, self.comp_goalent);
			}
			self.comp_mode = COMP_HOLD;
			self.comp_post = self.origin;
			comp_stand(leader.origin);
		}
		else if (self.comp_lost >= COMP_LOST || time - self.comp_gotostart > COMP_GOTO_TIME)
		{
			comp_report(2, self.comp_goalent);
			comp_free();
		}
		else
			comp_go(self.comp_post);
		return;
	}

	// back with them: the walk home from an errand is over
	if (vlen(leader.origin - self.origin) < COMP_FAR / 2)
		self.comp_nocatch = 0;

	// left behind: nobody sees him and he is far, or he has had no way
	if (((vlen(leader.origin - self.origin) > COMP_FAR && time > self.comp_nocatch) || self.comp_lost >= COMP_LOST) && !comp_seen())
	{
		comp_catchup(leader);
		return;
	}

	// near the leader and on his level: he stands, facing him
	if (self.comp_moving)
	{
		if (dxy < COMP_STAND && dz < COMP_LEVEL)
			self.comp_moving = FALSE;
	}
	else
	{
		if (dxy > COMP_RESUME || dz >= COMP_LEVEL)
			self.comp_moving = TRUE;
	}
	if (!self.comp_moving)
	{
		comp_stand(leader.origin);
		return;
	}
	comp_go(leader.origin);
};

/*
Put `self` beside `who`: behind him or to either side, on the floor, with a
clear line to him. FALSE when none of the eight places has room.
*/
float(entity who) comp_place =
{
	local float i, back, side;

	makevectors(who.angles);
	i = 0;
	while (i < 8)
	{
		back = 64;
		side = 0;
		if (i == 1) side = 64;
		if (i == 2) side = 0 - 64;
		if (i == 3) { back = 0; side = 72; }
		if (i == 4) { back = 0; side = 0 - 72; }
		if (i == 5) back = 112;
		if (i == 6) { back = 96; side = 80; }
		if (i == 7) { back = 96; side = 0 - 80; }
		setorigin(self, who.origin - v_forward * back + v_right * side + '0 0 2');
		if (droptofloor())
		{
			traceline(who.origin, self.origin, TRUE, who);
			if (trace_fraction == 1)
				return TRUE;
		}
		i = i + 1;
	}
	return FALSE;
};

/*
Dead: the death animation, then the corpse lies there until COMP_REVIVE
seconds have passed and a player is about. Then he is back beside that player.
*/
void() comp_dead_think =
{
	local entity leader;

	self.nextthink = time + 0.1;
	if (self.frame < 60)
		self.frame = self.frame + 1;
	if (time < self.comp_revive)
		return;
	leader = comp_leader();
	if (leader == world)
		return;

	self.solid = SOLID_SLIDEBOX;
	self.velocity = '0 0 0';
	if (!comp_place(leader))
	{
		self.solid = SOLID_NOT;
		return;
	}
	self.comp_dead = FALSE;
	// a death ends his orders: he is back at the player's side, following
	self.comp_mode = COMP_FOLLOW;
	self.comp_enemy = world;
	self.comp_order = 0;
	self.health = 150;
	self.takedamage = DAMAGE_AIM;
	self.movetype = MOVETYPE_STEP;
	self.frame = 12;
	self.comp_hurt = FALSE;
	self.comp_animend = 0;
	self.comp_lost = 0;
	self.comp_checktime = time + COMP_STUCK;
	self.comp_checkpos = self.origin;
	self.think = comp_think;
#ifdef COMPANION_STATS
	self.comp_revives = self.comp_revives + 1;
#endif
	comp_bark(COMP_BARK_BACK);
};

void() comp_die =
{
	self.comp_dead = TRUE;
	comp_drop(self.origin);
	if (self.comp_errand)
		self.comp_done = 2;
	comp_free();
	self.solid = SOLID_NOT;
	self.velocity = '0 0 0';
	self.frame = 50;
	self.comp_revive = time + COMP_REVIVE;
	self.think = comp_dead_think;
	self.nextthink = time + 0.1;
	sound(self, CHAN_VOICE, "player/death1.wav", 1, ATTN_NORM);
#ifdef COMPANION_STATS
	self.comp_deaths = self.comp_deaths + 1;
#endif
};

/*
Beside the player.
*/
float comp_retry_pending;

/*
He found no room beside the player when they entered (a corridor, a lift):
once a second, until he does, he tries again beside whoever is about.
*/
void() comp_retry_think =
{
	local entity p;

	self.nextthink = time + 1;
	if (companion_spawned)
	{
		remove(self);
		return;
	}
	p = find(world, classname, "player");
	if (p != world && p.health > 0)
		Companion_Spawn(p);
};

void(entity who) Companion_Spawn =
{
	local entity e, oself;
	local float ok;

	if (companion_spawned)
		return;

	e = spawn();
	e.classname = "icaro_companion";
	e.netname = "Grix";
	e.message = "You are Grix, a gruff, loyal squad mate who fights beside a player through their level. You talk in short, blunt lines, never more than a dozen words, and you take orders without fuss.";
	setmodel(e, "progs/player.mdl");
	setsize(e, VEC_HULL_MIN, VEC_HULL_MAX);
	e.solid = SOLID_SLIDEBOX;
	e.movetype = MOVETYPE_STEP;
	e.flags = e.flags | FL_MONSTER | FL_COMPANION;
	e.takedamage = DAMAGE_AIM;
	e.health = 150;
	e.view_ofs = '0 0 22';
	e.yaw_speed = 30;
	e.angles = who.angles;
	e.angles_x = 0;
	e.ideal_yaw = e.angles_y;
	e.think = comp_think;
	e.th_die = comp_die;

	oself = self;
	self = e;
	ok = comp_place(who);
	self = oself;
	if (!ok)
	{
		remove(e);
		if (!comp_retry_pending)
		{
			comp_retry_pending = TRUE;
			e = spawn();
			e.think = comp_retry_think;
			e.nextthink = time + 1;
		}
		return;
	}
	companion_spawned = TRUE;
	companion = e;
	e.nextthink = time + 0.1;
	e.comp_side = 1;
	e.comp_checktime = time + COMP_STUCK;
	e.comp_checkpos = e.origin;
};
