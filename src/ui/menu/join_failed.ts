// Origin: Icaro
// the screen a failed join shows: what happened in plain words, and what to do
// next. A room whose host may be back is joined again every few seconds

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { cbufAddText, cmdExists } from "../../console/cmd.ts";
import { ca_connected } from "../../host/client_port.ts";
import { cls } from "../../client/session.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import type { JoinFailure, JoinStep } from "../../net/framing.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  mDrawCharacter,
  menuRoom,
  mFill,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import { mMenuGameOptionsF } from "./gameoptions.ts";
import { LAUNCHER_COMMAND } from "./quit.ts";
import {
  m_joinfailed,
  m_multiplayer,
  m_none,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";

/** Seconds between joins of a room whose host is away */
const RETRY_SECONDS = 5;
const CHOICES_Y = 112;

/** Title, then lines of at most 40 characters */
const JOIN_FAILED_TEXT = {
  ended: [
    "This room has ended",
    "The host has left, or the",
    "room code is wrong.",
  ],
  away: [
    "Waiting for the host",
    "The host has lost the connection.",
    "Trying again every few seconds.",
  ],
} as const;

/** What failed, then one thing to try */
const STEP_TEXT: Record<JoinStep, readonly string[]> = {
  lobby: ["Couldn't reach the lobby.", "Check your internet connection."],
  // the lobby's own words follow, and say what to do
  refused: ["The lobby turned the join down:"],
  check: [
    "The robot check did not pass.",
    "Turn off content blockers and retry.",
  ],
  host: ["The host did not answer.", "Ask the host to keep the game open."],
  direct: [
    "No direct connection to the host.",
    "Try another network, such as Wi-Fi.",
  ],
  data: [
    "The game data doesn't fit the room.",
    "Add the host's files in the launcher.",
  ],
};

let failure: JoinFailure = { host: "", kind: "ended" };
/** The error's own words, for the steps that show them */
let detail = "";
let backState = menuState.mState;
let cursor = 0;
/** Whether a join from this screen is running */
let joining = false;
/** When to join an away host's room again (hostTiming.realtime) */
let retryAt = Infinity;

/** The title, then the lines under it */
function mText(): readonly string[] {
  if (failure.kind !== "failed") return JOIN_FAILED_TEXT[failure.kind];
  const step = failure.step ?? "lobby";
  const own = step === "refused" || step === "data" ?
    detail.match(/.{1,40}(?: |$)|.{40}/g)?.slice(0, 3) ?? [] :
    [];
  return [
    joining ? "Joining the room..." : "Couldn't join the room",
    ...STEP_TEXT[step],
    ...own,
  ];
}

/** The rows' labels; the launcher's only where the page has one */
function mChoices(): string[] {
  const choices = ["Host a new room"];
  if (failure.kind === "failed") choices.unshift("Try again");
  if (cmdExists(LAUNCHER_COMMAND)) choices.push("Back to the launcher");
  return choices;
}

/** Joins the room again, keeping this screen up until it's in */
function mJoinAgain(): void {
  joining = true;
  retryAt = Infinity;
  cbufAddText('connect "' + failure.host + '"\n');
}

/** Shows what went wrong; back is the menu state Escape returns to */
export function mMenuJoinFailedF(
  what: JoinFailure,
  reason: string,
  back: typeof menuState.mState,
): void {
  // a join from this screen that failed keeps where Escape goes, and, if it
  // shows the same choices, the cursor
  const again = menuState.mState === m_joinfailed && joining &&
    failure.host === what.host;
  if (again === false) {
    backState = back;
    menuState.mEntersound = true;
  }
  if (again === false || failure.kind !== what.kind) cursor = 0;
  failure = what;
  detail = reason;
  joining = false;
  retryAt = what.kind === "away" ?
    hostTiming.realtime + RETRY_SECONDS :
    Infinity;
  setKeyDest(key_menu);
  menuState.mState = m_joinfailed;
}

/** Ends a join still in flight, so that leaving the screen leaves the room */
function mStopJoining(): void {
  if (joining) cbufAddText("disconnect\n");
  joining = false;
}

function mChoose(row: number): void {
  const choice = mChoices()[row];
  qcServices.sLocalSound("misc/menu2.wav");
  if (choice === "Try again") {
    if (joining === false) mJoinAgain();
    return;
  }
  mStopJoining();
  if (choice === "Host a new room") {
    menuState.mReturnReason = "";
    mMenuGameOptionsF();
  } else {
    cbufAddText(LAUNCHER_COMMAND + "\n");
  }
}

function mJoinFailedKey(key: number): void {
  const count = mChoices().length;
  switch (key) {
    case K_ESCAPE:
      mStopJoining();
      menuState.mReturnReason = "";
      if (backState === m_multiplayer) menuGame.mMenuMultiPlayerF();
      else menuState.mState = backState;
      break;
    case K_UPARROW:
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      cursor = (cursor + (key === K_DOWNARROW ? 1 : count - 1)) % count;
      break;
    case K_ENTER:
      mChoose(cursor);
      break;
  }
}

// The join runs on from the draw: it stops with the screen
function mRetry(): void {
  if (joining && cls.state === ca_connected) {
    joining = false;
    setKeyDest(key_game);
    menuState.mState = m_none;
  } else if (hostTiming.realtime >= retryAt) {
    mJoinAgain();
  }
}

function mJoinFailedDraw(): void {
  mRetry();
  if (menuState.mState !== m_joinfailed) return;

  const [title, ...lines] = mText();
  mPrintWhite((320 - title.length * 8) >> 1, 24, title);
  for (let i = 0; i < lines.length; i++) {
    mPrint((320 - lines[i].length * 8) >> 1, 44 + i * 12, lines[i]);
  }

  const choices = mChoices();
  const height = menuRoom.row;
  menuRoom.bottom = Math.max(200, CHOICES_Y + choices.length * height);
  for (let row = 0; row < choices.length; row++) {
    const top = CHOICES_Y + row * height;
    const text = top + ((height - 8) >> 1);
    mFill(52, top + 1, 260, height - 2, 0);
    mPrintWhite(80, text, choices[row]);
    if (row === cursor) {
      mDrawCharacter(
        64,
        text,
        12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
      );
    }
  }
}

export const joinFailedScreen: MenuScreen = mScreen({
  draw: mJoinFailedDraw,
  key: mJoinFailedKey,
  rowAt: (vy) => mRowAt(vy, CHOICES_Y, menuRoom.row, mChoices().length),
  hover: (row) => {
    cursor = row;
  },
  click: (row) => {
    cursor = row;
    mChoose(row);
  },
  cursor: () => cursor,
  rows: () => [
    ...mChoices().map((label, row) => mRow("joinfailed." + row, label)),
    mRow("joinfailed.reason", mText().join(" ")),
  ],
});
