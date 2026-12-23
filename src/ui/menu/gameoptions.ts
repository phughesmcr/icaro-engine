// Origin: WinQuake/menu.c
// the game options menu (Start Game): the room's rules and level, and starting it
// in this browser

import type { MenuLevel } from "./game.ts";
import { cl_name } from "../../client/connection.ts";
import { scrBeginLoadingPlaque } from "../screen/screen.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { conPrintf } from "../../console/console.ts";
import { cvarSetValue, cvarVariableValue } from "../../console/cvar.ts";
import { comGameSettings } from "../../fs/game_settings.ts";
import type { GameRoomType } from "../../platform/game_settings.ts";
import { MAX_BROWSER_HOST_CLIENTS } from "../../sim/limits.ts";
import { coop, skill, teamplay } from "../../sim/rules_cvars.ts";
import { localServer, localServerLink } from "../../host/local_server.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_console,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { sysPageReplaceURL, sysPageURL } from "../../platform/sys.ts";
import {
  mDrawCursor,
  mDrawPic,
  mDrawTextBox,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mTableRowAt,
} from "./draw.ts";
import { mEndLocalGame, mInGame } from "./dispatch.ts";
import { menuGame } from "./game.ts";
import {
  M_BAD_LOBBY_REASON,
  mFindLobbyList,
  mLobbyListsRooms,
} from "./join.ts";
import { mMenuInviteF } from "./invite.ts";
import { mMainContinue } from "./main.ts";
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
import { mTapConfirm } from "./big_rows.ts";

// GAME OPTIONS MENU (New Game)

/** @see WinQuake/menu.c gameoptions_cursor */
let gameoptionsCursor = 0;
// Web addition: the last row, Listed, which a lobby without a list doesn't show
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
];
// Web addition, a deviation from M_GameOptions: a game's icaro.json leaves rows
// out, gives the first Max players and Game Type, and caps Max players
// (platform/game_settings.ts). Without one, the menu is as above.

/** The rows of gameoptionsCursorTable this game shows, Listed last */
const mShownRows: number[] = gameoptionsCursorTable.map((_, row) => row);
/** Where each of mShownRows is drawn: a row left out closes up */
const mShownY: number[] = gameoptionsCursorTable.slice();
const LISTED_ROW = 9;
const HIDEABLE_ROWS = { teamplay: 3, fraglimit: 5, timelimit: 6 } as const;
let mHiddenCvars: readonly string[] = [];
let mMaxPlayersLimit = MAX_BROWSER_HOST_CLIENTS;
// what the player set here, which the game's first choices don't undo
let mMaxPlayersChosen = false;
let mGameTypeChosen = false;
// the game's first Game Type, null without one
let mFirstGameType: GameRoomType | null = null;

/**
 * Whether the room is co-op: the game's first choice until the player makes
 * one. The cvar is set only by that or by beginning, as opening the menu over
 * a running game must not change its rules.
 */
function mRoomCoop(): boolean {
  return mGameTypeChosen || mFirstGameType === null ?
    coop.value !== 0 :
    mFirstGameType === "coop";
}

/** The rows on screen: Listed, the last, only with a list to be on */
function mNumGameOptions(): number {
  return mLobbyListsRooms() ? mShownRows.length : mShownRows.length - 1;
}

/** Takes the mounted game's room settings; the menu reads them as it opens. */
function mApplyGameSettings(): void {
  const { players, rooms } = comGameSettings();
  mHiddenCvars = rooms.hide;
  mShownRows.length = 0;
  mShownY.length = 0;
  let closed = 0;
  for (let row = 0; row < gameoptionsCursorTable.length; row++) {
    if (rooms.hide.some((name) => HIDEABLE_ROWS[name] === row)) {
      closed += 8;
      continue;
    }
    mShownRows.push(row);
    mShownY.push(gameoptionsCursorTable[row] - closed);
  }
  // a room has at least two, as the menu always offered; this tab hosts it,
  // so a game's players.max for a dedicated room is cut to what a tab holds
  mMaxPlayersLimit = Math.max(
    2,
    Math.min(players.max ?? MAX_BROWSER_HOST_CLIENTS, MAX_BROWSER_HOST_CLIENTS),
  );
  if (mMaxPlayersChosen === false && players.default !== null) {
    maxplayers = Math.max(2, players.default);
  }
  maxplayers = Math.min(maxplayers, mMaxPlayersLimit);
  mFirstGameType = rooms.type;
}
/** Web addition: shown where Listed would be */
const INVITE_NOTE = "Friends join by your link or room code.";
// Web addition: whether the lobby lists the room
let mHostPublic = false;
const M_HOST_HERE_REASON = "This browser can't host: no WebRTC";

