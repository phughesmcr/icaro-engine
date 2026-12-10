// Origin: Icaro
// Icaro's HUD: the player's health in the bottom left corner, and the list of
// players while +showscores is held or the level is over. Nothing here takes
// lines from the view. Messages (the notify lines and the centre print) are the
// engine's, in console.ts and gl_screen.ts. A client program's HUD
// (csprogs.dat) replaces all of it.

import {
  CL_CanDrawCSQCHud,
  CL_CanDrawCSQCScores,
  CL_DrawCSQCHud,
  CL_DrawCSQCIntermission,
  CL_HasCSQCHud,
} from "../../core/client/cl_csqc.ts";
import { cl } from "../../core/client/client.ts";
import {
  Draw_GetCanvasScale,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_SetCanvasScale,
} from "../../core/draw/gl_draw.ts";
import { scr_viewsize } from "../../core/draw/gl_screen.ts";
import { Cmd_AddCommand } from "../../core/console/cmd.ts";
import { Cvar_RegisterVariable } from "../../core/console/cvar.ts";
import { MAX_SCOREBOARD, STAT_HEALTH } from "../../core/common/engine_defs.ts";
import type { ClientPic } from "../../core/game/game_module.ts";
import { key_state } from "../../core/keys/key_state.ts";
import { key_menu } from "../../core/keys/keys.ts";
import { COM_FindFile } from "../../core/pak/pak.ts";
import {
  type FootprintRect,
  INPUT_RegisterPort,
} from "../../platform/ports/input_port.ts";
import { vid, VID_GetPixelRatio } from "../../platform/vid_state.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import { qc_services } from "../shared/qc_services.ts";

const MARGIN = 8;
const PIC_SIZE = 24; // the face and each digit
const DIGITS = 3;
const MAX_HEALTH_SHOWN = 999;
const LOW_HEALTH = 25;

const LIST_WIDTH = 176;
const LIST_ROW = 10;
const LIST_TOP = 48;

// gfx.wad's pictures, loaded once by HUD_Init
const digits: ClientPic[] = new Array(10).fill(null);
const low_digits: ClientPic[] = new Array(10).fill(null);
/** from the healthiest to the weakest */
const faces: ClientPic[] = new Array(5).fill(null);
const pain_faces: ClientPic[] = new Array(5).fill(null);
let complete_pic: ClientPic = null;
let finale_pic: ClientPic = null;

let showscores = false;

// the players' numbers, most frags first (HUD_SortPlayers)
const players = new Uint8Array(MAX_SCOREBOARD);

/** GameClient.initScreen */
export function HUD_InitScreen(): void {
  Cvar_RegisterVariable(scr_sbarscale);
}

// Draw_CachePic prints each time it misses, so a game without the picture is
// found out here
function HUD_LoadPic(path: string): ClientPic {
  return COM_FindFile(path) !== null ? qc_services.Draw_CachePic(path) : null;
}

/** GameClient.initHud */
export function HUD_Init(): void {
  for (let i = 0; i < 10; i++) {
    digits[i] = qc_services.Draw_PicFromWad("num_" + i);
    low_digits[i] = qc_services.Draw_PicFromWad("anum_" + i);
  }
  for (let i = 0; i < 5; i++) {
    faces[i] = qc_services.Draw_PicFromWad("face" + (i + 1));
    pain_faces[i] = qc_services.Draw_PicFromWad("face_p" + (i + 1));
  }
  complete_pic = HUD_LoadPic("gfx/complete.lmp");
  finale_pic = HUD_LoadPic("gfx/finale.lmp");

  Cmd_AddCommand("+showscores", () => {
    showscores = true;
  });
  Cmd_AddCommand("-showscores", () => {
    showscores = false;
  });
  INPUT_RegisterPort({ sbarGetFootprint: HUD_Footprint });
}

/** GameClient.hudLines: the HUD is drawn over the view. */
export function HUD_Lines(_size: number, _vrectScale: number): number {
  return 0;
}

/** Whether the health is on screen. Viewsize 120 hides it, as it does Quake's. */
function HUD_HealthShown(): boolean {
  return !CL_HasCSQCHud() && !cl.intermission && scr_viewsize.value < 120;
}

function HUD_DrawHealth() {
  let health = cl.stats[STAT_HEALTH];
  if (health < 0) health = 0;
  if (health > MAX_HEALTH_SHOWN) health = MAX_HEALTH_SHOWN;

  let face = 4 - Math.floor(health / 20);
  if (face < 0) face = 0;
  const pics = cl.time <= cl.faceanimtime ? pain_faces : faces;
  const y = Draw_GetVirtualHeight() - MARGIN - PIC_SIZE;
  let x = MARGIN;
  if (pics[face] !== null) qc_services.Draw_TransPic(x, y, pics[face]);

  const nums = health <= LOW_HEALTH ? low_digits : digits;
  let unit = health >= 100 ? 100 : health >= 10 ? 10 : 1;
  for (; unit >= 1; unit /= 10) {
    x += PIC_SIZE;
    const pic = nums[Math.floor(health / unit) % 10];
    if (pic !== null) qc_services.Draw_TransPic(x, y, pic);
  }
}

