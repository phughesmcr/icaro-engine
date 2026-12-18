/*
portal.qc: the portal gun (docs/design/portal-gun.md, stage 5). Compiled after
the base's QuakeC, whose functions it wraps (FTEQCC's __wrap) rather than
edits, so the base stays a game with no weapons.

Each player has two portals, one a colour: attack opens the first and button3
(+button3, which is +use) the second, each on the press. A shot opens its
portal where it hits a wall, floor or ceiling of the world, or moves it there.
Once both are open they are a pair: each is a SOLID_PORTAL that cuts its hole
out of the world (src/sim/portal.ts), and its camera_transform carries what
goes in through one out of the other. A portal alone cuts no hole.

The portal entity, for the engine and the client's program:
  classname  "portal"
  solid      SOLID_PORTAL (21) while paired, else SOLID_NOT
  impulse    the hole's size, PORTAL_SIZE units square (FTE's World_PortalCSG)
  origin     the hole's centre, on the surface
  angles     facing out of the surface: makevectors(angles) gives
             portal_fwd, portal_right and portal_up
  mins/maxs  the box of the hole, and 8 units behind it, axis-aligned
  model      PORTAL_SPRITE, an oriented sprite whose frame is the hole
             (PORTAL_SIZE texels at scale 1): what sends it to clients
  frame      0 the first colour, 1 the second
  skin       its pair's key, 1 to 255: the opener's colormap, their entity
             number. A client finds the partner by it (src/sim/portal_pair.ts)
  portal_other   its partner, or world
  portal_player  the player who opened it. Not .owner: traces skip an
                 entity's owner, so the player couldn't use it.
  camera_transform  Portal_Transform
*/

// FTEQW's names (engine/common/pr_common.h, engine/server/progdefs.h)
float SOLID_PORTAL = 21;
.vector(vector org, vector ang) camera_transform;
.float button3; // DP_INPUTBUTTONS: +button3, which is +use

float CONTENTS_SOLID = -2;
float CONTENTS_SKY = -6;

vector(vector v) normalize = #9;
float(float a, float b) min = #94;
float(float v) rint = #36;
float(vector v) pointcontents = #41;
vector(vector fwd, vector up) vectoangles = #51; // DP_QC_VECTOANGLES_WITH_ROLL

float PORTAL_SIZE = 128; // the hole's side, FTE's
float PORTAL_HALF = 64;
float PORTAL_DEPTH = 8; // how far behind the surface the box reaches
float PORTAL_REACH = 8192; // how far a shot goes
float PORTAL_DELAY = 0.2; // the least time between two shots
string PORTAL_SPRITE = "progs/portal.spr"; // content/portal/gen/sprite.js

// the player's
.entity portal_first, portal_second;
.float portal_held; // the buttons held in the last frame: 1 attack, 2 button3
.float portal_ready; // no shot before this time

// the portal's
.entity portal_other;
.entity portal_player;
.entity portal_next; // the next in place_portals
.vector portal_fwd, portal_right, portal_up;

// the portal being placed: its centre, axes and plane, how much room in front
// a player needs, the other portal of the pair (or world), and every open
// portal but it, anybody's, through .portal_next
vector place_org, place_fwd, place_right, place_up;
float place_dist, place_room;
entity place_other, place_portals;

/*
Turns v as going in through self and out of o: the far side of self's hole
is the near side of o's, so forward and right turn round and up stays up.
*/
vector(entity o, vector v) Portal_Turn =
{
	return o.portal_up * (v * self.portal_up)
		- o.portal_fwd * (v * self.portal_fwd)
		- o.portal_right * (v * self.portal_right);
};

/*
FTE's camera_transform, with self the portal: returns org moved through it to
its partner, and turns v_forward, v_right and v_up with it. The engine calls it
for the directions of a move (velocity, the rest of the move, up) and for the
view's axes, so it only rotates them. A portal with no partner moves nothing.
*/
vector(vector org, vector ang) Portal_Transform =
{
	local entity o;
	local vector f, r, u;

	o = self.portal_other;
	if (o == world)
		return org;
	f = v_forward;
	r = v_right;
	u = v_up;
	v_forward = Portal_Turn(o, f);
	v_right = Portal_Turn(o, r);
	v_up = Portal_Turn(o, u);
	return o.origin + Portal_Turn(o, org - self.origin);
};

// a x b; id's progs have no builtin for it
vector(vector a, vector b) Portal_Cross =
{
	local vector c;

	c_x = a_y * b_z - a_z * b_y;
	c_y = a_z * b_x - a_x * b_z;
	c_z = a_x * b_y - a_y * b_x;
	return c;
};

