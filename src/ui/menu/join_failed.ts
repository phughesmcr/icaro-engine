// Origin: Icaro
// the screen a failed room join shows: what happened in plain words, and what
// to do next. A room whose host may be back is joined again every few seconds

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
import type { JoinFailure } from "../../net/framing.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  M_BIG_ROW,
  mBigRowAt,
  mDrawBigRow,
  mDrawCharacter,
  mPrint,
  mPrintWhite,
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
const CHOICES_Y = 96;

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

let failure: JoinFailure = { host: "", kind: "ended" };
let backState = menuState.mState;
let cursor = 0;
/** When to join again (hostTiming.realtime), or Infinity while a join runs */
let retryAt = Infinity;

/** The rows' labels; the launcher's only where the page has one */
function mChoices(): string[] {
  return cmdExists(LAUNCHER_COMMAND) ?
    ["Host a new room", "Back to the launcher"] :
    ["Host a new room"];
}

/** Shows what went wrong; back is the menu state Escape returns to */
export function mMenuJoinFailedF(
  what: JoinFailure,
  back: typeof menuState.mState,
): void {
  // a retry that failed keeps the cursor and where Escape goes
  const retried = menuState.mState === m_joinfailed && retryAt === Infinity &&
    failure.kind === "away" && failure.host === what.host;
  if (retried === false) {
    backState = back;
    cursor = 0;
    menuState.mEntersound = true;
  }
  failure = what;
  retryAt = what.kind === "away" ?
    hostTiming.realtime + RETRY_SECONDS :
    Infinity;
  setKeyDest(key_menu);
  menuState.mState = m_joinfailed;
}

/** Ends a join still in flight, so that leaving the screen leaves the room */
function mStopRetrying(): void {
  if (failure.kind === "away" && retryAt === Infinity) {
    cbufAddText("disconnect\n");
  }
}

function mChoose(row: number): void {
  qcServices.sLocalSound("misc/menu2.wav");
  mStopRetrying();
  if (row === 0) {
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
      mStopRetrying();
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

// The retry runs from the draw: it stops with the screen
function mRetry(): void {
  if (failure.kind !== "away") return;
  if (cls.state === ca_connected) {
    setKeyDest(key_game);
    menuState.mState = m_none;
  } else if (hostTiming.realtime >= retryAt) {
    retryAt = Infinity;
    cbufAddText('connect "' + failure.host + '"\n');
  }
}

function mJoinFailedDraw(): void {
  mRetry();
  if (menuState.mState !== m_joinfailed) return;

  const [title, ...lines] = JOIN_FAILED_TEXT[failure.kind];
  mPrintWhite((320 - title.length * 8) >> 1, 24, title);
  for (let i = 0; i < lines.length; i++) {
    mPrint((320 - lines[i].length * 8) >> 1, 48 + i * 12, lines[i]);
  }

  const choices = mChoices();
  for (let row = 0; row < choices.length; row++) {
    const top = CHOICES_Y + row * M_BIG_ROW;
    mDrawBigRow(top);
    mPrintWhite(80, top + 8, choices[row]);
    if (row === cursor) {
      mDrawCharacter(
        64,
        top + 8,
        12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
      );
    }
  }
}

export const joinFailedScreen: MenuScreen = mScreen({
  draw: mJoinFailedDraw,
  key: mJoinFailedKey,
  rowAt: (vy) => mBigRowAt(vy, CHOICES_Y, 0, mChoices().length),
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
    mRow("joinfailed.reason", JOIN_FAILED_TEXT[failure.kind].join(" ")),
  ],
});