/** Fills `players` and returns how many there are. */
function HUD_SortPlayers(): number {
  const scores = cl.scores;
  if (scores.length === 0) return 0;

  let count = 0;
  for (let i = 0; i < cl.maxclients && i < MAX_SCOREBOARD; i++) {
    if (scores[i].name === "") continue;
    let at = count++;
    while (at > 0 && scores[players[at - 1]].frags < scores[i].frags) {
      players[at] = players[at - 1];
      at--;
    }
    players[at] = i;
  }
  return count;
}

// A whole number that ends left of `right`, in the console's characters
function HUD_DrawSmallNumber(right: number, y: number, value: number) {
  let left = Math.abs(Math.trunc(value));
  let x = right;
  do {
    x -= 8;
    qc_services.Draw_Character(x, y, 48 + left % 10); // '0'
    left = Math.floor(left / 10);
  } while (left > 0);
  if (value < 0) qc_services.Draw_Character(x - 8, y, 45); // '-'
}

/** Each player's colours, frags and name. */
function HUD_DrawPlayers() {
  const scores = cl.scores;
  const count = HUD_SortPlayers();
  if (scores.length === 0) return;

  const left = (Draw_GetVirtualWidth() - LIST_WIDTH) >> 1;
  for (let i = 0; i < count; i++) {
    const s = scores[players[i]];
    const y = LIST_TOP + i * LIST_ROW;
    // the shirt and pants ramps' middle shade
    qc_services.Draw_Fill(left, y, 8, 4, (s.colors & 0xf0) + 8);
    qc_services.Draw_Fill(left, y + 4, 8, 4, ((s.colors & 15) << 4) + 8);
    HUD_DrawSmallNumber(left + 40, y, s.frags);
    qc_services.Draw_String(left + 48, y, s.name);
  }
}

function HUD_DrawTitle(pic: ClientPic) {
  if (pic === null) return;
  qc_services.Draw_TransPic((Draw_GetVirtualWidth() - pic.width) >> 1, 16, pic);
}

function HUD_DrawContents() {
  // before the intermission test: the program draws at a cutscene too
  if (CL_CanDrawCSQCHud()) {
    const hasScores = CL_DrawCSQCHud(
      showscores,
      key_state.key_dest === key_menu,
    );
    if (hasScores === false && showscores) HUD_DrawPlayers();
    return;
  }
  if (cl.intermission !== 0) return;

  if (HUD_HealthShown()) HUD_DrawHealth();
  if (showscores) HUD_DrawPlayers();
}

/** GameClient.drawHud, on the HUD's own canvas (scr_sbarscale) */
export function HUD_Draw(): void {
  Draw_SetCanvasScale(scr_sbarscale.value);
  try {
    HUD_DrawContents();
  } finally {
    Draw_SetCanvasScale(0);
  }
}

/** GameClient.drawIntermission: the level is over. */
export function HUD_DrawIntermission(): void {
  Draw_SetCanvasScale(scr_sbarscale.value);
  try {
    if (CL_CanDrawCSQCScores()) {
      CL_DrawCSQCIntermission(showscores);
      return;
    }
    HUD_DrawTitle(complete_pic);
    if (cl.maxclients > 1) HUD_DrawPlayers();
  } finally {
    Draw_SetCanvasScale(0);
  }
}

/** GameClient.drawFinale: a title; the engine prints the QuakeC's text. */
export function HUD_DrawFinale(): void {
  HUD_DrawTitle(finale_pic);
}

// THE TOUCH CONTROLS

const footprint: FootprintRect[] = [{ x: 0, y: 0, w: 0, h: 0 }];

/**
 * The area the health covers, for the touch controls to keep clear of: one
 * reused rectangle in CSS pixels from the canvas's top left, 0 by 0 when the
 * health is hidden. Called every frame.
 */
export function HUD_Footprint(): FootprintRect[] {
  const r = footprint[0];
  if (!HUD_HealthShown()) {
    r.x =
      r.y =
      r.w =
      r.h =
        0;
    return footprint;
  }
  const dpr = VID_GetPixelRatio();
  const scale = Draw_GetCanvasScale(scr_sbarscale.value);
  const bottom = Math.ceil(Math.floor(vid.height * dpr) / scale);
  const k = scale / dpr;
  r.x = MARGIN * k;
  r.y = (bottom - MARGIN - PIC_SIZE) * k;
  r.w = PIC_SIZE * (1 + DIGITS) * k;
  r.h = PIC_SIZE * k;
  return footprint;
}
