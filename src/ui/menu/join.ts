// Origin: Icaro; WinQuake/menu.c
// the Join Game menu (menu.c's LAN config): the lobby's room list, a room code, and
// where a failed connection goes back to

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
import { sysPageURL } from "../../platform/sys.ts";
import {
  mDrawCharacter,
  mDrawPic,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { mMouseButton, mMousemove, mTouchInput } from "./dispatch.ts";
import { menuGame } from "./game.ts";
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

// LAN CONFIG MENU (Join Game)

// The lobby comes from qcServices.netLobbyServer (the page's ?server= parameter, or the
// transport's default), which is null when ?server= is not a valid address.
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
// Bumped by each fetch; a reply from an older fetch is dropped, so a slow
// early reply can't replace a newer list or end "Searching..." early.
let slistGeneration = 0;
// Web addition: a room code typed in Join Game, joined instead of the list's
// selection when it isn't empty
let slistCode = "";
const SLIST_CODE_MAX = 8; // browser-hosted rooms' codes; lobby rooms' have 6

/**
 * Fetch room list from the lobby (WebTransport or WebSocket)
 */
async function mFetchRooms() {
  const generation = ++slistGeneration;
  slistFetching = true;
  slistError = "";
  slistRooms = [];

  // Check that the browser has a remote transport before attempting
  if (
    qcServices.netMultiplayerAvailable === null ||
    qcServices.netMultiplayerAvailable() === false
  ) {
    slistFetching = false;
    alert(
      "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
    );
    menuGame.mMenuMainF();
    return;
  }

  let reply = null;
  let error = null;

  try {
    if (
      qcServices.netQueryRooms === null ||
      qcServices.netLobbyServer === null
    ) {
      throw new Error("Multiplayer not available");
    }

    const serverUrl = qcServices.netLobbyServer();
    if (serverUrl === null) {
      throw new Error(M_BAD_LOBBY_REASON);
    }

    reply = await qcServices.netQueryRooms(serverUrl);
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
  } else {
    slistRooms = mValidRooms(reply);
  }

  // The list may be shorter than the one the cursor was on.
  if (slistCursor >= slistRooms.length) {
    slistCursor = Math.max(0, slistRooms.length - 1);
  }
  slistFetching = false;
}

// Keep the room entries mLanConfigDraw and Join can use; the lobby reply is
// parsed JSON, so anything else (null, a string, a missing field) is skipped.
function mValidRooms(reply: unknown): MenuRoom[] {
  const valid: MenuRoom[] = [];
  if (Array.isArray(reply) === false) return valid;

  for (const room of reply) {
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
export function mConnectionError(reason: string): void {
  menuState.mReturnReason = reason || "Connection failed";

  if (menuState.mReturnOnerror) {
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
 * accepts; the port calls this from the WebTransport driver's equivalent.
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

// LAN CONFIG MENU (Join Game via WebTransport or WebSocket)

/** @see WinQuake/menu.c M_Menu_LanConfig_f */
export function mMenuLanConfigF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_lanconfig;
  menuState.mEntersound = true;

  slistCursor = 0;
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

  if (slistFetching) {
    mPrint(basex, 52, "Searching for games...");
  } else if (slistError.length !== 0) {
    mPrint(basex, 52, "Error: " + slistError.substring(0, 30));
    mPrint(basex, 68, "Press SPACE to retry");
  } else if (slistRooms.length === 0) {
    mPrint(basex, 52, "No games found");
    mPrint(basex, 68, "Press SPACE to refresh");
  } else {
    // Draw room list
    const maxVisible = 8;
    const startIdx = Math.max(0, slistCursor - maxVisible + 1);

    for (
      let i = 0;
      i < maxVisible && (startIdx + i) < slistRooms.length;
      i++
    ) {
      const room = slistRooms[startIdx + i];
      const y = 52 + i * 12;

      // Room name and map
      const info = room.map + " (" + room.playerCount + "/" + room.maxPlayers +
        ")";
      mPrint(basex, y, info);

      // Room ID
      mPrintWhite(basex + 180, y, room.id);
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
  mPrint(basex, 152, "Room code:");
  mPrintWhite(basex + 88, 152, slistCode);
  if (slistCode.length < SLIST_CODE_MAX) {
    mDrawCharacter(
      basex + 88 + slistCode.length * 8,
      152,
      10 + ((Math.floor(hostTiming.realtime * 4)) & 1),
    );
  }

  // Error message from connection attempt
  if (menuState.mReturnReason.length !== 0) {
    mPrintWhite(basex, 170, menuState.mReturnReason);
  }
}

/** @see WinQuake/menu.c M_LanConfig_Key */
function mLanConfigKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMultiPlayerF();
      break;

    case K_UPARROW:
      if (slistRooms.length > 0) {
        qcServices.sLocalSound("misc/menu1.wav");
        slistCursor--;
        if (slistCursor < 0) {
          slistCursor = slistRooms.length - 1;
        }
      }

      break;

    case K_DOWNARROW:
      if (slistRooms.length > 0) {
        qcServices.sLocalSound("misc/menu1.wav");
        slistCursor++;
        if (slistCursor >= slistRooms.length) {
          slistCursor = 0;
        }
      }

      break;

    case K_ENTER:
      if (slistCode.length > 0) {
        mLanConfigJoinCode();
        break;
      }

      mLanConfigJoinSelected();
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
      }
      break;
  }
}

function mLanConfigJoinSelected() {
  if (slistRooms.length === 0 || slistCursor >= slistRooms.length) return;

  const room = slistRooms[slistCursor];

  // Don't allow joining full rooms
  if (room.playerCount >= room.maxPlayers) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = "Room is full (" + room.playerCount + "/" +
      room.maxPlayers + " players)";
    return;
  }

  mLanConfigJoin(room.id);
}

// Web addition: lobby rooms have 6-character codes and rooms hosted in
// browsers 8 (apps/lobby/lobby_rtc.ts)
function mLanConfigJoinCode() {
  if (slistCode.length !== 6 && slistCode.length !== 8) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = "A room code has 6 or 8 characters";
    return;
  }

  mLanConfigJoin(slistCode);
}

function mLanConfigJoin(roomId: string) {
  // Always join through the lobby using room ID.
  // This avoids connecting to stale room-port data from an old room list.
  // netLobbyJoinURL checks the lobby and encodes the id, so neither
  // can end the quoted connect argument. A browser-hosted room's code
  // becomes an rtc: address for the WebRTC driver.
  const connectUrl = qcServices.netLobbyServer !== null &&
      qcServices.netLobbyJoinURL !== null ?
    qcServices.netLobbyJoinURL(qcServices.netLobbyServer(), roomId) :
    null;
  if (connectUrl === null) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mReturnReason = M_BAD_LOBBY_REASON;
    return;
  }

  // Join selected room
  menuState.mEntersound = true;

  // Update browser URL so user can share it
  history.replaceState(null, "", sysPageURL(roomId));

  // Set up error return
  menuState.mReturnState = menuState.mState;
  menuState.mReturnOnerror = true;

  // Close menu and connect
  setKeyDest(key_game);
  menuState.mState = m_none;
  cbufAddText('connect "' + connectUrl + '"\n');
}

