// Origin: WinQuake/gl_screen.c; QuakeSpasm Quake/gl_screen.c; QuakeSpasm Quake/console.c; Ironwail Quake/gl_screen.c
// The screen cvars: fov and zoom, console speed, centre print, the
// overlays and the canvas scales (registered by scrInit in screen.ts)

import { URL_SAFE } from "../../platform/trust.ts";

export const scr_fov = {
  name: "fov",
  string: "90",
  value: 90,
  archive: true,
  flags: URL_SAFE,
};
// Ironwail gl_screen.c: the +zoom fov (10 to 170) and how much of the way
// there a second takes (0 or less: at once)
export const scr_zoomfov = {
  name: "zoom_fov",
  string: "30",
  value: 30,
  archive: true,
};
export const scr_zoomspeed = {
  name: "zoom_speed",
  string: "8",
  value: 8,
  archive: true,
};
// QuakeSpasm's default (gl_screen.c); Ironwail has 2000 and id 300.
export const scr_conspeed = {
  name: "scr_conspeed",
  string: "500",
  value: 500,
  archive: true,
  flags: URL_SAFE,
};
export const scr_centertime = {
  name: "scr_centertime",
  string: "2",
  value: 2,
  flags: URL_SAFE,
};
export const scr_showram = { name: "showram", string: "1", value: 1 };
export const scr_showturtle = {
  name: "showturtle",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const scr_showpause = {
  name: "showpause",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const scr_printspeed = {
  name: "scr_printspeed",
  string: "8",
  value: 8,
  flags: URL_SAFE,
};
export const gl_triplebuffer = {
  name: "gl_triplebuffer",
  string: "1",
  value: 1,
  archive: true,
};
// FitzQuake/QuakeSpasm cvars (QS gl_screen.c)
export const scr_showfps = {
  name: "scr_showfps",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
/**
 * Whether +showscores is held, kept by the game's status bar (sbarState lives
 * in the game layer, which the screen may not import). The clock shows with
 * the scores.
 */
export const scrScores = { held: false };

export const scr_clock = {
  name: "scr_clock",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// Ironwail's console canvas scale. Deviation: Ironwail defaults it to 1; 0
// here keeps the automatic UI scale, which fits the console to the screen
// (canvas.ts drawGetCanvasScale), where 1 draws it at one physical pixel per
// pixel.
export const scr_conscale = {
  name: "scr_conscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// FitzQuake/Ironwail CANVAS_CROSSHAIR scale. Deviation as for scr_conscale:
// Ironwail defaults it to 1; 0 here draws the crosshair at the UI scale.
export const scr_crosshairscale = {
  name: "scr_crosshairscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// FitzQuake/Ironwail (console.c): 1 logs centerprints to the console between
// bars, outside deathmatch; 2 also in deathmatch; 0 logs nothing, as id's.
// Defaults to 1, as in QuakeSpasm and Ironwail (center_print.ts
// conLogCenterPrint).
export const con_logcenterprint = {
  name: "con_logcenterprint",
  string: "1",
  value: 1,
  flags: URL_SAFE,
}; //johnfitz
// 2021 re-release (Ironwail gl_screen.c); its quake.rc sets it to 1. In
// Ironwail it word-wraps centerprints (SCR_CenterPrint).
export const scr_usekfont = { name: "scr_usekfont", string: "0", value: 0 };
