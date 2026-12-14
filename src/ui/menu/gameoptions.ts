// Origin: WinQuake/menu.c
// the game options menu (Start Game): the room's rules and level, and starting it on
// the lobby server or in this browser

import type { MenuLevel } from "./game.ts";
import { cl_name } from "../../client/connection.ts";
import { scrCenterPrint } from "../screen/center_print.ts";
import {
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
} from "../screen/screen.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { conPrintf } from "../../console/console.ts";
import { cvarSetValue, cvarVariableValue } from "../../console/cvar.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { type NetRoom } from "../../net/transports.ts";
import { coop, skill, teamplay } from "../../sim/rules_cvars.ts";
import { localServer, localServerLink } from "../../host/local_server.ts";
import { turnstileCancel } from "../../platform/ports/input_port.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { sysPageURL } from "../../platform/sys.ts";
import {
  mDrawCharacter,
  mDrawPic,
  mDrawTextBox,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mTableRowAt,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import { M_BAD_LOBBY_REASON } from "./join.ts";
import {
  getKeyDest,
  m_gameoptions,
  m_none,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { roomExitRuleValues } from "../../games/shared/room_rules.ts";

// GAME OPTIONS MENU (New Game)

/** @see WinQuake/menu.c gameoptions_cursor */
let gameoptionsCursor = 0;
// Web addition: the last two rows, Host on and Listed
/** @see WinQuake/menu.c gameoptions_cursor_table */
const gameoptionsCursorTable = [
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
// (src/platform/browser/net/rtc_lobby.ts) instead of on the lobby server, listed
// or private
let mHostingInBrowser = false;
// Host on takes the page's default (netDefaultHostInBrowser) the first time
// Start Game opens, then keeps the player's choice
let mHostDefaultPending = true;
let mHostPublic = false;
const M_HOST_HERE_REASON = "Hosting here needs a WebSocket lobby";

let maxplayers = 4;
let startepisode = 0;

// Start Game's room request (web only). Enter is ignored while one is in
// flight, and a reply is acted on only if its token is still current and the
// player is still on this menu: leaving the menu bumps the token.
let mCreateroomPending = false;
let mCreateroomToken = 0;
let startlevel = 0;

/** The level the game options menu points at. */
export function mStartLevel(): MenuLevel {
  const rooms = menuGame.rooms;
  return rooms.level(rooms.episodes()[startepisode].firstLevel + startlevel);
}

/** Points the menu at the first level, as menu.c starts. */
export function mGameOptionsResetLevel(): void {
  startepisode = 0;
  startlevel = 0;
}

// GAME OPTIONS MENU (New Game / Host)

/** @see WinQuake/menu.c M_Menu_GameOptions_f */
export function mMenuGameOptionsF(): void {
  mCancelCreateRoom();
  menuGame.rooms.recheck();
  // so may the episode list: keep the selection inside it
  const gameEpisodes = menuGame.rooms.episodes();
  if (startepisode >= gameEpisodes.length) {
    startepisode = 0;
    startlevel = 0;
  } else if (startlevel >= gameEpisodes[startepisode].levels) {
    startlevel = 0;
  }
  menuState.mReturnReason = "";
  setKeyDest(key_menu);
  menuState.mState = m_gameoptions;
  menuState.mEntersound = true;

  if (maxplayers === 0) {
    maxplayers = localServer().maxClients;
  }
  if (maxplayers < 2) {
    maxplayers = localServer().maxClientsLimit;
  }

  if (
    mHostDefaultPending === true &&
    qcServices.netDefaultHostInBrowser !== null
  ) {
    mHostDefaultPending = false;
    mHostingInBrowser = qcServices.netDefaultHostInBrowser();
  }
}

// Start Game sends Game Type, Teamplay, Skill, Frag Limit and Time Limit in
// the room request (M_GameOptions_Key sets these cvars before "map" in C);
// the lobby clamps them and the room process applies them before its map
// spawns.
/** @see WinQuake/menu.c M_GameOptions_Draw */
// What the rows show, for mGameOptionsDraw and mGameOptionsRows

function mGameTypeName() {
  return coop.value !== 0 ? "Cooperative" : "Deathmatch";
}

function mTeamplayName() {
  const teamplayNames = menuGame.rooms.teamplayNames();
  return teamplayNames[Math.floor(teamplay.value)] ?? teamplayNames[0];
}

function mSkillName() {
  if (skill.value === 0) return "Easy difficulty";
  if (skill.value === 1) return "Normal difficulty";
  if (skill.value === 2) return "Hard difficulty";
  return "Nightmare difficulty";
}

function mFragLimitText() {
  const fraglimit = cvarVariableValue("fraglimit");
  return fraglimit === 0 ? "none" : Math.trunc(fraglimit) + " frags";
}

function mTimeLimitText() {
  const timelimit = cvarVariableValue("timelimit");
  return timelimit === 0 ? "none" : Math.trunc(timelimit) + " minutes";
}

function mHostOnText() {
  return mHostingInBrowser ? "This browser" : "Lobby server";
}

function mListedText() {
  return mHostingInBrowser && mHostPublic === false ?
    "Private (code)" :
    "Public";
}

// The hosting note's two lines, while this browser hosts: a hidden tab slows
// the room, and in a Worker only a locked phone does (host_hidden.ts)
const HOST_TAB_NOTE = [
  "Keep this tab in front and the screen on",
  "while you host, or the game stalls.",
] as const;
const HOST_WORKER_NOTE = [
  "Keep the screen on while you host: a",
  "locked phone stops the game.",
] as const;

function mGameOptionsDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.multiplayer);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  // Begin game button
  mDrawTextBox(152, 32, 10, 1);
  mPrint(160, 40, "begin game");

  // Max players
  mPrint(0, 56, "      Max players");
  mPrint(160, 56, String(maxplayers));

  // Game type
  mPrint(0, 64, "        Game Type");
  mPrint(160, 64, mGameTypeName());

  // Teamplay
  mPrint(0, 72, "         Teamplay");
  mPrint(160, 72, mTeamplayName());

  // Skill
  mPrint(0, 80, "            Skill");
  mPrint(160, 80, mSkillName());

  // Frag limit and time limit. The engine reads these cvars only here;
  // QuakeC reads them with cvar(). Like Game Type, Teamplay and Skill, they
  // set the local cvars: the room request carries only map and maxplayers.
  mPrint(0, 88, "       Frag Limit");
  mPrint(160, 88, mFragLimitText());

  mPrint(0, 96, "       Time Limit");
  mPrint(160, 96, mTimeLimitText());

  // Episode
  mPrint(0, 112, "         Episode");
  mPrint(160, 112, menuGame.rooms.episodes()[startepisode].description);

  // Level
  mPrint(0, 120, "           Level");
  const level = mStartLevel();
  mPrint(160, 120, level.description);
  mPrint(160, 128, level.name);

  // Web addition: where the room runs, and whether the lobby lists it
  mPrint(0, 136, "          Host on");
  mPrint(160, 136, mHostOnText());
  mPrint(0, 144, "           Listed");
  mPrint(160, 144, mListedText());

  // Start Game's room request: progress, or why it failed
  if (mCreateroomPending === true) {
    mPrintWhite(0, 160, "Creating room...");
  } else if (menuState.mReturnReason.length !== 0) {
    mPrintWhite(0, 160, menuState.mReturnReason.substring(0, 40));
  } else if (mHostingInBrowser) {
    // Web addition: a hidden tab slows or stops the room (host_hidden.ts),
    // unless its server runs in a Worker, where only a locked phone does
    const note = localServerLink() === null ? HOST_TAB_NOTE : HOST_WORKER_NOTE;
    mPrint(0, 160, note[0]);
    mPrint(0, 168, note[1]);
  }

  // Cursor
  mDrawCharacter(
    144,
    gameoptionsCursorTable[gameoptionsCursor],
    12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
  );
}

/** @see WinQuake/menu.c M_NetStart_Change */
function mNetStartChange(dir: number) {
  switch (gameoptionsCursor) {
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
      const count = menuGame.rooms.teamplayNames().length - 1;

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

      const numEpisodes = menuGame.rooms.numEpisodes();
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
      const count = menuGame.rooms.episodes()[startepisode].levels;
      if (startlevel < 0) {
        startlevel = count - 1;
      }
      if (startlevel >= count) {
        startlevel = 0;
      }
      break;
    }

    case 9: // Web addition: Host on
      if (mHostingInBrowser === false && mCanHostInBrowser() === false) {
        menuState.mReturnReason = M_HOST_HERE_REASON;
        break;
      }

      mHostingInBrowser = !mHostingInBrowser;
      menuState.mReturnReason = "";
      break;

    case 10: // Web addition: Listed (rooms on the lobby server always are)
      if (mHostingInBrowser) {
        mHostPublic = !mHostPublic;
      }
      break;
  }
}

