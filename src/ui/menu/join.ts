// Origin: Icaro; WinQuake/menu.c
// the Join Game menu (menu.c's LAN config): the game's official servers, the
// lobby's room list, a room code, and where a failed connection goes back to

import { cbufAddText } from "../../console/cmd.ts";
import { conPrintf } from "../../console/console.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { sysPageReplaceURL, sysPageURL } from "../../platform/sys.ts";
import {
  mDrawCharacter,
  mDrawPic,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { mInGame, mMouseButton, mMousemove, mTouchInput } from "./dispatch.ts";
import { menuGame } from "./game.ts";
import { mMenuJoinFailedF } from "./join_failed.ts";
import type { JoinFailure } from "../../net/framing.ts";
import {
  m_keys,
  m_lanconfig,
  m_multiplayer,
  m_none,
  type MenuScreen,
  menuState,
  mRow,
  mRowSlug,
  mScreen,
  mTextRow,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { ROOM_CODE_ALPHABET } from "../../games/shared/room_config.ts";
import type { OfficialServer } from "../../net/official_servers.ts";
import type { LobbyRooms } from "../../net/transports.ts";
import {
  touchKeyboardShown,
  touchMenuShown,
  touchShowKeyboard,
} from "../../platform/ports/input_port.ts";
import { mBigShow, mBigTop, mTapConfirm } from "./big_rows.ts";

// LAN CONFIG MENU (Join Game)

// The lobby comes from qcServices.netLobbyServer (the page's ?server= parameter, or
// its default), which is null when ?server= is not a valid address.
export const M_BAD_LOBBY_REASON = "?server= refused";

/** A lobby room in the Join Game list (mValidRooms) */
interface MenuRoom {
  id: string;
  name: string;
  map: string;
  playerCount: number;
  maxPlayers: number;
  transport?: string;
}

// Room list state
let slistRooms: MenuRoom[] = [];
/** @see WinQuake/menu.c slist_cursor */
let slistCursor = 0;
let slistFetching = false;
let slistError = "";
/** Seconds after rooms arrive in which taps do nothing, and when they end */
const LIST_SETTLE = 0.5;
let slistSettled = 0;
// Bumped by each fetch; a reply from an older fetch is dropped, so a slow
// early reply can't replace a newer list or end "Searching..." early.
let slistGeneration = 0;
// Web addition: a room code typed in Join Game, joined instead of the list's
// selection when it isn't empty
let slistCode = "";
const SLIST_CODE_MAX = 8; // a room code's length

// Web addition: whether the lobby lists players' rooms, which its reply to a
// list request says (a page has one lobby); null until it has. Until then the
// menus are those of a lobby that doesn't: a private room is right on every
// lobby.
let lobbyList: boolean | null = null;

/** Whether the lobby has said that it lists players' rooms */
export function mLobbyListsRooms(): boolean {
  return lobbyList === true;
}

async function mAskLobby(): Promise<LobbyRooms> {
  if (
    qcServices.netQueryRooms === null || qcServices.netLobbyServer === null
  ) {
    throw new Error("Multiplayer not available");
  }
  const serverUrl = qcServices.netLobbyServer();
  if (serverUrl === null) throw new Error(M_BAD_LOBBY_REASON);
  const reply = await qcServices.netQueryRooms(serverUrl);
  lobbyList = reply.publicRooms;
  return reply;
}

/**
 * For a menu that shows no rooms but depends on the list: asks the lobby
 * without waiting, if it has never answered. A failure leaves it unknown.
 */
export function mFindLobbyList(): void {
  if (lobbyList === null) mAskLobby().catch(() => {});
}

const NO_SERVERS: readonly OfficialServer[] = [];

/** The official servers, which the list shows before the lobby's rooms */
function mServers(): readonly OfficialServer[] {
  return qcServices.netOfficialServers !== null ?
    qcServices.netOfficialServers() :
    NO_SERVERS;
}

function mListLength(): number {
  return mServers().length + slistRooms.length;
}

// Rows of the list mLanConfigDraw shows: with no rooms, what it says instead
// needs the last three
function mListVisible(): number {
  return slistRooms.length === 0 ? 5 : 8;
}

/**
 * Fetch room list from the lobby over WebSocket
 */
async function mFetchRooms() {
  const generation = ++slistGeneration;
  slistFetching = true;
  slistError = "";
  slistRooms = [];
  // The servers stay listed. With none, the cursor keeps its room's place.
  const servers = mServers().length;
  if (servers > 0) slistCursor = Math.min(slistCursor, servers - 1);

  // Check that the browser has a remote transport before attempting
  if (
    qcServices.netMultiplayerAvailable === null ||
    qcServices.netMultiplayerAvailable() === false
  ) {
    slistFetching = false;
    alert(
      "Multiplayer requires a browser with WebSocket or WebRTC support.",
    );
    menuGame.mMenuMainF();
    return;
  }

  let reply = null;
  let error = null;

  try {
    reply = await mAskLobby();
  } catch (e) {
    error = e;
  }

  // A newer fetch has started: its reply decides the list.
  if (generation !== slistGeneration) return;

  if (error !== null) {
    slistError = (error instanceof Error && error.message.length !== 0) ?
      error.message :
      "Failed to fetch rooms";
    conPrintf("Room fetch error: %s\n", slistError);
  } else if (reply !== null && reply.publicRooms) {
    slistRooms = mValidRooms(reply.rooms);
    if (slistRooms.length > 0) {
      slistSettled = hostTiming.realtime + LIST_SETTLE;
      if (touchKeyboardShown()) mBigShow(mListLength()); // the code's row
    }
  }

  // The list may be shorter than the one the cursor was on.
  if (slistCursor >= mListLength()) {
    slistCursor = Math.max(0, mListLength() - 1);
  }
  slistFetching = false;
}

// Keep the room entries mLanConfigDraw and Join can use; the lobby reply is
// parsed JSON, so anything else (null, a string, a missing field) is skipped.
function mValidRooms(rooms: readonly unknown[]): MenuRoom[] {
  const valid: MenuRoom[] = [];

  // deno-lint-ignore no-explicit-any
  for (const room of rooms as any[]) {
    if (room === null || typeof room !== "object") continue;
    if (typeof room.id !== "string" || typeof room.map !== "string") continue;
    if (room.transport === "rtc") {
      // A room hosted in a browser (apps/lobby/lobby_rtc.ts) counts
      // "players" and names its "hostName"
      if (
        Number.isFinite(room.players) === false ||
        Number.isFinite(room.maxPlayers) === false
      ) continue;
      valid.push({
        id: room.id,
        map: room.map,
        playerCount: room.players,
        maxPlayers: room.maxPlayers,
        name: typeof room.hostName === "string" ? room.hostName : "",
        transport: "rtc",
      });
      continue;
    }

    if (
      Number.isFinite(room.playerCount) === false ||
      Number.isFinite(room.maxPlayers) === false
    ) continue;
    valid.push(room);
  }

  return valid;
}

// CONNECTION ERROR HANDLING

/**
 * Called when a connection attempt fails.
 * If mReturnOnerror is set, returns to the saved menu state with error message.
 * Otherwise falls back to the Multiplayer menu (e.g., for URL-based joins).
 */
export function mConnectionError(
  reason: string,
  failure?: JoinFailure,
): void {
  menuState.mReturnReason = reason || "Connection failed";

  if (failure !== undefined) {
    mMenuJoinFailedF(
      failure,
      menuState.mReturnReason,
      menuState.mReturnOnerror ? menuState.mReturnState : m_multiplayer,
    );
    menuState.mReturnOnerror = false;
  } else if (menuState.mReturnOnerror) {
    // Return to the menu we came from
    menuState.mState = menuState.mReturnState;
    menuState.mReturnOnerror = false;
  } else {
    // Fall back to Multiplayer menu (for URL-based joins that bypass menu)
    menuState.mState = m_multiplayer;
  }
}

/**
 * A connection was accepted: a later failure, such as a console `connect`,
 * no longer returns to the menu Join came from. The C clears
 * m_return_onerror in _Datagram_Connect (net_dgrm.c) once the server
 * accepts; the port calls this from the WebSocket and WebRTC drivers.
 */
export function mClearReturnOnError(): void {
  menuState.mReturnOnerror = false;
}

/** netPort.openMainMenu: the running game's main menu. */
export function mOpenMainMenu(): void {
  menuGame.mMenuMainF();
}

/** netPort's members from this menu, for a root that has it to pass in. */
export const joinMenuPorts = {
  clearReturnOnError: mClearReturnOnError,
  connectionError: mConnectionError,
  openMainMenu: mOpenMainMenu,
  mMouseButton,
  mMousemove,
  mTouchInput,
  menuBindGrab: () => menuState.mState === m_keys && menuState.bindGrab,
};

/**
 * Check if we should return to menu on connection error.
 */
export function mShouldReturnOnError(): boolean {
  return menuState.mReturnOnerror;
}

// LAN CONFIG MENU (Join Game)

/** @see WinQuake/menu.c M_Menu_LanConfig_f */
export function mMenuLanConfigF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_lanconfig;
  menuState.mEntersound = true;

  slistCursor = 0;
  mBigTop();
  slistCode = "";
  menuState.mReturnOnerror = false;
  menuState.mReturnReason = "";

  // Fetch room list
  mFetchRooms();
}

/** @see WinQuake/menu.c M_LanConfig_Draw */
function mLanConfigDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.multiplayer);
  const basex = (320 - (p !== null ? p.width : 0)) / 2;
  mDrawPic(basex, 4, p);

  mPrint(basex, 32, "Join Game");

  const length = mListLength();
  const maxVisible = mListVisible();

  // Web addition: with no list of rooms, the code comes first, below any
  // official servers, which stay where they are
  const listed = mLobbyListsRooms();
  const below = 52 + (length > 0 ? Math.min(maxVisible, length) * 12 + 8 : 0);
  const codeY = listed ? 152 : below;

  if (slistRooms.length === 0) {
    const y = listed ? below : codeY + 16;
    if (slistError.length !== 0) {
      mPrint(basex, y, "Error: " + slistError.substring(0, 30));
      mPrint(basex, y + 16, "Press SPACE to retry");
    } else if (!listed) {
      // 26 characters a line: basex is 110 under a narrow title picture
      mPrint(basex, y, "Type a friend's room code,");
      mPrint(basex, y + 12, "or open their invite link.");
    } else if (slistFetching) {
      mPrint(basex, y, "Searching for games...");
    } else {
      mPrint(basex, y, "No games found");
      mPrint(basex, y + 16, "Press SPACE to refresh");
    }
  }

  if (length > 0) {
    const startIdx = Math.max(0, slistCursor - maxVisible + 1);

    for (let i = 0; i < maxVisible && (startIdx + i) < length; i++) {
      mLanConfigDrawRoom(startIdx + i, basex, 52 + i * 12);
    }

    // Draw cursor
    const cursorY = 52 + (slistCursor - startIdx) * 12;
    mDrawCharacter(
      basex - 8,
      cursorY,
      12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
    );
  }

  // Web addition: join by code
  mLanConfigDrawCode(basex, codeY);

  // Error message from connection attempt
  if (menuState.mReturnReason.length !== 0) {
    mPrintWhite(basex, 170, menuState.mReturnReason);
  }
}