/*
Pushes out a player whose box is half in portal p's hole, which is closing or
moving: with the hole gone the wall would hold them.
*/
void(entity p) Portal_PushOut =
{
	local entity pl;
	local vector d, f;
	local float along, lo, hi;

	f = p.portal_fwd;
	pl = find(world, classname, STR_PLAYER);
	while (pl != world)
	{
		d = pl.origin - p.origin;
		along = d * f;
		// the box's nearest and furthest reach along the portal's forward
		lo = along;
		hi = along;
		lo = lo + min(pl.mins_x * f_x, pl.maxs_x * f_x);
		hi = hi + max(pl.mins_x * f_x, pl.maxs_x * f_x);
		lo = lo + min(pl.mins_y * f_y, pl.maxs_y * f_y);
		hi = hi + max(pl.mins_y * f_y, pl.maxs_y * f_y);
		lo = lo + min(pl.mins_z * f_z, pl.maxs_z * f_z);
		hi = hi + max(pl.mins_z * f_z, pl.maxs_z * f_z);
		if (lo < 0 && hi > 0
			&& fabs(d * p.portal_right) < PORTAL_HALF
			&& fabs(d * p.portal_up) < PORTAL_HALF)
			setorigin(pl, pl.origin + f * (0.125 - lo));
		pl = find(pl, classname, STR_PLAYER);
	}
};

/*
p stops cutting its hole: it is alone. Pushes out whoever was in it.
*/
void(entity p) Portal_Uncut =
{
	if (p.solid == SOLID_PORTAL)
		Portal_PushOut(p);
	p.solid = SOLID_NOT;
	p.portal_other = world;
	setorigin(p, p.origin);
};

/*
Closes portal p: its partner, if any, is alone again.
*/
void(entity p) Portal_Close =
{
	if (p.portal_other != world)
		Portal_Uncut(p.portal_other);
	Portal_Uncut(p);
	remove(p);
};

/*
Closes pl's portals. A field that names something else (an entity of the last
map, whose edicts were cleared) is only forgotten.
*/
void(entity pl) Portal_CloseAll =
{
	local entity p;

	p = pl.portal_first;
	if (p != world && p.classname == "portal" && p.portal_player == pl)
		Portal_Close(p);
	p = pl.portal_second;
	if (p != world && p.classname == "portal" && p.portal_player == pl)
		Portal_Close(p);
	pl.portal_first = world;
	pl.portal_second = world;
};

// is the point at d from portal o's centre inside its hole?
float(entity o, vector d) Portal_InHole =
{
	return fabs(d * o.portal_fwd) < 1
		&& fabs(d * o.portal_right) < PORTAL_HALF
		&& fabs(d * o.portal_up) < PORTAL_HALF;
};

/*
Is p on the surface being placed on, with room in front for a player? A line
from place_room in front to just behind must meet that plane, of the world,
and nothing on the way; and p mustn't be in another portal's hole.
*/
float(vector p) Portal_OnSurface =
{
	local entity e;

	e = place_portals;
	while (e != world)
	{
		if (Portal_InHole(e, p - e.origin))
			return FALSE;
		e = e.portal_next;
	}
	traceline(p + place_fwd * place_room, p - place_fwd * 4, TRUE, self);
	if (trace_startsolid || trace_fraction == 1)
		return FALSE;
	if (trace_ent != world)
		return FALSE;
	if (trace_plane_normal * place_fwd < 0.999)
		return FALSE;
	if (fabs(trace_plane_dist - place_dist) > 0.1)
		return FALSE;
	return TRUE;
};

/*
How far the surface reaches from c along d, up to PORTAL_SIZE: to what stands
on it (a wall at a corner, exactly), or to where a step along it leaves it
(an edge, a gap or the other portal, to a unit).
*/
float(vector c, vector d) Portal_Extent =
{
	local vector s;
	local float far, n, good, bad, mid, last, t;

	s = c + place_fwd;
	traceline(s, s + d * PORTAL_SIZE, TRUE, self);
	if (trace_startsolid)
		return 0;
	far = PORTAL_SIZE;
	if (trace_fraction < 1)
	{
		// from the plane it hit: a trace stops short of it
		far = PORTAL_SIZE * trace_fraction;
		n = d * trace_plane_normal;
		if (n < 0)
			far = (trace_plane_dist - s * trace_plane_normal) / n;
	}
	if (far <= 0.5)
		return far;

	good = 0;
	last = FALSE;
	while (!last)
	{
		t = good + 8;
		if (t >= far - 0.5)
		{
			t = far - 0.5;
			last = TRUE;
		}
		if (!Portal_OnSurface(c + d * t))
		{
			// the edge is between good and t
			bad = t;
			n = 0;
			while (n < 3)
			{
				mid = (good + bad) / 2;
				if (Portal_OnSurface(c + d * mid))
					good = mid;
				else
					bad = mid;
				n = n + 1;
			}
			return good;
		}
		good = t;
	}
	return far;
};

