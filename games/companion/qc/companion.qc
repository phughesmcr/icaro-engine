// The companion (GPL-2.0-or-later, written for Icaro; the rest of this game's
// QuakeC is LibreQuake's, qc/lq/). Grix joins the first player to enter a map
// and follows the nearest one, walking the way the engine's walk graph says
// (nav_next, src/core/server/sv_nav.ts) ten times a second. No model, no
// combat: that is the next phases of docs/design/ai-npc.md.
//
// The engine plans and QuakeC walks, as FTEQW's route_calculate has it
// (engine/server/sv_move.c): nav_next gives the next point on the path from
// him to the leader, and walkmove takes a step toward it. He steps up stairs
// and drops off ledges the graph has links for; jumps, plats and teleporters
// are denied, and key doors are never used. When he is lost or far behind and
// nobody can see him, he reappears behind the leader (nav_spot).

// LibreQuake's defs.qc leaves out this one of id's builtins
void() changeyaw = #49;

// Builtins the engine binds by name (src/core/server/pr_cmds.ts)
vector(entity e, vector dest, float deny) nav_next = #0:nav_next;
vector(entity e, float mind, float maxd) nav_spot = #0:nav_spot;

// NAV_LINK_* (src/core/nav.ts) he may not take: plat 4, teleport 8,
// slime 32, water 64, swim 128, exit 256, jump 512
float COMP_DENY = 988;

float COMP_WALK = 24;		// units per think (ten a second)
float COMP_HOLD = 128;		// he stops this near the leader (on the floor plane)
float COMP_RESUME = 192;	// and starts again when farther than this
float COMP_LEVEL = 48;		// the leader counts as on his level within this height
float COMP_FAR = 1024;		// farther than this (3D) he is left behind
float COMP_LOST = 3;		// seconds without a path or progress before he is lost
float COMP_STUCK = 2;		// seconds without moving 24 units before he sidesteps
float COMP_FACING = 40;		// degrees off his heading at which he turns before walking
float COMP_DROP = 18;		// a waypoint this far below, out of walkmove's reach, is a drop

.float comp_moving;
.float comp_step;
.float comp_lost;		// seconds since he last had a path and made progress
.float comp_checktime;
.vector comp_checkpos;
.float comp_side;		// which way he sidesteps when blocked
.float comp_blocked;

#ifdef COMPANION_STATS
// What check/e1m1.js reads, compiled only with -DCOMPANION_STATS: seconds he has
// stood still while the nearest player was beyond COMP_RESUME, the longest such
// stretch, and how often he was brought back by nav_spot. It judges positions
// only, not why he stood.
.vector comp_statpos;
.float comp_still;
.float comp_still_max;
.float comp_teleports;
#endif

float companion_spawned;
entity companion;

/*
The player nearest to him, or world when there is none.
*/
entity() comp_leader =
{
	local entity p, best;
	local float d, bestd;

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
void(entity leader) comp_catchup =
{
	local vector spot;

	spot = nav_spot(leader, 160, 480);
	if (spot == '0 0 0')
		return;
	setorigin(self, spot);
	self.velocity = '0 0 0';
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

void() comp_think =
{
	local entity leader;
	local vector wp, delta, old;
	local float dxy, dz, diff, walked;

	self.nextthink = time + 0.1;
	leader = comp_leader();
	if (leader == world)
	{
		self.frame = 0;
		return;
	}

	delta = leader.origin - self.origin;
	dz = delta_z;
	if (dz < 0)
		dz = 0 - dz;
	delta_z = 0;
	dxy = vlen(delta);

#ifdef COMPANION_STATS
	if (vlen(self.origin - self.comp_statpos) < 1 && dxy > COMP_RESUME + 32)
		self.comp_still = self.comp_still + 0.1;
	else
		self.comp_still = 0;
	self.comp_statpos = self.origin;
	if (self.comp_still > self.comp_still_max)
		self.comp_still_max = self.comp_still;
#endif

	// left behind: nobody sees him and he is far, or he has had no way
	if ((vlen(leader.origin - self.origin) > COMP_FAR || self.comp_lost >= COMP_LOST) && !comp_seen())
	{
		comp_catchup(leader);
		return;
	}

	// near the leader and on his level: he stands, facing him
	if (self.comp_moving)
	{
		if (dxy < COMP_HOLD && dz < COMP_LEVEL)
			self.comp_moving = FALSE;
	}
	else
	{
		if (dxy > COMP_RESUME || dz >= COMP_LEVEL)
			self.comp_moving = TRUE;
	}
	if (!self.comp_moving)
	{
		self.frame = 0;
		self.comp_lost = 0;
		self.ideal_yaw = vectoyaw(delta);
		changeyaw();
		self.comp_checktime = time + COMP_STUCK;
		self.comp_checkpos = self.origin;
		return;
	}

	// the next point of the way
	wp = nav_next(self, leader.origin, COMP_DENY);
	if (wp == '0 0 0')
	{
		self.comp_lost = self.comp_lost + 0.1;
		wp = leader.origin;
	}
	delta = wp - self.origin;
	self.ideal_yaw = vectoyaw(delta);
	changeyaw();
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

	old = self.origin;
	walked = comp_walk(wp);
	if (!walked && wp_z < self.origin_z - COMP_DROP)
	{
		// a drop: walkmove will not step off a ledge, so he goes off it
		self.flags = self.flags - (self.flags & FL_ONGROUND);
		delta_z = 0;
		self.velocity = normalize(delta) * 160 + '0 0 40';
		walked = TRUE;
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
Beside the player: a spot behind or to either side of him, on the floor, with
a clear line to him.
*/
void(entity who) Companion_Spawn =
{
	local entity e;
	local float i, back, side;

	if (companion_spawned)
		return;

	makevectors(who.angles);
	e = spawn();
	e.classname = "icaro_companion";
	e.netname = "Grix";
	setmodel(e, "progs/player.mdl");
	setsize(e, VEC_HULL_MIN, VEC_HULL_MAX);
	e.solid = SOLID_SLIDEBOX;
	e.movetype = MOVETYPE_STEP;
	e.flags = e.flags | FL_MONSTER | FL_COMPANION;
	e.health = 150;
	e.view_ofs = '0 0 22';
	e.yaw_speed = 30;
	e.angles = who.angles;
	e.angles_x = 0;
	e.ideal_yaw = e.angles_y;
	e.think = comp_think;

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
		setorigin(e, who.origin - v_forward * back + v_right * side + '0 0 2');
		if (droptofloor())
		{
			traceline(who.origin, e.origin, TRUE, who);
			if (trace_fraction == 1)
			{
				companion_spawned = TRUE;
				companion = e;
				e.nextthink = time + 0.1;
				e.comp_side = 1;
				e.comp_checktime = time + COMP_STUCK;
				e.comp_checkpos = e.origin;
				return;
			}
		}
		i = i + 1;
	}
	remove(e);
};