// Row i of the list: an official server, or a room
function mLanConfigDrawRoom(i: number, x: number, y: number) {
  const servers = mServers();
  if (i < servers.length) {
    mPrintWhite(x, y, servers[i].name);
    return;
  }
  const room = slistRooms[i - servers.length];

  // Room name and map
  const info = room.map + " (" + room.playerCount + "/" + room.maxPlayers +
    ")";
  mPrint(x, y, info);

  // Room ID
  mPrintWhite(x + 180, y, room.id);
}

function mLanConfigDrawCode(x: number, y: number) {
  mPrint(x, y, "Room code:");
  mPrintWhite(x + 88, y, slistCode);
  if (slistCode.length < SLIST_CODE_MAX) {
    mDrawCharacter(
      x + 88 + slistCode.length * 8,
      y,
      10 + ((Math.floor(hostTiming.realtime * 4)) & 1),
    );
  }
}

// For a finger, two rows follow the list: the code, and Refresh when there is a
// list to ask for again
function mLanConfigDrawRow(i: number, y: number) {
  const code = mListLength();
  if (i < code) {
    mLanConfigDrawRoom(i, 24, y);
  } else if (i > code) {
    mPrint(24, y, "Refresh");
  } else {
    mLanConfigDrawCode(24, y);
    const ready = slistCode.length === SLIST_CODE_MAX;
    mPrintWhite(224, y, ready ? "Tap to join" : "Tap to type");
  }
}