const LAN_MAX_VISIBLE = 8; // rooms mLanConfigDraw shows

/** What the room list says instead of rooms, as mLanConfigDraw draws it */
function mLanConfigStatus(): string {
  if (slistFetching) return "Searching for games...";
  if (slistError.length !== 0) {
    const error = slistError.substring(0, 30);
    return "Error: " + error + (error.endsWith(".") ? "" : ".") +
      " Press SPACE to retry";
  }
  return "No games found. Press SPACE to refresh";
}

// The rooms in cursor order, then the list's status when it has none, the
// room code (which always takes typing) and why the last join failed
function mLanConfigRows() {
  const rows = [];
  const listed = slistFetching === false && slistError.length === 0;
  if (listed) {
    for (let i = 0; i < slistRooms.length; i++) {
      const room = slistRooms[i];
      rows.push(mRow(
        "lanconfig.room_" + mRowSlug(room.id),
        room.map + " (" + room.playerCount + "/" + room.maxPlayers + ")",
        "button",
        room.id,
      ));
    }
  }
  if (listed === false || slistRooms.length === 0) {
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

// The focused row in mLanConfigRows, the one Enter acts on: the room under the
// cursor while rooms are listed and no code is typed, else the room code,
// which takes typing (after the rooms, or after the status line)
function mLanConfigCursor() {
  const listed = slistFetching === false && slistError.length === 0 &&
    slistRooms.length > 0;
  if (listed === false) return 1;
  return slistCode.length === 0 ? slistCursor : slistRooms.length;
}

export const lanConfigScreen: MenuScreen = mScreen({
  draw: mLanConfigDraw,
  key: mLanConfigKey,
  rowAt: (vy, slack) => {
    // Room list at y 52, 12px apart, scrolled as mLanConfigDraw does
    const start = Math.max(0, slistCursor - LAN_MAX_VISIBLE + 1);
    const row = mRowAt(
      vy,
      52,
      12,
      Math.min(LAN_MAX_VISIBLE, slistRooms.length - start),
      slack,
    );
    return row < 0 ? -1 : start + row;
  },
  // The list scrolls with the cursor, so hovering a scrolled list would
  // move it under the mouse; clicks still select
  hover: (row) => {
    if (slistRooms.length <= LAN_MAX_VISIBLE) slistCursor = row;
  },
  click: (row) => {
    slistCursor = row;
    mLanConfigJoinSelected();
  },
  cursor: () => slistCursor,
  dense: true,
  rows: mLanConfigRows,
  rowCursor: mLanConfigCursor,
});

export const slistScreen: MenuScreen = mScreen({ cursor: () => slistCursor });
