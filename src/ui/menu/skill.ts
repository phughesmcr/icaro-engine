// Origin: Ironwail Quake/menu.c
// the difficulty a single-player map starts at

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { skill } from "../../sim/rules_cvars.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { mEndLocalGame } from "./dispatch.ts";
import {
  mDrawCharacter,
  menuRoom,
  mFill,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import {
  m_none,
  m_skill,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";

// Ironwail's menu is four pictures; these are text rows like the join-failed
// screen's, which a finger, a mouse and a gamepad reach alike.
const SKILL_NAMES = ["Easy", "Normal", "Hard", "Nightmare"] as const;
const TOP = 56;

let mapName = "";
let goBack: () => void = () => {};
let cursor = 1;

/**
 * Starts a single-player game on a map at the current skill, as the Levels
 * menu does for a game with no skills.
 */
export function mLaunchMap(name: string, level: number | null = null): void {
  setKeyDest(key_game);
  menuState.mState = m_none;
  qcServices.inRequestPointerLock();
  mEndLocalGame();
  cbufAddText("maxplayers 1\n");
  cbufAddText("deathmatch 0\n");
  cbufAddText("coop 0\n");
  cbufAddText("campaign 0\n");
  // the map command reads the skill
  if (level !== null) cbufAddText("skill " + level + "\n");
  cbufAddText('map "' + name + '"\n');
}

/**
 * Asks for the skill, then starts the map. back opens the menu Escape returns
 * to. The cursor starts on the current skill.
 * @see Ironwail Quake/menu.c M_Menu_Skill_f
 */
export function mMenuSkillF(map: string, back: () => void): void {
  mapName = map;
  goBack = back;
  cursor = Math.min(3, Math.max(0, Math.trunc(skill.value)));
  setKeyDest(key_menu);
  menuState.mState = m_skill;
  menuState.mEntersound = true;
}

function mChoose(row: number): void {
  qcServices.sLocalSound("misc/menu2.wav");
  mLaunchMap(mapName, row);
}

function mSkillKey(key: number): void {
  switch (key) {
    case K_ESCAPE:
      qcServices.sLocalSound("misc/menu2.wav");
      goBack();
      break;
    case K_UPARROW:
    case K_DOWNARROW: {
      qcServices.sLocalSound("misc/menu1.wav");
      const count = SKILL_NAMES.length;
      cursor = (cursor + (key === K_DOWNARROW ? 1 : count - 1)) % count;
      break;
    }
    case K_ENTER:
      mChoose(cursor);
      break;
  }
}

function mSkillDraw(): void {
  const title = "Select Skill";
  mPrintWhite((320 - title.length * 8) >> 1, 24, title);
  const name = mapName.length > 36 ? mapName.slice(0, 36) : mapName;
  mPrint((320 - name.length * 8) >> 1, 36, name);

  const height = menuRoom.row;
  menuRoom.bottom = Math.max(200, TOP + SKILL_NAMES.length * height);
  for (let row = 0; row < SKILL_NAMES.length; row++) {
    const top = TOP + row * height;
    const text = top + ((height - 8) >> 1);
    mFill(52, top + 1, 216, height - 2, 0);
    mPrintWhite(80, text, SKILL_NAMES[row]);
    if (row === cursor) {
      mDrawCharacter(
        64,
        text,
        12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
      );
    }
  }
}

export const skillScreen: MenuScreen = mScreen({
  draw: mSkillDraw,
  key: mSkillKey,
  rowAt: (vy) => mRowAt(vy, TOP, menuRoom.row, SKILL_NAMES.length),
  hover: (row) => {
    cursor = row;
  },
  click: (row) => {
    cursor = row;
    mChoose(row);
  },
  cursor: () => cursor,
  rows: () =>
    SKILL_NAMES.map((label) => mRow("skill." + label.toLowerCase(), label)),
});
