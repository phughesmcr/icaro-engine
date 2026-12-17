// Icaro's base game: the day and the weather
// (CC0-1.0 OR GPL-2.0-or-later, written for Icaro). A map has them
// if it has the entities: env_day, env_weather or both.

// The light styles env_day plays. The map's suns have these in their "style"
// key, at half the brightness they are to have at their height: 'm' is a
// light as the light tool made it, and 'y' twice that, so there are 24 steps
// from dark to full and each is small. A face takes four styles, lamps included.
float STYLE_NOON = 20; // the high sun, and the light of the sky
float STYLE_DAWN = 21;
float STYLE_DUSK = 22;
float LIGHT_FULL = 24;

float FOG_TIME = 2;     // a change of sky is sent this often, and fades in as long
float CLOUD_TIME = 10;  // how long the clouds take to come or go
float RAIN_SPEED = 800;
float RAIN_SOUND = 2.4; // ambience/rain1.wav is 3 seconds, and fades at its ends
float FLASH = 12;       // how light lightning makes the night, in steps

float WEATHER_STORMS = 1; // env_weather's spawnflag

entity day;      // the map's env_day, or world
float daylight;  // how light the sky is, 0 to 1
float overcast;  // how much of it is cloud, 0 to 1
float lightning; // how bright the flash is now, 0 to 1

.float noon, dawn, dusk;                // env_day: how high each sun is, 0 to 1
.float noon_shown, dawn_shown, dusk_shown; // and the steps last sent
.string fog; // the world's: "density red green blue"
.vector sky_colour;
.float mist;
.float fog_at; // when the fog is next sent
.float raining;
.float change_at;  // env_weather: when it starts or stops raining
.float sound_at;
.float sound_chan;
.float strike_at;  // when lightning is next seen,
.float thunder_at; // and when it is heard, or 0

// 0 before `from`, 1 after `to`, and in between on the way
float(float at, float from, float to) Ramp =
{
	return bound(0, (at - from) / (to - from), 1);
};

vector(vector from, vector to, float part) Mix =
{
	return from + (to - from) * part;
};

// Works out the sky `ahead` seconds from now. The hour goes from 0 to 1, with
// noon at 0.5. The night is a quarter of the day, from about 0.88 to 0.13.
void(float ahead) DayHour =
{
	local float hour;
	local vector colour, cloud;

	hour = (time + ahead) / self.wait + self.count / 24;
	hour = hour - floor(hour);

	self.dawn = Ramp(hour, 0.12, 0.2) - Ramp(hour, 0.26, 0.34);
	self.noon = Ramp(hour, 0.2, 0.32) - Ramp(hour, 0.68, 0.8);
	self.dusk = Ramp(hour, 0.66, 0.74) - Ramp(hour, 0.8, 0.88);
	self.mist = Ramp(hour, 0.08, 0.16) - Ramp(hour, 0.24, 0.34);
	daylight = max(self.noon, 0.5 * max(self.dawn, self.dusk));

	colour = Mix('0.03 0.04 0.1', '0.42 0.62 0.88', self.noon);
	colour = Mix(colour, '0.88 0.55 0.38', self.dawn * 0.8);
	colour = Mix(colour, '0.82 0.4 0.26', self.dusk * 0.8);
	cloud = Mix('0.05 0.06 0.08', '0.42 0.45 0.5', daylight);
	self.sky_colour = Mix(colour, cloud, overcast * 0.85);
};

// Sends client the sky, as fog that fades in over so many seconds. Fog colours
// the sky, by the map's "skyfog" key, as soon as there is any: the least here is
// too thin to be seen elsewhere.
void(entity client, float seconds) DayFog =
{
	stuffcmd(client, sprintf("fog %.3f %.3v %g\n",
		0.002 + 0.03 * self.mist + 0.03 * overcast, self.sky_colour, seconds));
};

float(float style, float level, float shown) DayStyle =
{
	level = rint(level * LIGHT_FULL);
	if (level != shown)
		lightstyle(style, substring("abcdefghijklmnopqrstuvwxyz", level, 1));
	return level;
};

// self is the env_day
void() DayLights =
{
	local float clear;

	clear = 1 - 0.6 * overcast;
	self.noon_shown = DayStyle(STYLE_NOON,
		max(self.noon * clear, lightning * FLASH / LIGHT_FULL),
		self.noon_shown);
	self.dawn_shown = DayStyle(STYLE_DAWN, self.dawn * clear, self.dawn_shown);
	self.dusk_shown = DayStyle(STYLE_DUSK, self.dusk * clear, self.dusk_shown);
};

void() day_think =
{
	local entity player;

	self.nextthink = time + 0.5;
	if (time >= self.fog_at)
	{
		self.fog_at = time + FOG_TIME;
		DayHour(FOG_TIME);
		player = find(world, classname, STR_PLAYER);
		while (player != world)
		{
			DayFog(player, FOG_TIME);
			player = find(player, classname, STR_PLAYER);
		}
	}
	DayHour(0);
	DayLights();
};

