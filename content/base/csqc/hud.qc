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

float LOW_HEALTH = 25;   // the number turns red
float PAIN_TIME = 0.2;   // how long the face winces
float MAX_PLAYERS = 16;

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

// YOUR GAME'S AMMO, KEYS OR SCORE GO HERE. Draw them under the health, between
// hud_left and hud_right, and return how far down you drew. For example, with
// STAT_AMMO = 3:
//
//	HUD_Number(hud_right, y, getstatf(STAT_AMMO));
//	return y + 24 * hud_k;
float(float y) HUD_More =
{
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

// Each player's colours, frags and name, most frags first.
void(vector virtsize, float top) HUD_Players =
{
	local float count, i, text, row;
	local vector pos, size;
	local string frags;

	for (count = 0; count < MAX_PLAYERS; count++)
		if (getplayerkeyvalue(-1 - count, "name") == "")
			break;
	if (count == 0)
		return;

	// as big as fits: 22 characters across, every player down
	row = (screen_safe_max_y - top) / count;
	text = min(10 * hud_k, (screen_safe_max_x - screen_safe_min_x) / 23);
	text = min(text, row / 1.2);
	row = text * 1.2;
	size_x = size_y = text;

	drawfill([(virtsize_x - 23 * text) * 0.5, top - 2],
		[23 * text, count * row + 4], BLACK, 0.4);
	pos_y = top;
	for (i = 0; i < count; i++)
	{
		pos_x = (virtsize_x - 22 * text) * 0.5;
		drawfill(pos, [text, text * 0.5],
			stov(getplayerkeyvalue(-1 - i, "topcolor_rgb")), 1);
		drawfill(pos + [0, text * 0.5], [text, text * 0.5],
			stov(getplayerkeyvalue(-1 - i, "bottomcolor_rgb")), 1);
		frags = getplayerkeyvalue(-1 - i, "frags");
		pos_x = pos_x + (6 - strlen(frags)) * text;
		drawrawstring(pos, frags, size, WHITE, 1);
		pos_x = (virtsize_x - 8 * text) * 0.5;
		drawrawstring(pos, getplayerkeyvalue(-1 - i, "name"), size, WHITE, 1);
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