let maxplayers = 4;
let startepisode = 0;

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

  if (mCanHostInBrowser()) mFindLobbyList();

  if (maxplayers === 0) {
    maxplayers = localServer().maxClients;
  }
  mApplyGameSettings();
  if (maxplayers < 2) {
    maxplayers = mMaxPlayersLimit;
  }
  if (gameoptionsCursor >= mNumGameOptions()) gameoptionsCursor = 0;
}

/** @see WinQuake/menu.c M_GameOptions_Draw */
// What the rows show, for mGameOptionsDraw and mGameOptionsRows

function mGameTypeName() {
  return mRoomCoop() ? "Cooperative" : "Deathmatch";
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

function mListedText() {
  return mHostPublic ? "Public" : "Private (code)";
}

// The hosting note's two lines: the server's Worker
// keeps a room going in a hidden tab, but a locked phone stops it
// (host_hidden.ts)
const HOST_NOTE = [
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

  for (let i = 1; i < mNumGameOptions(); i++) {
    mGameOptionsDrawRow(mShownRows[i], mShownY[i]);
  }
  if (!mLobbyListsRooms() && mCanHostInBrowser()) {
    mPrint(0, mShownY[mShownY.length - 1], INVITE_NOTE);
  }

  // Why Start Game failed
  if (menuState.mReturnReason.length !== 0) {
    mGameOptionsDrawReason(160);
  } else if (mCanHostInBrowser()) {
    // Web addition: a locked phone stops the room
    mPrint(0, 160, HOST_NOTE[0]);
    mPrint(0, 168, HOST_NOTE[1]);
  }

  mDrawCursor(144, mShownY[gameoptionsCursor]);
}

const GAMEOPTIONS_LABELS = [
  "",
  "      Max players",
  "        Game Type",
  "         Teamplay",
  "            Skill",
  "       Frag Limit",
  "       Time Limit",
  "         Episode",
  "           Level",
  "           Listed", // web addition: whether the lobby lists the room
];

// The engine reads the two limits' cvars only here; QuakeC reads them with
// cvar(). Like Game Type, Teamplay and Skill, they set the cvars the room's
// server runs with.
function mGameOptionsValue(i: number): string {
  switch (i) {
    case 1:
      return String(maxplayers);
    case 2:
      return mGameTypeName();
    case 3:
      return mTeamplayName();
    case 4:
      return mSkillName();
    case 5:
      return mFragLimitText();
    case 6:
      return mTimeLimitText();
    case 7:
      return menuGame.rooms.episodes()[startepisode].description;
    case 8:
      return mStartLevel().description;
    case 9:
      return mListedText();
    default:
      return "begin game";
  }
}

// The level's row has its map's name on a second line
function mGameOptionsDrawRow(i: number, y: number) {
  mPrint(0, y, GAMEOPTIONS_LABELS[i]);
  mPrint(160, y, mGameOptionsValue(i));
  if (i === 8) mPrint(160, y + 8, mStartLevel().name);
}

function mGameOptionsDrawReason(y: number) {
  const lines = menuState.mReturnReason.match(/.{1,40}(?: |$)|.{40}/g) ?? [];
  for (let i = 0; i < lines.length; i++) mPrintWhite(0, y + i * 8, lines[i]);
}

function mGameOptionsDrawFooter(y: number) {
  if (menuState.mReturnReason.length !== 0) {
    mGameOptionsDrawReason(y);
  } else if (mCanHostInBrowser()) {
    mPrint(0, y, HOST_NOTE[0]);
    mPrint(0, y + 8, HOST_NOTE[1]);
    if (!mLobbyListsRooms()) mPrint(0, y + 16, INVITE_NOTE);
  }
}

/** @see WinQuake/menu.c M_NetStart_Change */
function mNetStartChange(dir: number) {
  switch (mShownRows[gameoptionsCursor]) {
    case 1: // Max players
      // menu.c also shows a "see techinfo.txt" box when the cap is hit.
      // It points at command-line parms the browser has no way to pass,
      // so it is left out.
      mMaxPlayersChosen = true;
      maxplayers += dir;
      if (maxplayers > mMaxPlayersLimit) {
        maxplayers = mMaxPlayersLimit;
      }
      if (maxplayers < 2) {
        maxplayers = 2;
      }
      break;

    case 2: // Game type (coop/deathmatch)
      cvarSetValue("coop", mRoomCoop() ? 0 : 1);
      mGameTypeChosen = true;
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

    case 9: // Web addition: Listed
      mHostPublic = !mHostPublic;
      break;
  }
}

function mCanHostInBrowser() {
  return qcServices.netCanHostInBrowser !== null &&
    qcServices.netHostRoom !== null &&
    qcServices.netCanHostInBrowser() === true;
}

// The room options the lobby lists, from the menu's cvars
function mGameOptionValues() {
  return {
    coop: mRoomCoop() ? 1 : 0,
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
 * Web addition: Start Game's begin game. Starts a listen server
 * as menu.c's begin game does, with listen 1 and the room's exit rules
 * (room_rules.ts) before the map, then registers the room with the lobby once
 * the map is up (src/platform/browser/net/rtc_lobby.ts), which resets the exit
 * rules when the room ends.
 */
function mHostInBrowser(mapName: string) {
  if (mCanHostInBrowser() === false) {
    menuState.mReturnReason = M_HOST_HERE_REASON;
    return;
  }

  if (localServerLink() === null) {
    menuState.mReturnReason = "No local server to host with";
    return;
  }

  menuState.mReturnReason = "";
  const options = mGameOptionValues();
  const rules = roomExitRuleValues(options);
  const spawnCount = localServer().spawnCount;

  mEndLocalGame();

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
      public: mHostPublic && mLobbyListsRooms(),
      options,
    },
    spawnCount,
    true,
  ).then((reply) => {
    const room = reply as { id: string; public?: boolean };
    conPrintf(
      "Room code: %s (%s)\n",
      room.id,
      room.public === true ? "listed" : "private",
    );
    // The address to share
    sysPageReplaceURL(sysPageURL(room.id));
    if (getKeyDest() === key_game) mMenuInviteF(mMainContinue);
  }).catch((e: HostRoomError) => {
    // A newer Start Game, or the game ending first, isn't a failure
    if (e instanceof Error && e.cancelled === true) return;
    const reason = e instanceof Error ? e.message : String(e);
    conPrintf("Hosting failed: %s\n", reason);
    // The console already shows it
    if (getKeyDest() === key_console) return;
    mMenuGameOptionsF();
    menuState.mReturnReason = reason;
  });
}

/** @see WinQuake/menu.c M_GameOptions_Key */
function mGameOptionsKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMultiPlayerF();
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      gameoptionsCursor--;
      if (gameoptionsCursor < 0) {
        gameoptionsCursor = mNumGameOptions() - 1;
      }
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      gameoptionsCursor++;
      if (gameoptionsCursor >= mNumGameOptions()) {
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
      qcServices.sLocalSound("misc/menu2.wav");
      if (gameoptionsCursor === 0) {
        const mapName = mStartLevel().name;
        cvarSetValue("coop", mRoomCoop() ? 1 : 0);
        // a row the player can't see sets no rule
        for (const name of mHiddenCvars) cvarSetValue(name, 0);

        if (qcServices.netHostRoom !== null) {
          if (
            qcServices.netLobbyServer !== null &&
            qcServices.netLobbyServer() === null
          ) {
            menuState.mReturnReason = M_BAD_LOBBY_REASON;
            return;
          }
          mHostInBrowser(mapName);
          return;
        }

        // Fallback: no lobby functions - start local game
        mEndLocalGame();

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

// The rows in cursor order (gameoptionsCursorTable), then why Start Game
// failed or the hosting note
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
  ];
  const listed = mLobbyListsRooms();
  if (listed) {
    rows.push(mRow("gameoptions.listed", "Listed", "choice", mListedText()));
  }
  // in the cursor's order, so a row's index is its cursor
  for (let row = LISTED_ROW - 1; row > 0; row--) {
    if (mShownRows.includes(row) === false) rows.splice(row, 1);
  }
  if (menuState.mReturnReason.length !== 0) {
    rows.push(mRow("gameoptions.status", menuState.mReturnReason));
  } else if (mCanHostInBrowser()) {
    const note = HOST_NOTE[0] + " " + HOST_NOTE[1];
    rows.push(mRow(
      "gameoptions.status",
      listed ? note : INVITE_NOTE + " " + note,
    ));
  }
  return rows;
}

export const gameOptionsScreen: MenuScreen = mScreen({
  draw: mGameOptionsDraw,
  key: mGameOptionsKey,
  big: {
    title: () => "New Game",
    count: mNumGameOptions,
    drawRow: (i, y) =>
      mGameOptionsDrawRow(
        mShownRows[i],
        mShownRows[i] === 8 ? y - 4 : y,
      ),
    cursorX: 144,
    footerHeight: 26,
    drawFooter: mGameOptionsDrawFooter,
  },
  rowAt: (vy) => mTableRowAt(vy, mShownY, mNumGameOptions()),
  hover: (row) => {
    gameoptionsCursor = row;
  },
  click: (row) => {
    gameoptionsCursor = row;
    mTapConfirm(
      row === 0 && mInGame() ? "Leave this game\nto begin a new one?\n" : null,
      () => mGameOptionsKey(K_ENTER),
    );
  },
  cursor: () => gameoptionsCursor,
  rows: mGameOptionsRows,
});