// Sends self the map's own fog, its "fog" key, as a map without an env_day has
// it. A sky that the last map sent as it ended can come after this one has loaded.
void() MapFog =
{
	local float words;
	local vector colour;

	colour = '0.3 0.3 0.3'; // the engine's, when the key has a density only
	words = tokenize(world.fog);
	if (words >= 4)
	{
		colour_x = stof(argv(1));
		colour_y = stof(argv(2));
		colour_z = stof(argv(3));
	}
	stuffcmd(self, sprintf("fog %g %v %g\n", stof(argv(0)), colour, 0));
};

// Shows self, a player who has just come in, the sky as it is now. It is for
// PlayerPreThink: the engine drops what PutClientInServer writes to one who joins.
void() DayFrame =
{
	local entity player;

	if (self.sky_told || self.classname != STR_PLAYER)
		return;
	self.sky_told = TRUE;
	if (day == world)
	{
		MapFog();
		return;
	}
	player = self;
	self = day;
	DayHour(0);
	DayFog(player, 0);
	self = player;
};

/*
env_day: the sun and the sky go round. "wait" is how many seconds a day takes,
and "count" the hour it is when the map starts, 0 to 24.
*/
void() env_day =
{
	if (self.wait <= 0)
		self.wait = 600;
	day = self;
	self.noon_shown = self.dawn_shown = self.dusk_shown = -1;
	DayHour(0);
	DayLights();
	self.think = day_think;
	self.nextthink = time + 0.5;
};

// A flash is one, not a flicker, and the next is at least 10 seconds away:
// some players can't bear more.
void() WeatherStorm =
{
	local entity weather;

	if (time >= self.strike_at)
	{
		self.strike_at = time + 10 + 15 * random();
		self.thunder_at = time + 0.5 + 2 * random();
		lightning = 1;
	}
	else if (lightning)
		lightning = max(0, lightning - 0.25);
	else
		return;
	if (day == world)
		return;
	weather = self;
	self = day;
	DayLights();
	self = weather;
};

void() weather_think =
{
	local float rain, step;
	local vector from;

	self.nextthink = time + 0.1;
	if (time >= self.change_at)
	{
		self.raining = !self.raining;
		self.change_at = time + CLOUD_TIME;
		if (self.raining)
			self.change_at = self.change_at + self.delay;
		else
			self.change_at = self.change_at + self.wait * (0.5 + random());
	}
	step = 0.1 / CLOUD_TIME;
	if (!self.raining)
		step = -step;
	overcast = bound(0, overcast + step, 1);

	if (self.thunder_at && time >= self.thunder_at)
	{
		self.thunder_at = 0;
		sound(self, CHAN_ITEM, "ambience/thunder1.wav", 1, 0.3);
	}
	rain = Ramp(overcast, 0.4, 1);
	if ((self.spawnflags & WEATHER_STORMS) && (rain == 1 || lightning))
		WeatherStorm();
	if (rain == 0)
		return;

	// as deep as a drop falls before the next are sent, so they don't come in
	// sheets
	from = self.mins;
	from_z = max(self.mins_z, self.maxs_z - RAIN_SPEED * 0.1);
	te_particlerain(from, self.maxs, '40 20 0' - '0 0 1' * RAIN_SPEED,
		rain * self.count, 3 + rint(5 * daylight));
	if (time >= self.sound_at)
	{
		// one fades out as the next fades in. Started again and again, it also
		// reaches those who come in later
		self.sound_at = time + RAIN_SOUND;
		self.sound_chan = 3 - self.sound_chan;
		sound(self, self.sound_chan, "ambience/rain1.wav", rain, ATTN_NORM);
	}
};

/*
env_weather: a brush that fills the open air, from the sky to the ground. It
clouds over and rains in it now and then: "wait" is about how many seconds it
stays dry, and "delay" how long it rains. Spawnflag 1 adds lightning and thunder.
*/
void() env_weather =
{
	precache_sound("ambience/rain1.wav");
	precache_sound("ambience/thunder1.wav");
	// the rain itself: te_rain in particles/weather.cfg, which this loads
	particleeffectnum("weather.te_rain");

	if (self.wait <= 0)
		self.wait = 90;
	if (self.delay <= 0)
		self.delay = 40;
	setmodel(self, self.model); // for its size: it isn't drawn
	self.modelindex = 0;
	self.model = "";
	// a drop for each 100 units square, ten times a second
	self.count = bound(1, self.size_x * self.size_y / 10000, 200);
	self.sound_chan = 1;
	self.change_at = time + self.wait * (0.5 + random());
	if (day == world)
		daylight = 1;
	self.think = weather_think;
	self.nextthink = time + 0.1;
};