function mCanHostInBrowser() {
  return qcServices.netCanHostInBrowser !== null &&
    qcServices.netHostRoom !== null &&
    qcServices.netCanHostInBrowser() === true;
}

// The room options Start Game sends, from the menu's cvars
function mGameOptionValues() {
  return {
    coop: coop.value !== 0 ? 1 : 0,
    teamplay: Math.trunc(teamplay.value),
    skill: Math.trunc(skill.value),
    fraglimit: Math.trunc(cvarVariableValue("fraglimit")),
    timelimit: Math.trunc(cvarVariableValue("timelimit")),
  };
}

/** rtc_lobby.ts rejects a host with an Error that may be cancelled */
interface HostRoomError extends Error {
  cancelled?: boolean;
}

/**
 * Web addition: Start Game with Host on "This browser". Starts a listen server
 * as menu.c's begin game does, with listen 1 and the room's exit rules
 * (room_rules.ts) before the map, then registers the room with the lobby once
 * the map is up (src/platform/browser/net/rtc_lobby.ts), which resets the exit
 * rules when the
 * room ends.
 */
function mHostInBrowser(mapName: string) {
  if (mCanHostInBrowser() === false) {
    menuState.mReturnReason = M_HOST_HERE_REASON;
    return;
  }

  menuState.mReturnReason = "";
  const options = mGameOptionValues();
  const rules = roomExitRuleValues(options);
  const spawnCount = localServer().spawnCount;

  if (localServer().active) {
    cbufAddText("disconnect\n");
  }

  cbufAddText("maxplayers " + maxplayers + "\n");
  cbufAddText("listen 1\n");
  cbufAddText("noexit " + rules.noexit + "\n");
  cbufAddText("samelevel " + rules.samelevel + "\n");

  scrBeginLoadingPlaque();

  cbufAddText("map " + mapName + "\n");

  setKeyDest(key_game);
  menuState.mState = m_none;

  // mCanHostInBrowser checked netHostRoom above
  qcServices.netHostRoom!(
    {
      map: mapName,
      hostName: cl_name.string,
      public: mHostPublic,
      options,
    },
    spawnCount,
    true,
  ).then((reply) => {
    const room = reply as NetRoom & { id: string; public?: boolean };
    conPrintf(
      "Room code: %s (%s)\n",
      room.id,
      room.public === true ? "listed" : "private",
    );
    scrCenterPrint("Room code: " + room.id);
    // The address to share
    history.replaceState(null, "", sysPageURL(room.id));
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
function mCancelCreateRoom() {
  if (mCreateroomPending === false) {
    return;
  }

  mCreateroomPending = false;
  mCreateroomToken++;
  turnstileCancel();
  scrEndLoadingPlaque();
}

// True when the reply for token should still be acted on.
function mCreateRoomCurrent(token: number) {
  return mCreateroomPending === true && token === mCreateroomToken &&
    menuState.mState === m_gameoptions && getKeyDest() !== key_game;
}

// A reply that came after the player left the menu by a path that didn't
// cancel the request (the console, another menu command): release Enter.
function mCreateRoomStale(token: number) {
  if (token === mCreateroomToken) {
    mCreateroomPending = false;
    scrEndLoadingPlaque();
  }
}

function mCreateRoomFailed(reason: string) {
  conPrintf("Failed to create room: " + reason + "\n");
  mCreateroomPending = false;
  menuState.mReturnReason = reason;
  // No map is coming to take the plaque down, and it hides the menu
  scrEndLoadingPlaque();
  // A lobby that only lists rooms hosted in browsers refuses with this
  // (apps/lobby/worker/src/lobby_core.js): choose the way that works there
  if (reason.includes("can't start rooms") && mCanHostInBrowser()) {
    mHostingInBrowser = true;
    // Lobby server rooms are listed, as the Listed row said
    mHostPublic = true;
    menuState.mReturnReason = "Press begin to host in this browser";
  }
}

/** @see WinQuake/menu.c M_GameOptions_Key */
function mGameOptionsKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mCancelCreateRoom();
      menuGame.mMenuMultiPlayerF();
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      gameoptionsCursor--;
      if (gameoptionsCursor < 0) {
        gameoptionsCursor = NUM_GAMEOPTIONS - 1;
      }
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      gameoptionsCursor++;
      if (gameoptionsCursor >= NUM_GAMEOPTIONS) {
        gameoptionsCursor = 0;
      }
      break;

    case K_LEFTARROW:
      if (gameoptionsCursor === 0) {
        break;
      }
      qcServices.sLocalSound("misc/menu3.wav");
      mNetStartChange(-1);
      break;

    case K_RIGHTARROW:
      if (gameoptionsCursor === 0) {
        break;
      }
      qcServices.sLocalSound("misc/menu3.wav");
      mNetStartChange(1);
      break;

    case K_ENTER:
      // A room request is already in flight: a second Enter would
      // create a second room.
      if (gameoptionsCursor === 0 && mCreateroomPending === true) {
        break;
      }
      qcServices.sLocalSound("misc/menu2.wav");
      if (gameoptionsCursor === 0) {
        // Begin game - create room on server first
        const mapName = mStartLevel().name;

        if (mHostingInBrowser === true) {
          mHostInBrowser(mapName);
          return;
        }

        // Create room on the lobby server and connect as client
        if (qcServices.netCreateRoom !== null) {
          // Check that the browser has a remote transport before attempting
          if (
            qcServices.netMultiplayerAvailable === null ||
            qcServices.netMultiplayerAvailable() === false
          ) {
            alert(
              "Multiplayer requires a browser with WebTransport, WebSocket or WebRTC support.",
            );
            menuGame.mMenuMainF();
            return;
          }

          const serverUrl = qcServices.netLobbyServer !== null ?
            qcServices.netLobbyServer() :
            null;
          if (serverUrl === null) {
            menuState.mReturnReason = M_BAD_LOBBY_REASON;
            return;
          }

          menuState.mReturnReason = "";
          mCreateroomPending = true;
          const token = ++mCreateroomToken;

          scrBeginLoadingPlaque();

          qcServices.netCreateRoom(serverUrl, {
            map: mapName,
            maxPlayers: maxplayers,
            hostName: cl_name.string,
            options: mGameOptionValues(),
          }).then((reply) => {
            const room = reply as NetRoom | null | undefined;
            if (mCreateRoomCurrent(token) === false) {
              // The player left Start Game; don't pull them into the room.
              conPrintf("Ignoring room created after Start Game was left\n");
              mCreateRoomStale(token);
              return;
            }

            if (
              room == null || typeof room.id !== "string" ||
              room.id.length === 0
            ) {
              mCreateRoomFailed("Invalid room response from server");
              return;
            }

            // Connect to the room server on its own port
            // (WebTransport), through the lobby's proxy path for it
            // (WebSocket), or through the lobby by room id.
            // netRoomURL encodes the id and checks the port, so
            // neither can end the quoted connect argument.
            const connectUrl = qcServices.netRoomURL !== null ?
              qcServices.netRoomURL(serverUrl, room) :
              null;
            if (connectUrl === null) {
              mCreateRoomFailed("Invalid room response from server");
              return;
            }

            mCreateroomPending = false;

            let roomInfo = room.id;
            if (room.port != null) {
              roomInfo += " on port " + room.port;
            }

            conPrintf("Room created: " + roomInfo + "\n");
            // Update browser URL so user can share it
            history.replaceState(null, "", sysPageURL(room.id));

            // Dismiss the menu before connecting (like original Quake)
            setKeyDest(key_game);
            menuState.mState = m_none;

            // Connect to the remote server as a client (not local game)
            // The remote server is the authoritative game server
            cbufAddText('connect "' + connectUrl + '"\n');
          }).catch((e) => {
            const reason = e instanceof Error ? e.message : String(e);
            if (mCreateRoomCurrent(token) === false) {
              conPrintf("Failed to create room: " + reason + "\n");
              mCreateRoomStale(token);
              return;
            }

            mCreateRoomFailed(reason);
          });

          return;
        }

        // Fallback: no lobby functions - start local game
        if (localServer().active) {
          cbufAddText("disconnect\n");
        }

        cbufAddText("listen 0\n");
        cbufAddText("maxplayers " + maxplayers + "\n");

        scrBeginLoadingPlaque();

        cbufAddText("map " + mapName + "\n");
        return;
      }

      mNetStartChange(1);
      break;
  }
}

// The rows in cursor order (gameoptionsCursorTable), then the room
// request's progress or why it failed
function mGameOptionsRows() {
  const level = mStartLevel();
  const rows = [
    mRow("gameoptions.begin", "begin game"),
    mRow("gameoptions.maxplayers", "Max players", "choice", String(maxplayers)),
    mRow("gameoptions.game_type", "Game Type", "choice", mGameTypeName()),
    mRow("gameoptions.teamplay", "Teamplay", "choice", mTeamplayName()),
    mRow("gameoptions.skill", "Skill", "choice", mSkillName()),
    mRow("gameoptions.fraglimit", "Frag Limit", "choice", mFragLimitText()),
    mRow("gameoptions.timelimit", "Time Limit", "choice", mTimeLimitText()),
    mRow(
      "gameoptions.episode",
      "Episode",
      "choice",
      menuGame.rooms.episodes()[startepisode].description,
    ),
    mRow(
      "gameoptions.level",
      "Level",
      "choice",
      level.description + " (" + level.name + ")",
    ),
    mRow("gameoptions.host_on", "Host on", "choice", mHostOnText()),
    mRow("gameoptions.listed", "Listed", "choice", mListedText()),
  ];
  if (mCreateroomPending === true) {
    rows.push(mRow("gameoptions.status", "Creating room..."));
  } else if (menuState.mReturnReason.length !== 0) {
    rows.push(mRow("gameoptions.status", menuState.mReturnReason));
  } else if (mHostingInBrowser) {
    const note = localServerLink() === null ? HOST_TAB_NOTE : HOST_WORKER_NOTE;
    rows.push(mRow("gameoptions.status", note[0] + " " + note[1]));
  }
  return rows;
}

export const gameOptionsScreen: MenuScreen = mScreen({
  draw: mGameOptionsDraw,
  key: mGameOptionsKey,
  rowAt: (vy) => mTableRowAt(vy, gameoptionsCursorTable, NUM_GAMEOPTIONS),
  hover: (row) => {
    gameoptionsCursor = row;
  },
  click: (row) => {
    gameoptionsCursor = row;
    mGameOptionsKey(K_ENTER);
  },
  cursor: () => gameoptionsCursor,
  rows: mGameOptionsRows,
});