function mLanConfigDrawFooter(y: number) {
  mPrintWhite(24, y + 18, menuState.mReturnReason);
  if (slistRooms.length !== 0) return;
  if (slistError.length !== 0) {
    mPrint(24, y, "Error: " + slistError.substring(0, 30));
  } else if (!mLobbyListsRooms()) {
    mPrint(24, y, "Type a friend's room code,");
    mPrint(24, y + 8, "or open their invite link.");
  } else {
    mPrint(24, y, slistFetching ? "Searching for games..." : "No games found");
  }
}

function mLanConfigClick(row: number) {
  // the tap may have been meant for what the rooms have just pushed down
  if (touchMenuShown() && hostTiming.realtime < slistSettled) return;
  const code = mListLength();
  if (row > code) {
    qcServices.sLocalSound("misc/menu2.wav");
    mFetchRooms();
    mBigShow(slistCursor);
    return;
  }
  if (row === code && slistCode.length < SLIST_CODE_MAX) {
    touchShowKeyboard();
    return;
  }
  if (row < code) slistCursor = row;
  mLanConfigTapJoin(row === code);
}

function mLanConfigTapJoin(byCode: boolean) {
  mTapConfirm(
    mInGame() ? "Leave this game\nto join another?\n" : null,
    byCode ? mLanConfigJoinCode : mLanConfigJoinSelected,
  );
}

