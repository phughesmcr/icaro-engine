// Origin: Icaro; Quakespasm-Spiked Quake/sbar.c
// Icaro's HUD: the player's health in the bottom left corner, and the list of
// players while +showscores is held or the level is over. Nothing here takes
// lines from the view. Messages (the notify lines and the centre print) are the
// engine's, in console.ts and gl_screen.ts. A client program's HUD
// (csprogs.dat) replaces all of it.

import {
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clCSQCConsoleCommand,
  clDrawCSQCHud,
  clDrawCSQCIntermission,
  clHasCSQCHud,
} from "../../client/csqc/cl_csqc.ts";
import { cl } from "../../client/session.ts";
import {
  drawGetCanvasScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../../ui/draw.ts";
import { scr_viewsize } from "../../ui/screen_state.ts";
import { cmdAddCommand, cmdArgv } from "../../console/cmd.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { MAX_SCOREBOARD, STAT_HEALTH } from "../../sim/engine_defs.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { comFindFile } from "../../fs/game_files.ts";
import {
  type FootprintRect,
  inputRegisterPort,
} from "../../platform/ports/input_port.ts";
import { key_menu } from "../../platform/key_codes.ts";
import { vid, vidGetPixelRatio } from "../../platform/vid_state.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import { qcServices } from "../shared/qc_services.ts";

const MARGIN = 8;
const PIC_SIZE = 24; // the face and each digit
const DIGITS = 3;
const MAX_HEALTH_SHOWN = 999;
const LOW_HEALTH = 25;

const LIST_WIDTH = 176;
const LIST_ROW = 10;
const LIST_TOP = 48;

// gfx.wad's pictures, loaded once by hudInit
const digits: ClientPic[] = new Array(10).fill(null);
const lowDigits: ClientPic[] = new Array(10).fill(null);
/** from the healthiest to the weakest */
const faces: ClientPic[] = new Array(5).fill(null);
const painFaces: ClientPic[] = new Array(5).fill(null);
let completePic: ClientPic = null;
let finalePic: ClientPic = null;

let showscores = false;

// the players' numbers, most frags first (hudSortPlayers)
const players = new Uint8Array(MAX_SCOREBOARD);

/** GameClient.initScreen */
export function hudInitScreen(): void {
  cvarRegisterVariable(scr_sbarscale);
}

// drawCachePic prints each time it misses, so a game without the picture is
// found out here
function hudLoadPic(path: string): ClientPic {
  return comFindFile(path) !== null ? qcServices.drawCachePic(path) : null;
}

/** GameClient.initHud */
export function hudInit(): void {
  for (let i = 0; i < 10; i++) {
    digits[i] = qcServices.drawPicFromWad("num_" + i);
    lowDigits[i] = qcServices.drawPicFromWad("anum_" + i);
  }
  for (let i = 0; i < 5; i++) {
    faces[i] = qcServices.drawPicFromWad("face" + (i + 1));
    painFaces[i] = qcServices.drawPicFromWad("face_p" + (i + 1));
  }
  completePic = hudLoadPic("gfx/complete.lmp");
  finalePic = hudLoadPic("gfx/finale.lmp");

  // Quakespasm-Spiked Sbar_ShowScores: the program is told; the answer is not
  cmdAddCommand("+showscores", () => {
    clCSQCConsoleCommand(cmdArgv(0));
    showscores = true;
  });
  cmdAddCommand("-showscores", () => {
    clCSQCConsoleCommand(cmdArgv(0));
    showscores = false;
  });
  inputRegisterPort({ sbarGetFootprint: hudFootprint });
}

/** GameClient.hudLines: the HUD is drawn over the view. */
export function hudLines(_size: number, _vrectScale: number): number {
  return 0;
}

/** Whether the health is on screen. Viewsize 120 hides it, as it does Quake's. */
function hudHealthShown(): boolean {
  return !clHasCSQCHud() && !cl.intermission && scr_viewsize.value < 120;
}

function hudDrawHealth() {
  let health = cl.stats[STAT_HEALTH];
  if (health < 0) health = 0;
  if (health > MAX_HEALTH_SHOWN) health = MAX_HEALTH_SHOWN;

  let face = 4 - Math.floor(health / 20);
  if (face < 0) face = 0;
  const pics = cl.time <= cl.faceanimtime ? painFaces : faces;
  const y = drawGetVirtualHeight() - MARGIN - PIC_SIZE;
  let x = MARGIN;
  if (pics[face] !== null) qcServices.drawTransPic(x, y, pics[face]);

  const nums = health <= LOW_HEALTH ? lowDigits : digits;
  let unit = health >= 100 ? 100 : health >= 10 ? 10 : 1;
  for (; unit >= 1; unit /= 10) {
    x += PIC_SIZE;
    const pic = nums[Math.floor(health / unit) % 10];
    if (pic !== null) qcServices.drawTransPic(x, y, pic);
  }
}

/** Fills `players` and returns how many there are. */
function hudSortPlayers(): number {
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
function hudDrawSmallNumber(right: number, y: number, value: number) {
  let left = Math.abs(Math.trunc(value));
  let x = right;
  do {
    x -= 8;
    qcServices.drawCharacter(x, y, 48 + left % 10); // '0'
    left = Math.floor(left / 10);
  } while (left > 0);
  if (value < 0) qcServices.drawCharacter(x - 8, y, 45); // '-'
}

/** Each player's colours, frags and name. */
function hudDrawPlayers() {
  const scores = cl.scores;
  const count = hudSortPlayers();
  if (scores.length === 0) return;

  const left = (drawGetVirtualWidth() - LIST_WIDTH) >> 1;
  for (let i = 0; i < count; i++) {
    const s = scores[players[i]];
    const y = LIST_TOP + i * LIST_ROW;
    // the shirt and pants ramps' middle shade
    qcServices.drawFill(left, y, 8, 4, (s.colors & 0xf0) + 8);
    qcServices.drawFill(left, y + 4, 8, 4, ((s.colors & 15) << 4) + 8);
    hudDrawSmallNumber(left + 40, y, s.frags);
    qcServices.drawString(left + 48, y, s.name);
  }
}

function hudDrawTitle(pic: ClientPic) {
  if (pic === null) return;
  qcServices.drawTransPic((drawGetVirtualWidth() - pic.width) >> 1, 16, pic);
}

function hudDrawContents() {
  // before the intermission test: the program draws at a cutscene too
  if (clCanDrawCSQCHud()) {
    const hasScores = clDrawCSQCHud(
      showscores,
      keyState.keyDest === key_menu,
    );
    if (hasScores === false && showscores) hudDrawPlayers();
    return;
  }
  if (cl.intermission !== 0) return;

  if (hudHealthShown()) hudDrawHealth();
  if (showscores) hudDrawPlayers();
}

/** GameClient.drawHud, on the HUD's own canvas (scr_sbarscale) */
export function hudDraw(): void {
  drawSetCanvasScale(scr_sbarscale.value);
  try {
    hudDrawContents();
  } finally {
    drawSetCanvasScale(0);
  }
}

/** GameClient.drawIntermission: the level is over. */
export function hudDrawIntermission(): void {
  drawSetCanvasScale(scr_sbarscale.value);
  try {
    if (clCanDrawCSQCScores()) {
      clDrawCSQCIntermission(showscores);
      return;
    }
    hudDrawTitle(completePic);
    if (cl.maxclients > 1) hudDrawPlayers();
  } finally {
    drawSetCanvasScale(0);
  }
}

/** GameClient.drawFinale: a title; the engine prints the QuakeC's text. */
export function hudDrawFinale(): void {
  hudDrawTitle(finalePic);
}

// THE TOUCH CONTROLS

const footprint: FootprintRect[] = [{ x: 0, y: 0, w: 0, h: 0 }];

/**
 * The area the health covers, for the touch controls to keep clear of: one
 * reused rectangle in CSS pixels from the canvas's top left, 0 by 0 when the
 * health is hidden. Called every frame.
 */
function hudFootprint(): FootprintRect[] {
  const r = footprint[0];
  if (!hudHealthShown()) {
    r.x =
      r.y =
      r.w =
      r.h =
        0;
    return footprint;
  }
  const dpr = vidGetPixelRatio();
  const scale = drawGetCanvasScale(scr_sbarscale.value);
  const bottom = Math.ceil(Math.floor(vid.height * dpr) / scale);
  const k = scale / dpr;
  r.x = MARGIN * k;
  r.y = (bottom - MARGIN - PIC_SIZE) * k;
  r.w = PIC_SIZE * (1 + DIGITS) * k;
  r.h = PIC_SIZE * k;
  return footprint;
}
