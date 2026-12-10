// Origin: WinQuake/menu.c
// the game options menu (Start Game): the room's rules and level, and starting it on
// the lobby server or in this browser

import type { MenuLevel } from "./menu_game.ts";
import { cl_name } from "../../../core/client/cl_main.ts";
import {
  SCR_BeginLoadingPlaque,
  SCR_CenterPrint,
  SCR_EndLoadingPlaque,
} from "../../../core/draw/gl_screen.ts";
import { cbufAddText } from "../../../core/console/cmd.ts";
import { conPrintf } from "../../../core/console/console.ts";
import { cvarSetValue, cvarVariableValue } from "../../../core/console/cvar.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../../core/keys/keys.ts";
import { type net_room_t } from "../../../core/net/net_main.ts";
import { coop, skill, teamplay } from "../../../core/server/server.ts";
import {
  localServer,
  localServerLink,
} from "../../../core/host/local_server.ts";
import { Turnstile_Cancel } from "../../../platform/ports/input_port.ts";
import { Sys_PageURL } from "../../../platform/sys.ts";
import {
  M_DrawCharacter,
  M_DrawPic,
  M_DrawTextBox,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_TableRowAt,
} from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import { M_BAD_LOBBY_REASON } from "./menu_join.ts";
import {
  getKeyDest,
  m_gameoptions,
  m_none,
  M_Screen,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";
import { Room_ExitRuleValues } from "../room_rules.ts";

// GAME OPTIONS MENU (New Game)

let gameoptions_cursor = 0;
// Web addition: the last two rows, Host on and Listed
const gameoptions_cursor_table = [
  40,
  56,
  64,
  72,
  80,
  88,
  96,
  112,
  120,
  136,
  144,
];
const NUM_GAMEOPTIONS = 11;
// Web addition: Start Game hosts the room in this browser over WebRTC
// (src/platform/browser/net/net_rtclobby.ts) instead of on the lobby server, listed
// or private
let m_host_in_browser = false;
// Host on takes the page's default (NET_DefaultHostInBrowser) the first time
// Start Game opens, then keeps the player's choice
let m_host_default_pending = true;
let m_host_public = false;
const M_HOST_HERE_REASON = "Hosting here needs a WebSocket lobby";

let maxplayers = 4;
let startepisode = 0;

// Start Game's room request (web only). Enter is ignored while one is in
// flight, and a reply is acted on only if its token is still current and the
// player is still on this menu: leaving the menu bumps the token.
let m_createroom_pending = false;
let m_createroom_token = 0;
let startlevel = 0;

/** The level the game options menu points at. */
export function M_StartLevel(): MenuLevel {
  const rooms = menu_game.rooms;
  return rooms.level(rooms.episodes()[startepisode].firstLevel + startlevel);
}

/** Points the menu at the first level, as menu.c starts. */
export function M_GameOptions_ResetLevel(): void {
  startepisode = 0;
  startlevel = 0;
}

// GAME OPTIONS MENU (New Game / Host)

export function M_Menu_GameOptions_f(): void {
  M_CancelCreateRoom();
  menu_game.rooms.recheck();
  // so may the episode list: keep the selection inside it
  const gameEpisodes = menu_game.rooms.episodes();
  if (startepisode >= gameEpisodes.length) {
    startepisode = 0;
    startlevel = 0;
  } else if (startlevel >= gameEpisodes[startepisode].levels) {
    startlevel = 0;
  }
  menu_state.m_return_reason = "";
  setKeyDest(key_menu);
  menu_state.m_state = m_gameoptions;
  menu_state.m_entersound = true;

  if (maxplayers === 0) {
    maxplayers = localServer().maxClients;
  }
  if (maxplayers < 2) {
    maxplayers = localServer().maxClientsLimit;
  }

  if (
    m_host_default_pending === true &&
    qc_services.NET_DefaultHostInBrowser !== null
  ) {
    m_host_default_pending = false;
    m_host_in_browser = qc_services.NET_DefaultHostInBrowser();
  }
}

// Start Game sends Game Type, Teamplay, Skill, Frag Limit and Time Limit in
// the room request (M_GameOptions_Key sets these cvars before "map" in C);
// the lobby clamps them and the room process applies them before its map
// spawns.
function M_GameOptions_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.multiplayer);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  // Begin game button
  M_DrawTextBox(152, 32, 10, 1);
  M_Print(160, 40, "begin game");

  // Max players
  M_Print(0, 56, "      Max players");
  M_Print(160, 56, String(maxplayers));

  // Game type
  M_Print(0, 64, "        Game Type");
  if (coop.value !== 0) {
    M_Print(160, 64, "Cooperative");
  } else {
    M_Print(160, 64, "Deathmatch");
  }

  // Teamplay
  M_Print(0, 72, "         Teamplay");
  const teamplayNames = menu_game.rooms.teamplayNames();
  const teamplayMsg = teamplayNames[Math.floor(teamplay.value)] ??
    teamplayNames[0];
  M_Print(160, 72, teamplayMsg);

  // Skill
  M_Print(0, 80, "            Skill");
  let skillMsg;
  if (skill.value === 0) {
    skillMsg = "Easy difficulty";
  } else if (skill.value === 1) {
    skillMsg = "Normal difficulty";
  } else if (skill.value === 2) {
    skillMsg = "Hard difficulty";
  } else {
    skillMsg = "Nightmare difficulty";
  }
  M_Print(160, 80, skillMsg);

  // Frag limit and time limit. The engine reads these cvars only here;
  // QuakeC reads them with cvar(). Like Game Type, Teamplay and Skill, they
  // set the local cvars: the room request carries only map and maxplayers.
  const fraglimit = cvarVariableValue("fraglimit");
  M_Print(0, 88, "       Frag Limit");
  if (fraglimit === 0) {
    M_Print(160, 88, "none");
  } else {
    M_Print(160, 88, Math.trunc(fraglimit) + " frags");
  }

  const timelimit = cvarVariableValue("timelimit");
  M_Print(0, 96, "       Time Limit");
  if (timelimit === 0) {
    M_Print(160, 96, "none");
  } else {
    M_Print(160, 96, Math.trunc(timelimit) + " minutes");
  }

  // Episode
  M_Print(0, 112, "         Episode");
  M_Print(160, 112, menu_game.rooms.episodes()[startepisode].description);

  // Level
  M_Print(0, 120, "           Level");
  const level = M_StartLevel();
  M_Print(160, 120, level.description);
  M_Print(160, 128, level.name);

  // Web addition: where the room runs, and whether the lobby lists it
  M_Print(0, 136, "          Host on");
  M_Print(160, 136, m_host_in_browser ? "This browser" : "Lobby server");
  M_Print(0, 144, "           Listed");
  if (m_host_in_browser) {
    M_Print(160, 144, m_host_public ? "Public" : "Private (code)");
  } else {
    M_Print(160, 144, "Public");
  }

  // Start Game's room request: progress, or why it failed
  if (m_createroom_pending === true) {
    M_PrintWhite(0, 160, "Creating room...");
  } else if (menu_state.m_return_reason.length !== 0) {
    M_PrintWhite(0, 160, menu_state.m_return_reason.substring(0, 40));
  } else if (m_host_in_browser) {
    // Web addition: a hidden tab slows or stops the room (host_hidden.ts),
    // unless its server runs in a Worker, where only a locked phone does
    if (localServerLink() === null) {
      M_Print(0, 160, "Keep this tab in front and the screen on");
      M_Print(0, 168, "while you host, or the game stalls.");
    } else {
      M_Print(0, 160, "Keep the screen on while you host: a");
      M_Print(0, 168, "locked phone stops the game.");
    }
  }

  // Cursor
  M_DrawCharacter(
    144,
    gameoptions_cursor_table[gameoptions_cursor],
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_NetStart_Change(dir: number) {
  switch (gameoptions_cursor) {
    case 1: // Max players
      // menu.c also shows a "see techinfo.txt" box when the cap is hit.
      // It points at command-line parms the browser has no way to pass,
      // so it is left out.
      maxplayers += dir;
      if (maxplayers > localServer().maxClientsLimit) {
        maxplayers = localServer().maxClientsLimit;
      }
      if (maxplayers < 2) {
        maxplayers = 2;
      }
      break;

    case 2: // Game type (coop/deathmatch)
      cvarSetValue("coop", coop.value !== 0 ? 0 : 1);
      break;

    case 3: { // Teamplay
      const count = menu_game.rooms.teamplayNames().length - 1;

      cvarSetValue("teamplay", teamplay.value + dir);
      if (teamplay.value > count) {
        cvarSetValue("teamplay", 0);
      } else if (teamplay.value < 0) {
        cvarSetValue("teamplay", count);
      }
      break;
    }

    case 4: // Skill
      cvarSetValue("skill", skill.value + dir);
      if (skill.value > 3) {
        cvarSetValue("skill", 0);
      }
      if (skill.value < 0) {
        cvarSetValue("skill", 3);
      }
      break;

    case 5: // Frag limit
      cvarSetValue("fraglimit", cvarVariableValue("fraglimit") + dir * 10);
      if (cvarVariableValue("fraglimit") > 100) {
        cvarSetValue("fraglimit", 0);
      }
      if (cvarVariableValue("fraglimit") < 0) {
        cvarSetValue("fraglimit", 100);
      }
      break;

    case 6: // Time limit
      cvarSetValue("timelimit", cvarVariableValue("timelimit") + dir * 5);
      if (cvarVariableValue("timelimit") > 60) {
        cvarSetValue("timelimit", 0);
      }
      if (cvarVariableValue("timelimit") < 0) {
        cvarSetValue("timelimit", 60);
      }
      break;

    case 7: { // Episode
      startepisode += dir;

      const numEpisodes = menu_game.rooms.numEpisodes();
      if (startepisode < 0) {
        startepisode = numEpisodes - 1;
      }
      if (startepisode >= numEpisodes) {
        startepisode = 0;
      }

      startlevel = 0;
      break;
    }

    case 8: { // Level
      startlevel += dir;
      const count = menu_game.rooms.episodes()[startepisode].levels;
      if (startlevel < 0) {
        startlevel = count - 1;
      }
      if (startlevel >= count) {
        startlevel = 0;
      }
      break;
    }

    case 9: // Web addition: Host on
      if (m_host_in_browser === false && M_CanHostInBrowser() === false) {
        menu_state.m_return_reason = M_HOST_HERE_REASON;
        break;
      }

      m_host_in_browser = !m_host_in_browser;
      menu_state.m_return_reason = "";
      break;

    case 10: // Web addition: Listed (rooms on the lobby server always are)
      if (m_host_in_browser) {
        m_host_public = !m_host_public;
      }
      break;
  }
}

function M_CanHostInBrowser() {
  return qc_services.NET_CanHostInBrowser !== null &&
    qc_services.NET_HostRoom !== null &&
    qc_services.NET_CanHostInBrowser() === true;
}

// The room options Start Game sends, from the menu's cvars
function M_GameOptionValues() {
  return {
    coop: coop.value !== 0 ? 1 : 0,
    teamplay: Math.trunc(teamplay.value),
    skill: Math.trunc(skill.value),
    fraglimit: Math.trunc(cvarVariableValue("fraglimit")),
    timelimit: Math.trunc(cvarVariableValue("timelimit")),
  };
}

/** net_rtclobby.ts rejects a host with an Error that may be cancelled */
interface HostRoomError extends Error {
  cancelled?: boolean;
}

/**
 * Web addition: Start Game with Host on "This browser". Starts a listen server
 * as menu.c's begin game does, with listen 1 and the room's exit rules
 * (room_rules.ts) before the map, then registers the room with the lobby once
 * the map is up (src/platform/browser/net/net_rtclobby.ts), which resets the exit
 * rules when the
 * room ends.
 */
function M_HostInBrowser(mapName: string) {
  if (M_CanHostInBrowser() === false) {
    menu_state.m_return_reason = M_HOST_HERE_REASON;
    return;
  }

  menu_state.m_return_reason = "";
  const options = M_GameOptionValues();
  const rules = Room_ExitRuleValues(options);
  const spawnCount = localServer().spawnCount;

  if (localServer().active) {
    cbufAddText("disconnect\n");
  }

  cbufAddText("maxplayers " + maxplayers + "\n");
  cbufAddText("listen 1\n");
  cbufAddText("noexit " + rules.noexit + "\n");
  cbufAddText("samelevel " + rules.samelevel + "\n");

  SCR_BeginLoadingPlaque();

  cbufAddText("map " + mapName + "\n");

  setKeyDest(key_game);
  menu_state.m_state = m_none;

  // M_CanHostInBrowser checked NET_HostRoom above
  qc_services.NET_HostRoom!(
    {
      map: mapName,
      hostName: cl_name.string,
      public: m_host_public,
      options,
    },
    spawnCount,
    true,
  ).then((reply) => {
    const room = reply as net_room_t & { id: string; public?: boolean };
    conPrintf(
      "Room code: %s (%s)\n",
      room.id,
      room.public === true ? "listed" : "private",
    );
    SCR_CenterPrint("Room code: " + room.id);
    // The address to share
    history.replaceState(null, "", Sys_PageURL(room.id));
  }).catch((e: HostRoomError) => {
    // A newer Start Game, or the game ending first, isn't a failure
    if (e instanceof Error && e.cancelled === true) return;
    conPrintf(
      "Hosting failed: %s\n",
      e instanceof Error ? e.message : String(e),
    );
  });
}

/**
 * Drop a Start Game room request in flight, so its reply is ignored. The lobby
 * still creates the room; it is reaped when it stays empty. A Turnstile widget
 * the request is waiting on is removed.
 */
function M_CancelCreateRoom() {
  if (m_createroom_pending === false) {
    return;
  }

  m_createroom_pending = false;
  m_createroom_token++;
  Turnstile_Cancel();
  SCR_EndLoadingPlaque();
}

// True when the reply for token should still be acted on.
function M_CreateRoomCurrent(token: number) {
  return m_createroom_pending === true && token === m_createroom_token &&
    menu_state.m_state === m_gameoptions && getKeyDest() !== key_game;
}

// A reply that came after the player left the menu by a path that didn't
// cancel the request (the console, another menu command): release Enter.
function M_CreateRoomStale(token: number) {
  if (token === m_createroom_token) {
    m_createroom_pending = false;
    SCR_EndLoadingPlaque();
  }
}

function M_CreateRoomFailed(reason: string) {
  conPrintf("Failed to create room: " + reason + "\n");
  m_createroom_pending = false;
  menu_state.m_return_reason = reason;
  // No map is coming to take the plaque down, and it hides the menu
  SCR_EndLoadingPlaque();
  // A lobby that only lists rooms hosted in browsers refuses with this
  // (lobby/worker/src/lobby_core.js): choose the way that works there
  if (reason.includes("can't start rooms") && M_CanHostInBrowser()) {
    m_host_in_browser = true;
    // Lobby server rooms are listed, as the Listed row said
    m_host_public = true;
    menu_state.m_return_reason = "Press begin to host in this browser";
  }
}

function M_GameOptions_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_CancelCreateRoom();
      menu_game.M_Menu_MultiPlayer_f();
      break;

    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      gameoptions_cursor--;
      if (gameoptions_cursor < 0) {
        gameoptions_cursor = NUM_GAMEOPTIONS - 1;
      }
      break;

    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      gameoptions_cursor++;
      if (gameoptions_cursor >= NUM_GAMEOPTIONS) {
        gameoptions_cursor = 0;
      }
      break;

    case K_LEFTARROW:
      if (gameoptions_cursor === 0) {
        break;
      }
      qc_services.sLocalSound("misc/menu3.wav");
      M_NetStart_Change(-1);
      break;

    case K_RIGHTARROW:
      if (gameoptions_cursor === 0) {
        break;
      }
      qc_services.sLocalSound("misc/menu3.wav");
      M_NetStart_Change(1);
      break;

    case K_ENTER:
      // A room request is already in flight: a second Enter would
      // create a second room.
      if (gameoptions_cursor === 0 && m_createroom_pending === true) {
        break;
      }
      qc_services.sLocalSound("misc/menu2.wav");
      if (gameoptions_cursor === 0) {
        // Begin game - create room on server first
        const mapName = M_StartLevel().name;

        if (m_host_in_browser === true) {
          M_HostInBrowser(mapName);
          return;
        }

        // Create room on the lobby server and connect as client
        if (qc_services.NET_CreateRoom !== null) {
          // Check that the browser has a remote transport before attempting
          if (
            qc_services.NET_MultiplayerAvailable === null ||
            qc_services.NET_MultiplayerAvailable() === false
          ) {
            alert(
              "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
            );
            menu_game.M_Menu_Main_f();
            return;
          }

          const serverUrl = qc_services.NET_LobbyServer !== null ?
            qc_services.NET_LobbyServer() :
            null;
          if (serverUrl === null) {
            menu_state.m_return_reason = M_BAD_LOBBY_REASON;
            return;
          }

          menu_state.m_return_reason = "";
          m_createroom_pending = true;
          const token = ++m_createroom_token;

          SCR_BeginLoadingPlaque();

          qc_services.NET_CreateRoom(serverUrl, {
            map: mapName,
            maxPlayers: maxplayers,
            hostName: cl_name.string,
            options: M_GameOptionValues(),
          }).then((reply) => {
            const room = reply as net_room_t | null | undefined;
            if (M_CreateRoomCurrent(token) === false) {
              // The player left Start Game; don't pull them into the room.
              conPrintf("Ignoring room created after Start Game was left\n");
              M_CreateRoomStale(token);
              return;
            }

            if (
              room == null || typeof room.id !== "string" ||
              room.id.length === 0
            ) {
              M_CreateRoomFailed("Invalid room response from server");
              return;
            }

            // Connect to the room server on its own port
            // (WebTransport), through the lobby's proxy path for it
            // (WebSocket), or through the lobby by room id.
            // NET_RoomURL encodes the id and checks the port, so
            // neither can end the quoted connect argument.
            const connectUrl = qc_services.NET_RoomURL !== null ?
              qc_services.NET_RoomURL(serverUrl, room) :
              null;
            if (connectUrl === null) {
              M_CreateRoomFailed("Invalid room response from server");
              return;
            }

            m_createroom_pending = false;

            let roomInfo = room.id;
            if (room.port != null) {
              roomInfo += " on port " + room.port;
            }

            conPrintf("Room created: " + roomInfo + "\n");
            // Update browser URL so user can share it
            history.replaceState(null, "", Sys_PageURL(room.id));

            // Dismiss the menu before connecting (like original Quake)
            setKeyDest(key_game);
            menu_state.m_state = m_none;

            // Connect to the remote server as a client (not local game)
            // The remote server is the authoritative game server
            cbufAddText('connect "' + connectUrl + '"\n');
          }).catch((e) => {
            const reason = e instanceof Error ? e.message : String(e);
            if (M_CreateRoomCurrent(token) === false) {
              conPrintf("Failed to create room: " + reason + "\n");
              M_CreateRoomStale(token);
              return;
            }

            M_CreateRoomFailed(reason);
          });

          return;
        }

        // Fallback: no lobby functions - start local game
        if (localServer().active) {
          cbufAddText("disconnect\n");
        }

        cbufAddText("listen 0\n");
        cbufAddText("maxplayers " + maxplayers + "\n");

        SCR_BeginLoadingPlaque();

        cbufAddText("map " + mapName + "\n");
        return;
      }

      M_NetStart_Change(1);
      break;
  }
}

export const gameOptionsScreen: MenuScreen = M_Screen({
  draw: M_GameOptions_Draw,
  key: M_GameOptions_Key,
  rowAt: (vy) => M_TableRowAt(vy, gameoptions_cursor_table, NUM_GAMEOPTIONS),
  hover: (row) => {
    gameoptions_cursor = row;
  },
  click: (row) => {
    gameoptions_cursor = row;
    M_GameOptions_Key(K_ENTER);
  },
  cursor: () => gameoptions_cursor,
});