/** @see WinQuake/menu.c M_LanConfig_Key */
function mLanConfigKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMultiPlayerF();
      break;

    case K_UPARROW:
      if (mListLength() > 0) {
        qcServices.sLocalSound("misc/menu1.wav");
        slistCursor--;
        if (slistCursor < 0) {
          slistCursor = mListLength() - 1;
        }
      }

      break;

    case K_DOWNARROW:
      if (mListLength() > 0) {
        qcServices.sLocalSound("misc/menu1.wav");
        slistCursor++;
        if (slistCursor >= mListLength()) {
          slistCursor = 0;
        }
      }

      break;

    case K_ENTER:
      // the on-screen keyboard's Enter is as easy to press as a row
      if (touchKeyboardShown()) mLanConfigTapJoin(slistCode.length > 0);
      else if (slistCode.length > 0) mLanConfigJoinCode();
      else mLanConfigJoinSelected();
      break;

    case K_BACKSPACE:
      if (slistCode.length > 0) {
        slistCode = slistCode.substring(0, slistCode.length - 1);
      }
      break;

    case 32: // SPACE - refresh
      mFetchRooms();
      break;

    default:
      // Web addition: letters and digits type a room code
      if (
        slistCode.length < SLIST_CODE_MAX &&
        /^[0-9A-Za-z]$/.test(String.fromCharCode(key))
      ) {
        slistCode += String.fromCharCode(key).toUpperCase();
        mBigShow(mListLength()); // the code's row
      }
      break;
  }
}

function mLanConfigJoinSelected() {
  if (slistCursor >= mListLength()) return;

  const servers = mServers();
  if (slistCursor < servers.length) {
    // null: the page starts again on the server's game data
    const address = qcServices.netJoinOfficialServer !== null ?
      qcServices.netJoinOfficialServer(servers[slistCursor]) :
      null;
    if (address !== null) mLanConfigConnect(address);
    return;
  }

  const room = slistRooms[slistCursor - servers.length];

  // Don't allow joining full rooms
  if (room.playerCount >= room.maxPlayers) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = "Room is full (" + room.playerCount + "/" +
      room.maxPlayers + " players)";
    return;
  }

  mLanConfigJoin(room.id);
}

// Web addition: joins the room whose code was typed
function mLanConfigJoinCode() {
  if (slistCode.length !== SLIST_CODE_MAX) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = "A room code has 8 characters";
    return;
  }
  for (const c of slistCode) {
    if (ROOM_CODE_ALPHABET.includes(c)) continue;
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = "A room code has no 0, 1, I or O";
    return;
  }

  mLanConfigJoin(slistCode);
}

