// Origin: Icaro
// the players screen: the host of a room hosted in this browser picks a guest
// and, after a yes/no prompt, removes them with the `kick` command

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { localServer } from "../../host/local_server.ts";
import { cl, clSlotDepartures, type Scoreboard } from "../../client/session.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { MAX_SCOREBOARD } from "../../sim/limits.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { scrModalMessage } from "../screen/modal.ts";
import { mInviteCode } from "./invite.ts";
import { mPrintWhite } from "./draw.ts";
import {
  m_players,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";

/** Characters of a row's label that fit in a big row */
const LABEL_CHARS = 30;
const NOBODY = "No other players yet";

/** The listed players' slots, in slot order, as mList last read them */
const slots = new Uint8Array(MAX_SCOREBOARD);
/** The first row shown */
// The player under the cursor, none while pickSlot is -1. A slot alone
// doesn't say who is in it: it can change hands between two frames.
let pickSlot = -1;
let pickDepartures = 0;
let pickEntry: Scoreboard | null = null;
let status = "";
let goBack = (): void => {};

/** Whether this page hosts a room, so has players it may remove */
export function mPlayersHost(): boolean {
  const server = localServer();
  return server.active && server.maxClients > 1 && mInviteCode() !== null;
}

/** Fills slots with the other players and returns how many there are */
function mList(): number {
  const own = cl.playerentity - 1;
  if (own < 0 || mPlayersHost() === false) return 0;
  let count = 0;
  for (let i = 0; i < cl.scores.length; i++) {
    if (i !== own && cl.scores[i].name !== "") slots[count++] = i;
  }
  return count;
}

/** Puts the cursor on the player in slot */
function mPick(slot: number): void {
  pickSlot = slot;
  pickDepartures = clSlotDepartures[slot];
  pickEntry = cl.scores[slot];
}

/**
 * Whether slot still holds who it held when departures and entry were read. A
 * level change makes new entries, and the server may clear the news of a leave
 * while it sends them, so nothing is taken on trust after one.
 */
function mSamePlayer(
  slot: number,
  departures: number,
  entry: Scoreboard | null,
): boolean {
  return cl.scores[slot] === entry && entry.name !== "" &&
    clSlotDepartures[slot] === departures;
}

/**
 * The cursor's row among the count in slots, or -1. It follows its player
 * through a rename and is dropped when they leave.
 */
function mCursorRow(count: number): number {
  if (pickSlot < 0) return -1;
  for (let row = 0; row < count; row++) {
    if (slots[row] !== pickSlot) continue;
    if (mSamePlayer(pickSlot, pickDepartures, pickEntry)) return row;
    break;
  }
  pickSlot = -1;
  return -1;
}

/** Opens the screen; back is where Escape goes */
export function mMenuPlayersF(back: () => void): void {
  if (mPlayersHost() === false) return;
  goBack = back;
  status = "";
  pickSlot = -1;
  if (mList() > 0) mPick(slots[0]);
  setKeyDest(key_menu);
  menuState.mState = m_players;
  menuState.mEntersound = true;
}

/**
 * A name as plain text, for the prompt and the screen reader: Quake's gold and
 * red glyphs (bytes 128 to 255, and the gold digits and brackets) read as the
 * characters they look like
 */
function mPlainName(name: string): string {
  let text = "";
  for (let i = 0; i < name.length; i++) {
    let c = name.charCodeAt(i) & 127;
    if (c >= 18 && c <= 27) c += 48 - 18; // '0' to '9'
    else if (c === 16 || c === 17) c += 91 - 16; // '[' and ']'
    text += c >= 32 && c < 127 ? String.fromCharCode(c) : " ";
  }
  return text.trim() || "(no name)";
}

/** The slot's number, as `status` has it, tells equal names apart */
function mLabel(slot: number, name: string): string {
  return "#" + (slot + 1) + " " + name;
}

function mConfirm(): void {
  const slot = pickSlot;
  const departures = pickDepartures;
  const entry = pickEntry;
  status = "";
  // a second tap of the one that opened the prompt doesn't answer it
  menuState.mModalTime = hostTiming.realtime;
  scrModalMessage(
    "Remove this player from the room?\n" +
      mLabel(slot, mPlainName(cl.scores[slot].name)) + "\n",
    (yes) => {
      if (yes === false) return;
      if (
        mPlayersHost() === false || !mSamePlayer(slot, departures, entry)
      ) {
        status = "That player has left";
        return;
      }
      // by slot alone: the guest chooses the name
      cbufAddText("kick # " + (slot + 1) + "\n");
    },
  );
}

function mPlayersKey(key: number): void {
  const count = mList();
  const row = mCursorRow(count);
  switch (key) {
    case K_ESCAPE:
      goBack();
      break;
    case K_UPARROW:
    case K_DOWNARROW: {
      if (count === 0) break;
      qcServices.sLocalSound("misc/menu1.wav");
      const step = key === K_DOWNARROW ? 1 : -1;
      // with no cursor, down takes the first row and up the last
      const from = row < 0 && step < 0 ? 0 : row;
      mPick(slots[(from + step + count) % count]);
      status = "";
      break;
    }
    case K_ENTER:
      if (row < 0) break;
      qcServices.sLocalSound("misc/menu2.wav");
      mConfirm();
      break;
  }
}

function mPlayersDrawRow(i: number, y: number): void {
  const name = cl.scores[slots[i]].name;
  // as it is, so that a coloured name keeps its colours
  mPrintWhite(
    68,
    y,
    mLabel(slots[i], name.trim() === "" ? "(no name)" : name)
      .slice(0, LABEL_CHARS),
  );
}

function mPlayersDrawFooter(y: number): void {
  const text = mList() === 0 ? NOBODY : status;
  mPrintWhite((320 - text.length * 8) >> 1, y, text);
}

export const playersScreen: MenuScreen = mScreen({
  key: mPlayersKey,
  big: {
    title: () => "Remove a player",
    count: mList,
    drawRow: mPlayersDrawRow,
    cursorX: 56,
    footerHeight: 10,
    drawFooter: mPlayersDrawFooter,
    always: true,
  },
  hover: (row) => {
    mPick(slots[row]);
  },
  click: (row) => {
    mPick(slots[row]);
    mPlayersKey(K_ENTER);
  },
  cursor: () => mCursorRow(mList()),
  rows: () => {
    const count = mList();
    const rows = [];
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      rows.push(
        mRow(
          "players.slot" + (slot + 1),
          mLabel(slot, mPlainName(cl.scores[slot].name)),
        ),
      );
    }
    if (count === 0) rows.push(mRow("players.none", NOBODY));
    if (status !== "") rows.push(mRow("players.status", status));
    return rows;
  },
});
