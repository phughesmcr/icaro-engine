// Origin: Icaro
// the invite screen: the room's link as a QR code, the room code as text, and a
// row that shares the link

import { generate } from "lean-qr";
import {
  K_ENTER,
  K_ESCAPE,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import {
  type ShareResult,
  shellPort,
} from "../../platform/ports/shell_port.ts";
import { sysPageURL } from "../../platform/sys.ts";
import { cmdFromServer } from "../../console/cmd.ts";
import { conPrintf } from "../../console/console.ts";
import { SIGNONS } from "../../host/client_port.ts";
import { cls } from "../../client/session.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { scrCenterPrint } from "../screen/center_print.ts";
import { mMainContinue } from "./main.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import {
  mDrawCharacter,
  menuRoom,
  mFill,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import {
  getKeyDest,
  m_invite,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";

const QR_TOP = 20;
const QR_SIZE = 140;
const QR_MARGIN = 4; // light modules around the code, which scanners need
const SHARE_TOP = 178;
/** Seconds after it closes in which a remote server can't open it again */
const SERVER_PAUSE = 5;
const LIGHT = 15; // palette colours
const DARK = 0;

const SHARE_STATUS: Record<ShareResult, string> = {
  shared: "",
  cancelled: "",
  copied: "Link copied",
  refused: "Can't share here: use the code above",
};

let code = "";
let link = "";
let status = "";
let goBack = (): void => {};
/** When it was last on screen, in hostTiming.realtime */
let shownAt = -Infinity;
/** The QR code's width in modules, its margin included */
let qrWidth = 0;
/** Its dark runs: x, y and length of each, in modules */
let qrRuns: number[] = [];

/** The code of the room this page is in, from its address, or null */
export function mInviteCode(): string | null {
  return new URLSearchParams(globalThis.location?.search).get("room");
}

/** Opens the screen for the room this page is in; back is where Escape goes */
export function mMenuInviteF(back: () => void): void {
  const room = mInviteCode();
  if (room === null) return;
  code = room;
  link = sysPageURL(room);
  status = "";
  goBack = back;
  shownAt = hostTiming.realtime;
  mEncode();
  setKeyDest(key_menu);
  menuState.mState = m_invite;
  menuState.mEntersound = true;
}

/**
 * The `menu_invite` command, for a map's trigger_invite. A remote server may run
 * it, so it can only show this page's own link, and only to somebody who is
 * playing: not over the console, the chat or a menu, not while they connect or in
 * a demo, and not again as soon as they close it. A host's own server is held to
 * all but the last: its text can't be told from what the host types.
 */
export function mMenuInviteCommandF(): void {
  if (cls.demoplayback === true) return;
  if (getKeyDest() !== key_game || cls.signon !== SIGNONS) {
    if (cmdFromServer() === false) {
      conPrintf("menu_invite works only while you play\n");
    }
    return;
  }

  if (mInviteCode() === null) {
    scrCenterPrint("There is no room to invite to yet\nHost one from the menu");
    return;
  }
  if (
    cmdFromServer() === true && hostTiming.realtime - shownAt < SERVER_PAUSE
  ) return;
  mMenuInviteF(mMainContinue);
}

function mEncode(): void {
  const qr = generate(link);
  qrWidth = qr.size + 2 * QR_MARGIN;
  qrRuns = [];
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (!qr.get(x, y)) continue;
      const start = x;
      while (qr.get(x, y)) x++; // false past the edge
      qrRuns.push(start + QR_MARGIN, y + QR_MARGIN, x - start);
    }
  }
}

function mPrintCentred(y: number, text: string, white = false): void {
  (white ? mPrintWhite : mPrint)((320 - text.length * 8) / 2, y, text);
}

function mInviteDraw(): void {
  shownAt = hostTiming.realtime;
  mPrintCentred(8, "Invite friends", true);

  const scale = QR_SIZE / qrWidth;
  const left = (320 - QR_SIZE) / 2;
  mFill(left, QR_TOP, QR_SIZE, QR_SIZE, LIGHT);
  for (let i = 0; i < qrRuns.length; i += 3) {
    mFill(
      left + qrRuns[i] * scale,
      QR_TOP + qrRuns[i + 1] * scale,
      qrRuns[i + 2] * scale,
      scale,
      DARK,
    );
  }

  mPrintCentred(166, "Room code: " + code, true);
  mPrintCentred(SHARE_TOP, "Share link");
  mDrawCharacter(
    104,
    SHARE_TOP,
    12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
  );
  mPrintCentred(190, status, true);
}

function mInviteKey(key: number): void {
  if (key === K_ESCAPE) {
    goBack();
  } else if (key === K_ENTER) {
    qcServices.sLocalSound("misc/menu2.wav");
    // straight from the key press or tap, which the browser asks for
    shellPort.shareLink(link).then((result) => {
      status = SHARE_STATUS[result];
    });
  }
}

export const inviteScreen: MenuScreen = mScreen({
  draw: mInviteDraw,
  key: mInviteKey,
  rowAt: (vy) => {
    const height = touchMenuShown() ? menuRoom.row : 16;
    return mRowAt(vy, SHARE_TOP + 4 - height / 2, height, 1);
  },
  click: () => mInviteKey(K_ENTER),
  cursor: () => 0,
  rows: () => {
    const rows = [
      mRow("invite.share", "Share link"),
      mRow("invite.code", "Room code", "button", code),
      mRow("invite.link", "Link", "button", link),
    ];
    if (status.length !== 0) rows.push(mRow("invite.status", status));
    return rows;
  },
});
