// Icaro's base game: the HUD (GPL-2.0-or-later, written for Icaro). Copy it to
// start your own; docs/wiki/quakec.md says how to compile one and where it goes.
//
// The engine calls CSQC_DrawHud every frame, then CSQC_DrawScores, which also
// draws the screens after a level. Having these and no CSQC_UpdateView makes
// this a HUD-only program: the engine still draws the world.
//
// It is laid out for hands on a phone. Thumbs cover the lower corners, so
// everything is along the top, at the far end of the row of touch buttons.

vector WHITE = '1 1 1';
vector BLACK = '0 0 0';
vector GOLD = '1 0.8 0.3';

float LOW_HEALTH = 25;   // the number turns red
float PAIN_TIME = 0.2;   // how long the face winces
float MAX_PLAYERS = 24; // the most a room holds (ROOM_MAX_PLAYERS)

// names of pictures in gfx.wad
string digits[10], low_digits[10];
string faces[5], pain_faces[5]; // from the healthiest to the weakest

float pain_until;

// Where things go, worked out again each frame by HUD_Layout
float hud_k;     // 1, or more where the screen is narrow
float hud_top;   // the top of the row
float hud_left;  // the row's ends
float hud_right;

string(string name, float n) HUD_WadPic =
{
	return strzone(precache_pic(strcat(name, ftos(n)), PICFLAG_WAD));
};

// Called once, when the program loads (at the start of every level).
void(float apilevel, string enginename, float engineversion) CSQC_Init =
{
	local float i;
	for (i = 0; i < 10; i++)
	{
		digits[i] = HUD_WadPic("num_", i);
		low_digits[i] = HUD_WadPic("anum_", i);
	}
	for (i = 0; i < 5; i++)
	{
		faces[i] = HUD_WadPic("face", i + 1);
		pain_faces[i] = HUD_WadPic("face_p", i + 1);
	}
};

// Called when the server says the player was hurt. FALSE: the engine still
// tints the view.
float(float save, float take, vector dir) CSQC_Parse_Damage =
{
	pain_until = time + PAIN_TIME;
	return FALSE;
};

// Finds a place for a row `width` units wide (before scaling by hud_k): the top
// corner away from the touch buttons, or under them where the row doesn't fit
// beside them. With no buttons it is the top right corner.
void(vector virtsize, float width) HUD_Layout =
{
	local float margin;

	// An upright phone fits more units across each inch, so use more of them
	hud_k = 1;
	if (virtsize_y > virtsize_x)
		hud_k = 1.5;
	width = width * hud_k;
	margin = 8 * hud_k;

	hud_top = screen_safe_min_y + margin;
	if (screen_touch_min_x + screen_touch_max_x > virtsize_x)
	{
		// touch_lefthanded: the buttons are on the right
		hud_left = screen_safe_min_x + margin;
		hud_right = hud_left + width;
		if (hud_right + margin > screen_touch_min_x)
			hud_top = screen_touch_max_y + margin * 0.5;
	}
	else
	{
		hud_right = screen_safe_max_x - margin;
		hud_left = hud_right - width;
		if (hud_left - margin < screen_touch_max_x)
			hud_top = screen_touch_max_y + margin * 0.5;
	}
};

// A whole number from 0 to 999 that ends at `right`.
void(float right, float y, float value) HUD_Number =
{
	local float n, left;
	local vector pos, size;

	size = '24 24' * hud_k;
	pos_y = y;
	pos_x = right;
	n = value;
	do
	{
		left = floor(n / 10);
		pos_x = pos_x - 20 * hud_k;
		if (value <= LOW_HEALTH)
			drawpic(pos, low_digits[n - left * 10], size, WHITE, 1);
		else
			drawpic(pos, digits[n - left * 10], size, WHITE, 1);
		n = left;
	} while (n > 0);
};

void() HUD_Health =
{
	local float health, mood;
	local vector pos;

	health = floor(bound(0, getstatf(STAT_HEALTH), 999));
	mood = 4 - floor(min(health, 99) / 20);

	pos_x = hud_left;
	pos_y = hud_top;
	// a dark plate, to read the number against a bright sky
	drawfill(pos - '2 2' * hud_k, '92 28' * hud_k, BLACK, 0.4);
	if (time < pain_until)
		drawpic(pos, pain_faces[mood], '24 24' * hud_k, WHITE, 1);
	else
		drawpic(pos, faces[mood], '24 24' * hud_k, WHITE, 1);
	HUD_Number(hud_right, hud_top, health);
};

// n as two digits
string(float n) HUD_Two =
{
	if (n < 10)
		return strcat("0", ftos(n));
	return ftos(n);
};

// A time as m:ss.c, or m:ss.cc for a finished run
string(float seconds, float finished) HUD_Time =
{
	local float minutes, whole;
	local string text;

	// in hundredths, rounded as the server says it; a running clock only goes up
	seconds = floor(seconds * 100 + 0.5 * finished);
	minutes = floor(seconds / 6000);
	seconds = seconds - minutes * 6000;
	whole = floor(seconds / 100);
	seconds = seconds - whole * 100;
	text = strcat(strcat(ftos(minutes), ":"), HUD_Two(whole));
	if (finished)
		return strcat(strcat(text, "."), HUD_Two(seconds));
	return strcat(strcat(text, "."), ftos(floor(seconds / 10)));
};

// A line of text that ends at hud_right. Returns where the next one goes.
float(float y, string text, vector rgb) HUD_Line =
{
	local vector pos, size;

	size_x = size_y = 10 * hud_k;
	pos_x = hud_right - strlen(text) * size_x;
	pos_y = y + 2 * hud_k;
	drawfill(pos - '2 2' * hud_k,
		[hud_right - pos_x + 4 * hud_k, size_y + 2 * hud_k], BLACK, 0.4);
	drawrawstring(pos, text, size, rgb, 1);
	return y + 12 * hud_k;
};