/*
Slides place_org along a, if it must, until the hole lies on the surface that
way. FALSE when the surface is too small.
*/
float(vector a) Portal_SlideAlong =
{
	local float plus, minus;

	plus = Portal_Extent(place_org, a);
	minus = Portal_Extent(place_org, '0 0 0' - a);
	if (plus + minus < PORTAL_SIZE - 0.01)
		return FALSE;
	if (plus < PORTAL_HALF)
		place_org = place_org - a * (PORTAL_HALF - plus);
	else if (minus < PORTAL_HALF)
		place_org = place_org + a * (PORTAL_HALF - minus);
	return TRUE;
};

// is all of the hole at place_org on the surface, with the world solid for
// PORTAL_DEPTH behind it, where its box is? Points a quarter apart, a unit
// inside its edges
float() Portal_Covered =
{
	local float i, j, k;
	local vector p;

	k = PORTAL_HALF - 1;
	i = -1;
	while (i <= 1)
	{
		j = -1;
		while (j <= 1)
		{
			p = place_org + place_right * (i * k) + place_up * (j * k);
			if (!Portal_OnSurface(p))
				return FALSE;
			if (pointcontents(p - place_fwd * PORTAL_DEPTH) != CONTENTS_SOLID)
				return FALSE;
			j = j + 0.5;
		}
		i = i + 0.5;
	}
	return TRUE;
};

// do the holes at place_org and of portal o overlap? (separating axes)
float(entity o) Portal_Overlaps =
{
	local vector d, a;
	local float n, reach;

	d = place_org - o.origin;
	if (place_fwd * o.portal_fwd < 0.999 || fabs(d * o.portal_fwd) > 1)
		return FALSE; // not in one plane
	n = 0;
	while (n < 4)
	{
		if (n == 0)
			a = place_right;
		else if (n == 1)
			a = place_up;
		else if (n == 2)
			a = o.portal_right;
		else
			a = o.portal_up;
		reach = PORTAL_HALF * (fabs(place_right * a) + fabs(place_up * a)
			+ fabs(o.portal_right * a) + fabs(o.portal_up * a));
		if (fabs(d * a) >= reach - 0.01)
			return FALSE;
		n = n + 1;
	}
	return TRUE;
};

/*
Where a shot that ended in the trace globals opens a portal: the place_
globals. FALSE when it can't: not the world, the sky, too small a surface, no
room for a player in front, or over another portal.

A wall's portal stands upright. On a floor or a ceiling, its up is the way
the player faced (their yaw): falling in looking down, or coming out of a
floor looking up, keeps the view upright through a wall's portal.
*/
float() Portal_Place =
{
	local vector dir;
	local entity e;

	if (trace_fraction == 1 || trace_startsolid || trace_ent != world)
		return FALSE;
	if (pointcontents(trace_endpos) == CONTENTS_SKY)
		return FALSE;
	place_fwd = trace_plane_normal;
	place_dist = trace_plane_dist;
	// on the plane: a trace stops short of it
	place_org = trace_endpos - place_fwd * (trace_endpos * place_fwd - place_dist);

	if (fabs(place_fwd_z) < 0.7)
		dir = '0 0 1';
	else
	{
		// angles go to clients as bytes: a yaw a byte holds turns their
		// view as camera_transform turns the crossing
		makevectors('0 1 0' * rint(self.v_angle_y * 256 / 360) * 360 / 256);
		dir = v_forward;
	}
	dir = dir - place_fwd * (dir * place_fwd);
	if (vlen(dir) < 0.01)
		return FALSE;
	place_up = normalize(dir);
	place_right = Portal_Cross(place_fwd, place_up);

	// a player's box, front to back along the portal's forward, and a unit
	place_room = 1 + fabs(place_fwd_x) * (self.maxs_x - self.mins_x)
		+ fabs(place_fwd_y) * (self.maxs_y - self.mins_y)
		+ fabs(place_fwd_z) * (self.maxs_z - self.mins_z);

	if (!Portal_OnSurface(place_org))
		return FALSE;
	if (!Portal_SlideAlong(place_up))
		return FALSE;
	if (!Portal_SlideAlong(place_right))
		return FALSE;
	if (!Portal_Covered())
		return FALSE;
	e = place_portals;
	while (e != world)
	{
		if (Portal_Overlaps(e))
			return FALSE;
		e = e.portal_next;
	}
	return TRUE;
};

