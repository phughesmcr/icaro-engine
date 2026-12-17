// Icaro's base game: definitions (GPL-2.0-or-later).
// Much of it is the interface the engine requires, declared as in id Software's
// defs.qc (GPL-2.0-or-later, Copyright (C) 1996-1997 Id Software, Inc.). Icaro
// claims nothing in that, and the file stays on the GPL (content/LICENSE.md).
//
// The system globals and fields below, up to end_sys_globals and
// end_sys_fields, keep the names, types and order of id Software's QuakeC
// defs.qc (Quake's progdefs.h). That is needed for compatibility: the engine
// reads these by offset, and the compiler hashes them into the progs.dat header
// CRC the engine checks (src/vm/progdefs.ts, PROGHEADER_CRC). The builtin
// numbers are the engine's (src/server/builtins/server_builtins.ts).

//
// system globals
//
entity self;
entity other;
entity world;
float time;
float frametime;
float force_retouch;
string mapname;
float deathmatch;
float coop;
float teamplay;
float serverflags;
float total_secrets;
float total_monsters;
float found_secrets;
float killed_monsters;

float parm1, parm2, parm3, parm4, parm5, parm6, parm7, parm8;
float parm9, parm10, parm11, parm12, parm13, parm14, parm15, parm16;

vector v_forward, v_up, v_right;
float trace_allsolid;
float trace_startsolid;
float trace_fraction;
vector trace_endpos;
vector trace_plane_normal;
float trace_plane_dist;
entity trace_ent;
float trace_inopen;
float trace_inwater;
entity msg_entity;

// functions the engine calls
void() main;
void() StartFrame;
void() PlayerPreThink;
void() PlayerPostThink;
void() ClientKill;
void() ClientConnect;
void() PutClientInServer;
void() ClientDisconnect;
void() SetNewParms;
void() SetChangeParms;

void end_sys_globals;

//
// system fields
//
.float modelindex;
.vector absmin, absmax;
.float ltime;
.float movetype;
.float solid;
.vector origin;
.vector oldorigin;
.vector velocity;
.vector angles;
.vector avelocity;
.vector punchangle;
.string classname;
.string model;
.float frame;
.float skin;
.float effects;
.vector mins, maxs;
.vector size;
.void() touch;
.void() use;
.void() think;
.void() blocked;
.float nextthink;
.entity groundentity;
.float health;
.float frags;
.float weapon;
.string weaponmodel;
.float weaponframe;
.float currentammo;
.float ammo_shells, ammo_nails, ammo_rockets, ammo_cells;
.float items;
.float takedamage;
.entity chain;
.float deadflag;
.vector view_ofs;
.float button0;
.float button1;
.float button2;
.float impulse;
.float fixangle;
.vector v_angle;
.float idealpitch;
.string netname;
.entity enemy;
.float flags;
.float colormap;
.float team;
.float max_health;
.float teleport_time;
.float armortype;
.float armorvalue;
.float waterlevel;
.float watertype;
.float ideal_yaw;
.float yaw_speed;
.entity aiment;
.entity goalentity;
.float spawnflags;
.string target;
.string targetname;
.float dmg_take;
.float dmg_save;
.entity dmg_inflictor;
.entity owner;
.vector movedir;
.string message;
.float sounds;
.string noise, noise1, noise2, noise3;

void end_sys_fields;

//
// constants (the engine's numbers)
//
float FALSE = 0;
float TRUE = 1;

float MOVETYPE_NONE = 0;
float MOVETYPE_WALK = 3;
float MOVETYPE_PUSH = 7;

float SOLID_NOT = 0;
float SOLID_TRIGGER = 1;
float SOLID_SLIDEBOX = 3;
float SOLID_BSP = 4;

float FL_CLIENT = 8;
float FL_ONGROUND = 512;
float FL_JUMPRELEASED = 4096;

// for WriteByte and WriteCoord: the teleport flash, sent to everyone, and the
// results screen, sent to msg_entity or to everyone and never lost
float MSG_BROADCAST = 0;
float MSG_ONE = 1;
float MSG_ALL = 2;
float SVC_TEMPENTITY = 23;
float SVC_INTERMISSION = 30;
float TE_TELEPORT = 11;

float CHAN_VOICE = 2;
float CHAN_ITEM = 3;
float ATTN_NORM = 1;
float ATTN_STATIC = 3; // for ambientsound: fades out nearby

