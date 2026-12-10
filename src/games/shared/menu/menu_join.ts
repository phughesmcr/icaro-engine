// Origin: Icaro; WinQuake/menu.c
// the Join Game menu (menu.c's LAN config): the lobby's room list, a room code, and
// where a failed connection goes back to

import { Cbuf_AddText } from "../../../core/console/cmd.ts";
import { Con_Printf } from "../../../core/console/console.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../../core/keys/keys.ts";
import { NET_RegisterPort } from "../../../platform/net/net_framing.ts";
import { Sys_PageURL } from "../../../platform/sys.ts";
import {
  M_DrawCharacter,
  M_DrawPic,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_RowAt,
} from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import {
  m_lanconfig,
  m_multiplayer,
  m_none,
  M_Screen,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

// LAN CONFIG MENU (Join Game)

// The lobby comes from qc_services.NET_LobbyServer (the page's ?server= parameter, or the
// transport's default), which is null when ?server= is not a valid address.
export const M_BAD_LOBBY_REASON = "?server= refused";

/** A lobby room in the Join Game list (M_ValidRooms) */
interface MenuRoom {
  id: string;
  name: string;
  map: string;
  playerCount: number;
  maxPlayers: number;
  transport?: string;
}

// Room list state
let slist_rooms: MenuRoom[] = [];
let slist_cursor = 0;
let slist_fetching = false;
let slist_error = "";
// Bumped by each fetch; a reply from an older fetch is dropped, so a slow
// early reply can't replace a newer list or end "Searching..." early.
let slist_generation = 0;
// Web addition: a room code typed in Join Game, joined instead of the list's
// selection when it isn't empty
let slist_code = "";
const SLIST_CODE_MAX = 8; // browser-hosted rooms' codes; lobby rooms' have 6

/**
 * Fetch room list from the lobby (WebTransport or WebSocket)
 */
async function M_FetchRooms() {
  const generation = ++slist_generation;
  slist_fetching = true;
  slist_error = "";
  slist_rooms = [];

  // Check that the browser has a remote transport before attempting
  if (
    qc_services.NET_MultiplayerAvailable === null ||
    qc_services.NET_MultiplayerAvailable() === false
  ) {
    slist_fetching = false;
    alert(
      "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
    );
    menu_game.M_Menu_Main_f();
    return;
  }

  let reply = null;
  let error = null;

  try {
    if (
      qc_services.NET_QueryRooms === null ||
      qc_services.NET_LobbyServer === null
    ) {
      throw new Error("Multiplayer not available");
    }

    const serverUrl = qc_services.NET_LobbyServer();
    if (serverUrl === null) {
      throw new Error(M_BAD_LOBBY_REASON);
    }

    reply = await qc_services.NET_QueryRooms(serverUrl);
  } catch (e) {
    error = e;
  }

  // A newer fetch has started: its reply decides the list.
  if (generation !== slist_generation) return;

  if (error !== null) {
    slist_error = (error instanceof Error && error.message.length !== 0) ?
      error.message :
      "Failed to fetch rooms";
    Con_Printf("Room fetch error: %s\n", slist_error);
  } else {
    slist_rooms = M_ValidRooms(reply);
  }

  // The list may be shorter than the one the cursor was on.
  if (slist_cursor >= slist_rooms.length) {
    slist_cursor = Math.max(0, slist_rooms.length - 1);
  }
  slist_fetching = false;
}

// Keep the room entries M_LanConfig_Draw and Join can use; the lobby reply is
// parsed JSON, so anything else (null, a string, a missing field) is skipped.
function M_ValidRooms(reply: unknown): MenuRoom[] {
  const valid: MenuRoom[] = [];
  if (Array.isArray(reply) === false) return valid;

  for (const room of reply) {
    if (room === null || typeof room !== "object") continue;
    if (typeof room.id !== "string" || typeof room.map !== "string") continue;
    if (room.transport === "rtc") {
      // A room hosted in a browser (lobby/lobby_rtc.ts) counts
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
 * If m_return_onerror is set, returns to the saved menu state with error message.
 * Otherwise falls back to the Multiplayer menu (e.g., for URL-based joins).
 */
export function M_ConnectionError(reason: string): void {
  menu_state.m_return_reason = reason || "Connection failed";

  if (menu_state.m_return_onerror) {
    // Return to the menu we came from
    menu_state.m_state = menu_state.m_return_state;
    menu_state.m_return_onerror = false;
  } else {
    // Fall back to Multiplayer menu (for URL-based joins that bypass menu)
    menu_state.m_state = m_multiplayer;
  }
}

/**
 * A connection was accepted: a later failure, such as a console `connect`,
 * no longer returns to the menu Join came from. The C clears
 * m_return_onerror in _Datagram_Connect (net_dgrm.c) once the server
 * accepts; the port calls this from the WebTransport driver's equivalent.
 */
export function M_ClearReturnOnError(): void {
  menu_state.m_return_onerror = false;
}

NET_RegisterPort({
  clearReturnOnError: M_ClearReturnOnError,
  connectionError: M_ConnectionError,
  openMainMenu: () => menu_game.M_Menu_Main_f(),
});

/**
 * Check if we should return to menu on connection error.
 */
export function M_ShouldReturnOnError(): boolean {
  return menu_state.m_return_onerror;
}

// LAN CONFIG MENU (Join Game via WebTransport or WebSocket)

export function M_Menu_LanConfig_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_lanconfig;
  menu_state.m_entersound = true;

  slist_cursor = 0;
  slist_code = "";
  menu_state.m_return_onerror = false;
  menu_state.m_return_reason = "";

  // Fetch room list
  M_FetchRooms();
}

function M_LanConfig_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.multiplayer);
  const basex = (320 - (p !== null ? p.width : 0)) / 2;
  M_DrawPic(basex, 4, p);

  M_Print(basex, 32, "Join Game");

  if (slist_fetching) {
    M_Print(basex, 52, "Searching for games...");
  } else if (slist_error.length !== 0) {
    M_Print(basex, 52, "Error: " + slist_error.substring(0, 30));
    M_Print(basex, 68, "Press SPACE to retry");
  } else if (slist_rooms.length === 0) {
    M_Print(basex, 52, "No games found");
    M_Print(basex, 68, "Press SPACE to refresh");
  } else {
    // Draw room list
    const maxVisible = 8;
    const startIdx = Math.max(0, slist_cursor - maxVisible + 1);

    for (
      let i = 0;
      i < maxVisible && (startIdx + i) < slist_rooms.length;
      i++
    ) {
      const room = slist_rooms[startIdx + i];
      const y = 52 + i * 12;

      // Room name and map
      const info = room.map + " (" + room.playerCount + "/" + room.maxPlayers +
        ")";
      M_Print(basex, y, info);

      // Room ID
      M_PrintWhite(basex + 180, y, room.id);
    }

    // Draw cursor
    const cursorY = 52 + (slist_cursor - startIdx) * 12;
    M_DrawCharacter(
      basex - 8,
      cursorY,
      12 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }

  // Web addition: join by code
  M_Print(basex, 152, "Room code:");
  M_PrintWhite(basex + 88, 152, slist_code);
  if (slist_code.length < SLIST_CODE_MAX) {
    M_DrawCharacter(
      basex + 88 + slist_code.length * 8,
      152,
      10 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }

  // Error message from connection attempt
  if (menu_state.m_return_reason.length !== 0) {
    M_PrintWhite(basex, 170, menu_state.m_return_reason);
  }
}

function M_LanConfig_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_MultiPlayer_f();
      break;

    case K_UPARROW:
      if (slist_rooms.length > 0) {
        qc_services.S_LocalSound("misc/menu1.wav");
        slist_cursor--;
        if (slist_cursor < 0) {
          slist_cursor = slist_rooms.length - 1;
        }
      }

      break;

    case K_DOWNARROW:
      if (slist_rooms.length > 0) {
        qc_services.S_LocalSound("misc/menu1.wav");
        slist_cursor++;
        if (slist_cursor >= slist_rooms.length) {
          slist_cursor = 0;
        }
      }

      break;

    case K_ENTER:
      if (slist_code.length > 0) {
        M_LanConfig_JoinCode();
        break;
      }

      M_LanConfig_JoinSelected();
      break;

    case K_BACKSPACE:
      if (slist_code.length > 0) {
        slist_code = slist_code.substring(0, slist_code.length - 1);
      }
      break;

    case 32: // SPACE - refresh
      M_FetchRooms();
      break;

    default:
      // Web addition: letters and digits type a room code
      if (
        slist_code.length < SLIST_CODE_MAX &&
        /^[0-9A-Za-z]$/.test(String.fromCharCode(key))
      ) {
        slist_code += String.fromCharCode(key).toUpperCase();
      }
      break;
  }
}

function M_LanConfig_JoinSelected() {
  if (slist_rooms.length === 0 || slist_cursor >= slist_rooms.length) return;

  const room = slist_rooms[slist_cursor];

  // Don't allow joining full rooms
  if (room.playerCount >= room.maxPlayers) {
    qc_services.S_LocalSound("misc/menu2.wav");
    menu_state.m_return_reason = "Room is full (" + room.playerCount + "/" +
      room.maxPlayers + " players)";
    return;
  }

  M_LanConfig_Join(room.id);
}

// Web addition: lobby rooms have 6-character codes and rooms hosted in
// browsers 8 (lobby/lobby_rtc.ts)
function M_LanConfig_JoinCode() {
  if (slist_code.length !== 6 && slist_code.length !== 8) {
    qc_services.S_LocalSound("misc/menu2.wav");
    menu_state.m_return_reason = "A room code has 6 or 8 characters";
    return;
  }

  M_LanConfig_Join(slist_code);
}

function M_LanConfig_Join(roomId: string) {
  // Always join through the lobby using room ID.
  // This avoids connecting to stale room-port data from an old room list.
  // NET_LobbyJoinURL checks the lobby and encodes the id, so neither
  // can end the quoted connect argument. A browser-hosted room's code
  // becomes an rtc: address for the WebRTC driver.
  const connectUrl = qc_services.NET_LobbyServer !== null &&
      qc_services.NET_LobbyJoinURL !== null ?
    qc_services.NET_LobbyJoinURL(qc_services.NET_LobbyServer(), roomId) :
    null;
  if (connectUrl === null) {
    qc_services.S_LocalSound("misc/menu2.wav");
    menu_state.m_return_reason = M_BAD_LOBBY_REASON;
    return;
  }

  // Join selected room
  menu_state.m_entersound = true;

  // Update browser URL so user can share it
  history.replaceState(null, "", Sys_PageURL(roomId));

  // Set up error return
  menu_state.m_return_state = menu_state.m_state;
  menu_state.m_return_onerror = true;

  // Close menu and connect
  setKeyDest(key_game);
  menu_state.m_state = m_none;
  Cbuf_AddText('connect "' + connectUrl + '"\n');
}

const LAN_MAX_VISIBLE = 8; // rooms M_LanConfig_Draw shows

export const lanConfigScreen: MenuScreen = M_Screen({
  draw: M_LanConfig_Draw,
  key: M_LanConfig_Key,
  rowAt: (vy, slack) => {
    // Room list at y 52, 12px apart, scrolled as M_LanConfig_Draw does
    const start = Math.max(0, slist_cursor - LAN_MAX_VISIBLE + 1);
    const row = M_RowAt(
      vy,
      52,
      12,
      Math.min(LAN_MAX_VISIBLE, slist_rooms.length - start),
      slack,
    );
    return row < 0 ? -1 : start + row;
  },
  // The list scrolls with the cursor, so hovering a scrolled list would
  // move it under the mouse; clicks still select
  hover: (row) => {
    if (slist_rooms.length <= LAN_MAX_VISIBLE) slist_cursor = row;
  },
  click: (row) => {
    slist_cursor = row;
    M_LanConfig_JoinSelected();
  },
  cursor: () => slist_cursor,
  dense: true,
});

export const slistScreen: MenuScreen = M_Screen({ cursor: () => slist_cursor });
