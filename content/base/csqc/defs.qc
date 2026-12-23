#pragma warning disable Q208
// Q208 ("system defs not recognised") can't pass here: a client program declares
// only the globals it uses, so FTEQCC's system-defs CRC check never matches.

// Icaro's base game, the client program: definitions (GPL-2.0-or-later, written
// for Icaro). hud.qc is the HUD itself; start there.
//
// A client program (csprogs.dat) runs on each player's own screen, not on the
// server. It can't see the server's entities or globals: it asks the engine for
// what it needs with the builtins below. The engine finds the globals by name,
// so their order doesn't matter and a program declares only those it uses.

// The engine needs these two in every client program.
entity self;
float time; // the level's clock, in seconds

// 0 while playing. Once the level is over: 1 on the intermission screen, 2 on
// the finale's, 3 in a cutscene.
float intermission;

// The screen, in the units the program draws in (docs/wiki/quakec.md). Set
// before each drawing call, because a phone turns and buttons come and go.
vector screen_safe_min, screen_safe_max;   // inside: clear of notch and corners
vector screen_touch_min, screen_touch_max; // the touch buttons along the top
float screen_message_top; // we set it: the engine's messages start below this

// The engine keeps a global called autocvar_<name> equal to that setting.
float autocvar_viewsize;

void end_sys_globals;
void end_sys_fields;

float FALSE = 0;
float TRUE = 1;

// what getstatf reads (src/sim/limits.ts has the rest, ammo and weapons too)
float STAT_HEALTH = 0;

// and the numbers the base's own server QuakeC sends (content/base/qc/run.qc)
float STAT_RUN_STATE = 32; // the player's clock, one of:
float RUN_WAITING = 1;
float RUN_GOING = 2;
float RUN_DONE = 3;
float STAT_RUN_CLOCK = 33; // when it started, or the time it stopped at
float STAT_RUN_END = 34;   // when the results come, or 0
float STAT_PICKUPS = 35;
float STAT_PICKUPS_ALL = 36;
float STAT_RUN_TIMES = 40; // and 23 more: each player's finishing time, or 0

// precache_pic: the picture is in gfx.wad, not a file of its own
float PICFLAG_WAD = 1;

// The builtins, by the engine's numbers (src/client/csqc/program.ts).
float(float f) floor = #37;
float(string s) stof = #81;
float(float a, float b) min = #94;
float(float a, float b) max = #95;
float(float low, float f, float high) bound = #96;
string(string a, string b) strcat = #115;
vector(string s) stov = #117;
string(string s) strzone = #118; // keeps a string past this call
string(float f) ftos = #26;
float(string s) strlen = #114;

string(string name, float flags) precache_pic = #317;
vector(string name) drawgetimagesize = #318;
void(vector pos, string text, vector size, vector rgb, float alpha)
	drawrawstring = #321;
void(vector pos, string pic, vector size, vector rgb, float alpha)
	drawpic = #322;
void(vector pos, vector size, vector rgb, float alpha) drawfill = #323;

float(float stat) getstatf = #331;
// player -1 is the one with the most frags, -2 the next, and so on
string(float player, string key) getplayerkeyvalue = #348;
