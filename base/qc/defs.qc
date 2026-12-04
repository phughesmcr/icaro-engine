// Icaro's base game: definitions (GPL-2.0-or-later, written for Icaro).
//
// The system globals and fields below, up to end_sys_globals and
// end_sys_fields, keep the names, types and order of id Software's QuakeC
// defs.qc (Quake's progdefs.h). That is needed for compatibility, not
// borrowed text: the engine reads these by offset, and the compiler hashes
// them into the progs.dat header CRC the engine checks
// (src/core/server/progdefs.ts, PROGHEADER_CRC). Everything after them is
// Icaro's own. The builtin numbers are the engine's (src/core/server/
// pr_cmds.ts).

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

float SOLID_NOT = 0;
float SOLID_TRIGGER = 1;
float SOLID_SLIDEBOX = 3;

float FL_CLIENT = 8;
float FL_ONGROUND = 512;
float FL_JUMPRELEASED = 4096;

// the player's hull, view height and jump speed
vector VEC_HULL_MIN = '-16 -16 -24';
vector VEC_HULL_MAX = '16 16 32';
vector VEC_VIEW_OFS = '0 0 22';
float JUMP_SPEED = 270;

// the player model's frames (progs/player.mdl, tools/base/player_mdl.js)
float FRAME_STAND = 0;
float FRAME_AIR = 1;

//
// builtins
//
void(vector ang) makevectors = #1;
void(entity e, vector o) setorigin = #2;
void(entity e, string m) setmodel = #3;
void(entity e, vector min, vector max) setsize = #4;
void(string e) objerror = #11;
float() random = #7;
entity() spawn = #14;
void(entity e) remove = #15;
entity(entity start, .string fld, string match) find = #18;
void(string s) precache_model = #20;
entity(vector org, float rad) findradius = #22;
void(string s) bprint = #23;
void(string s) dprint = #25;
float() droptofloor = #34;
float(float v) rint = #36;
void(float style, string value) lightstyle = #35;
void(string s) changelevel = #70;
void(entity e) setspawnparms = #78;

//
// fields and globals of the base game
//
.string map; // trigger_changelevel: the map to go to

// what to find for a player's spawn point, and the name of the player
string STR_START = "info_player_start";
string STR_COOP = "info_player_coop";
string STR_DEATHMATCH = "info_player_deathmatch";
string STR_PLAYER = "player";