function mLanConfigJoin(roomId: string) {
  // The code becomes an rtc: address for the WebRTC driver. netLobbyJoinURL
  // takes nothing else, so it can't end the quoted connect argument.
  const connectUrl = qcServices.netLobbyServer !== null &&
      qcServices.netLobbyJoinURL !== null ?
    qcServices.netLobbyJoinURL(qcServices.netLobbyServer(), roomId) :
    null;
  if (connectUrl === null) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = M_BAD_LOBBY_REASON;
    return;
  }

  // Update browser URL so user can share it
  sysPageReplaceURL(sysPageURL(roomId));
  mLanConfigConnect(connectUrl);
}

function mLanConfigConnect(address: string) {
  menuState.mEntersound = true;

  // Set up error return
  menuState.mReturnState = menuState.mState;
  menuState.mReturnOnerror = true;

  // Close menu and connect
  setKeyDest(key_game);
  menuState.mState = m_none;
  cbufAddText('connect "' + address + '"\n');
}

/** What the room list says instead of rooms, as mLanConfigDraw draws it */
function mLanConfigStatus(): string {
  if (slistError.length !== 0) {
    const error = slistError.substring(0, 30);
    return "Error: " + error + (error.endsWith(".") ? "" : ".") +
      " Press SPACE to retry";
  }
  if (!mLobbyListsRooms()) {
    return "Type a friend's room code, or open their invite link";
  }
  if (slistFetching) return "Searching for games...";
  return "No games found. Press SPACE to refresh";
}

// The servers and rooms in cursor order, then the list's status when it has no
// room, the room code (which always takes typing) and why the last join failed
function mLanConfigRows() {
  const rows = [];
  for (const server of mServers()) {
    rows.push(mRow(
      "lanconfig.server_" + mRowSlug(server.name),
      server.name,
      "button",
      "Official",
    ));
  }
  for (const room of slistRooms) {
    rows.push(mRow(
      "lanconfig.room_" + mRowSlug(room.id),
      room.map + " (" + room.playerCount + "/" + room.maxPlayers + ")",
      "button",
      room.id,
    ));
  }
  if (slistRooms.length === 0) {
    rows.push(mRow("lanconfig.status", mLanConfigStatus()));
  }
  rows.push(mTextRow(
    "lanconfig.code",
    "Room code",
    slistCode,
    slistCode.length < SLIST_CODE_MAX ? slistCode.length : null,
  ));
  if (menuState.mReturnReason.length !== 0) {
    rows.push(mRow("lanconfig.reason", menuState.mReturnReason));
  }
  return rows;
}

// The focused row in mLanConfigRows, the one Enter acts on: the one under the
// cursor while the list has any and no code is typed, else the room code, which
// takes typing (after the list, and the status line when it has no room)
function mLanConfigCursor() {
  const length = mListLength();
  if (length > 0 && slistCode.length === 0) return slistCursor;
  return slistRooms.length === 0 ? length + 1 : length;
}

export const lanConfigScreen: MenuScreen = mScreen({
  draw: mLanConfigDraw,
  key: mLanConfigKey,
  big: {
    title: () => "Join Game",
    count: () =>
      mListLength() + (mLobbyListsRooms() || slistError.length !== 0 ? 2 : 1),
    drawRow: mLanConfigDrawRow,
    cursorX: 12,
    footerHeight: 28,
    drawFooter: mLanConfigDrawFooter,
  },
  rowAt: (vy) => {
    // Room list at y 52, 12px apart, scrolled as mLanConfigDraw does
    const visible = mListVisible();
    const start = Math.max(0, slistCursor - visible + 1);
    const row = mRowAt(
      vy,
      52,
      12,
      Math.min(visible, mListLength() - start),
    );
    return row < 0 ? -1 : start + row;
  },
  // The small list scrolls with the cursor, so hovering a scrolled one would
  // move it under the mouse; clicks still select
  hover: (row) => {
    if (row >= mListLength()) return;
    if (touchMenuShown() || mListLength() <= mListVisible()) slistCursor = row;
  },
  click: mLanConfigClick,
  cursor: () => slistCursor,
  rows: mLanConfigRows,
  rowCursor: mLanConfigCursor,
});

export const slistScreen: MenuScreen = mScreen({ cursor: () => slistCursor });