/*
Opens or moves self's first portal, or with second their second, where they
look.
*/
void(float second) Portal_Fire =
{
	local entity p, e;
	local vector start, ext;
	local float oldsolid, placed;

	if (second)
	{
		p = self.portal_second;
		place_other = self.portal_first;
	}
	else
	{
		p = self.portal_first;
		place_other = self.portal_second;
	}

	place_portals = world;
	e = find(world, classname, "portal");
	while (e != world)
	{
		if (e != p)
		{
			e.portal_next = place_portals;
			place_portals = e;
		}
		e = find(e, classname, "portal");
	}

	// out of the way of the shot while it is placed
	if (p != world)
	{
		oldsolid = p.solid;
		p.solid = SOLID_NOT;
		setorigin(p, p.origin);
	}
	makevectors(self.v_angle);
	start = self.origin + self.view_ofs;
	traceline(start, start + v_forward * PORTAL_REACH, FALSE, self);
	placed = Portal_Place();
	if (!placed)
	{
		if (p != world)
		{
			p.solid = oldsolid;
			setorigin(p, p.origin);
		}
		return;
	}

	if (p == world)
	{
		p = spawn();
		p.classname = "portal";
		p.portal_player = self;
		p.movetype = MOVETYPE_NONE;
		p.impulse = PORTAL_SIZE;
		p.camera_transform = Portal_Transform;
		setmodel(p, PORTAL_SPRITE); // before setsize, which it undoes
		p.frame = second;
		// the pair's key: a byte on the wire, 0 for none
		p.skin = self.colormap;
		if (p.skin > 255)
			p.skin = 0;
		if (second)
			self.portal_second = p;
		else
			self.portal_first = p;
	}
	else if (oldsolid == SOLID_PORTAL)
		Portal_PushOut(p); // it leaves its old place

	p.portal_fwd = place_fwd;
	p.portal_right = place_right;
	p.portal_up = place_up;
	// makevectors' pitch is the other way round from vectoangles'
	p.angles = vectoangles(place_fwd, place_up);
	p.angles_x = 0 - p.angles_x;
	// the hole, and PORTAL_DEPTH behind it
	ext_x = PORTAL_HALF * (fabs(place_right_x) + fabs(place_up_x)) + PORTAL_DEPTH / 2 * fabs(place_fwd_x);
	ext_y = PORTAL_HALF * (fabs(place_right_y) + fabs(place_up_y)) + PORTAL_DEPTH / 2 * fabs(place_fwd_y);
	ext_z = PORTAL_HALF * (fabs(place_right_z) + fabs(place_up_z)) + PORTAL_DEPTH / 2 * fabs(place_fwd_z);
	start = place_fwd * (0 - PORTAL_DEPTH / 2);
	setsize(p, start - ext, start + ext);
	setorigin(p, place_org);

	if (place_other != world)
	{
		p.portal_other = place_other;
		place_other.portal_other = p;
		p.solid = SOLID_PORTAL;
		place_other.solid = SOLID_PORTAL;
		setorigin(place_other, place_other.origin);
		setorigin(p, p.origin);
	}
};

/*
Fires on the press of attack or button3, not while held, and not more often
than PORTAL_DELAY.
*/
void() Portal_Think =
{
	local float held, pressed;

	held = 0;
	if (self.button0)
		held = 1;
	if (self.button3)
		held = held | 2;
	pressed = held - (held & self.portal_held);
	self.portal_held = held;
	if (time < self.portal_ready)
		return;
	if (pressed & 1)
	{
		Portal_Fire(FALSE);
		self.portal_ready = time + PORTAL_DELAY;
	}
	else if (pressed & 2)
	{
		Portal_Fire(TRUE);
		self.portal_ready = time + PORTAL_DELAY;
	}
};

__wrap void() worldspawn =
{
	prior();
	precache_model(PORTAL_SPRITE);
};

__wrap void() PlayerPreThink =
{
	prior();
	if (results_at)
		return;
	Portal_Think();
};

/*
Death in the base is a respawn: kill, a trigger_respawn, the start area.
*/
__wrap void() Respawn =
{
	Portal_CloseAll(self);
	prior();
};

__wrap void() ClientDisconnect =
{
	Portal_CloseAll(self);
	prior();
};

/*
A new map has cleared the edicts, so a player's fields may name another
map's portals.
*/
__wrap void() PutClientInServer =
{
	Portal_CloseAll(self);
	self.portal_held = 0;
	self.portal_ready = 0;
	prior();
};