// YOUR GAME'S AMMO, KEYS OR SCORE GO HERE. Draw them under the health, between
// hud_left and hud_right, and return how far down you drew. For example, with
// STAT_AMMO = 3:
//
//	HUD_Number(hud_right, y, getstatf(STAT_AMMO));
//	return y + 24 * hud_k;
//
// The base's are the clock of a map that has one, the pickups, and how long the
// players who haven't finished have left.
float(float y) HUD_More =
{
	local float state, clock, left;

	state = getstatf(STAT_RUN_STATE);
	clock = getstatf(STAT_RUN_CLOCK);
	if (state == RUN_DONE)
		y = HUD_Line(y, HUD_Time(clock, TRUE), GOLD);
	else if (state == RUN_GOING)
		y = HUD_Line(y, HUD_Time(max(0, time - clock), FALSE), WHITE);
	else if (state == RUN_WAITING)
		y = HUD_Line(y, HUD_Time(0, FALSE), WHITE);

	if (getstatf(STAT_PICKUPS_ALL))
		y = HUD_Line(y, strcat(strcat(ftos(getstatf(STAT_PICKUPS)), "/"),
			ftos(getstatf(STAT_PICKUPS_ALL))), GOLD);

	left = getstatf(STAT_RUN_END);
	if (left)
		y = HUD_Line(y, strcat("Ends ", ftos(floor(max(0, left - time)))),
			WHITE);
	return y;
};

// virtsize is the size of the screen in the units everything here is drawn in;
// showscores is TRUE while the player holds +showscores.
void(vector virtsize, float showscores) CSQC_DrawHud =
{
	local float bottom;

	if (intermission || autocvar_viewsize >= 120) // the player hid the HUD
		return;
	HUD_Layout(virtsize, 88);
	HUD_Health();
	bottom = HUD_More(hud_top + 24 * hud_k);
	screen_message_top = bottom + 4 * hud_k;
};

// The players in the order they are listed, as getplayerkeyvalue's numbers, and
// each one's finishing time, or 0
float players[MAX_PLAYERS];
float times[MAX_PLAYERS];

// Lists those who have finished, fastest first, then the rest, most frags
// first. Returns how many there are.
float() HUD_SortPlayers =
{
	local float count, i, at, seconds;

	for (count = 0; count < MAX_PLAYERS; count++)
	{
		if (getplayerkeyvalue(-1 - count, "name") == "")
			break;
		seconds = getstatf(STAT_RUN_TIMES - 1
			+ stof(getplayerkeyvalue(-1 - count, "viewentity")));
		at = count;
		if (seconds)
		{
			// up past those who haven't finished and those who were slower
			for (i = count; i > 0; i--)
			{
				if (times[i - 1] && times[i - 1] <= seconds)
					break;
				players[i] = players[i - 1];
				times[i] = times[i - 1];
				at = i - 1;
			}
		}
		players[at] = -1 - count;
		times[at] = seconds;
	}
	return count;
};

// Each player's colours, frags and name, and, in a map with a clock, the time
// they finished in.
void(vector virtsize, float top) HUD_Players =
{
	local float count, i, player, text, row, across;
	local vector pos, size;
	local string frags;

	count = HUD_SortPlayers();
	if (count == 0)
		return;

	across = 22;
	if (getstatf(STAT_RUN_STATE))
		across = 31;

	// as big as fits: that many characters across, every player down
	row = (screen_safe_max_y - top) / count;
	text = min(10 * hud_k,
		(screen_safe_max_x - screen_safe_min_x) / (across + 1));
	text = min(text, row / 1.2);
	row = text * 1.2;
	size_x = size_y = text;

	drawfill([(virtsize_x - (across + 1) * text) * 0.5, top - 2],
		[(across + 1) * text, count * row + 4], BLACK, 0.4);
	pos_y = top;
	for (i = 0; i < count; i++)
	{
		player = players[i];
		pos_x = (virtsize_x - across * text) * 0.5;
		drawfill(pos, [text, text * 0.5],
			stov(getplayerkeyvalue(player, "topcolor_rgb")), 1);
		drawfill(pos + [0, text * 0.5], [text, text * 0.5],
			stov(getplayerkeyvalue(player, "bottomcolor_rgb")), 1);
		frags = getplayerkeyvalue(player, "frags");
		pos_x = pos_x + (6 - strlen(frags)) * text;
		drawrawstring(pos, frags, size, WHITE, 1);
		pos_x = (virtsize_x - (across - 14) * text) * 0.5;
		drawrawstring(pos, getplayerkeyvalue(player, "name"), size, WHITE, 1);
		if (times[i])
		{
			frags = HUD_Time(times[i], TRUE);
			pos_x = (virtsize_x + across * text) * 0.5 - strlen(frags) * text;
			drawrawstring(pos, frags, size, GOLD, 1);
		}
		pos_y = pos_y + row;
	}
	screen_message_top = pos_y + 4;
};

void(vector virtsize, float showscores) CSQC_DrawScores =
{
	local float top;
	local string title;
	local vector size;

	HUD_Layout(virtsize, 88);
	top = hud_top + 36 * hud_k; // below the health and the buttons
	if (intermission == 1 || intermission == 2)
	{
		title = "gfx/complete.lmp";
		if (intermission == 2)
			title = "gfx/finale.lmp";
		size = drawgetimagesize(title);
		drawpic([(virtsize_x - size_x) * 0.5, top], title, size, WHITE, 1);
		top = top + size_y + 8 * hud_k;
		screen_message_top = top; // the finale's text goes under its title
	}
	if (showscores || intermission == 1)
		HUD_Players(virtsize, top);
};