float EV_FLOAT = 2; // for clientstat and globalstat: the kind of number

// the player's hull, view height and jump speed
vector VEC_HULL_MIN = '-16 -16 -24';
vector VEC_HULL_MAX = '16 16 32';
vector VEC_VIEW_OFS = '0 0 22';
float JUMP_SPEED = 270;

// the player model's frames (progs/player.mdl, base/gen/player_mdl.js)
float FRAME_STAND = 0;
float FRAME_AIR = 1;

//
// builtins
//
void(vector ang) makevectors = #1;
void(entity e, vector o) setorigin = #2;
void(entity e, string m) setmodel = #3;
void(entity e, vector min, vector max) setsize = #4;
float() random = #7;
void(entity e, float chan, string samp, float vol, float atten) sound = #8;
void(string e) objerror = #11;
float(vector v) vlen = #12;
entity() spawn = #14;
void(entity e) remove = #15;
// sets trace_fraction: 1 when nothing but entities is between the two points
void(vector from, vector to, float nomonsters, entity ignore) traceline = #16;
entity(entity start, .string fld, string match) find = #18;
void(string s) precache_sound = #19;
void(string s) precache_model = #20;
entity(vector org, float rad) findradius = #22;
void(string s) bprint = #23;
void(string s) dprint = #25;
string(float f) ftos = #26;
float(float yaw, float dist) walkmove = #32;
float() droptofloor = #34;
float(float v) rint = #36;
void(float style, string value) lightstyle = #35;
float(float v) floor = #37;
float(float v) fabs = #43;
void(float to, float f) WriteByte = #52;
void(float to, float f) WriteCoord = #56;
void(entity e) makestatic = #69;
void(string s) changelevel = #70;
void(entity client, string s) stuffcmd = #21;
void(entity client, string s) centerprint = #73;
void(entity client, string s, string more) centerprint2 = #73;
void(vector org, string samp, float vol, float atten) ambientsound = #74;
void(entity e) setspawnparms = #78;
float(float a, float b) max = #95;
float(float low, float f, float high) bound = #96;
string(string a, string b, string c) strcat3 = #115;
float(string s) stof = #81;
string(string s, float start, float length) substring = #116;
// numbers for the HUD: a field of each player's own, or a global for everyone
void(float stat, float type, .float fld) clientstat = #232;
void(float stat, float type, string name) globalstat = #233;
// readies an effect of particles/<config>.cfg, by "<config>.<effect>"
float(string effect) particleeffectnum = #335;
float(string s) tokenize = #441; // and argv(n) is word n of it
string(float n) argv = #442;
string(string format, float a, vector b, float c) sprintf = #627;
void(vector low, vector high, vector vel, float drops, float colour)
	te_particlerain = #409;

//
// fields and globals of the base game
//
.string map; // trigger_changelevel, trigger_finish: the map to go to

// keys of the map entities, named as in Quake (Icaro.fgd says what they do)
.string killtarget;
.float delay;
.float wait;
.float speed;
.float lip;
.float height;
.float count;
.float style;
.vector mangle; // info_intermission: the way it looks

// movers (movers.qc)
.vector pos1, pos2; // where it rests, and where it goes
.float state;
.vector move_end; // MoveTo: the end of this move,
.void() move_done; // and what to do there
.float moving; // has set off and not stopped since
.float fired_at; // when the door group last fired, or the pads' target is fired
.float quiet_until; // a door's message waits until this time

float tic; // the time this tic began
.float fired_tic; // a relay with a delay last fired in this tic

// runs (run.qc)
.entity checkpoint; // where the player comes back, or world
.float run_state; // the player's clock: one of the RUN_ numbers,
.float run_clock; // when it started, or the time it stopped at,
.float run_ready; // and when they were last in the start area
.float run_moved; // somebody who needed their place sent them to the start area
.float run_told;  // their HUD has been told to draw the results
.entity invited; // the trigger_invite they are in, or world
.float taken; // the players who have this pickup, a bit for each slot
.float() customizeentityforclient; // whether other, a player, is sent self

entity activator; // the player who set off what is being fired

// what to find for a player's spawn point, and the name of the player
string STR_START = "info_player_start";
string STR_COOP = "info_player_coop";
string STR_DEATHMATCH = "info_player_deathmatch";
string STR_PLAYER = "player";
