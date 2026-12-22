// Origin: Icaro
// Web-only, for a game on itch.io (tools/client-build/itch.js). An invite links
// to the game's itch page (src/ui/menu/invite.ts), which doesn't pass its query
// to the frame the game runs in. Chromium tells the frame that page's whole
// address as its referrer, so the room's code is read from there. Firefox and
// Safari give its origin alone, and a player there types the code.
//
// The itch page keeps its ?room= after the player leaves the room, so the codes
// of the rooms left in this tab are kept in sessionStorage, and a reload of
// either page doesn't go back to one.

import type { SysPage } from "../../../src/platform/sys.ts";
import { introRoomCode } from "./launcher.ts";

/** sessionStorage: this and the code of each room left */
const LEFT_KEY = "icaro_left_";

/** The room a query (with its "?") names, or null */
function roomOf(search: string): string | null {
  return introRoomCode(new URLSearchParams(search).get("room"));
}

// not URL.parse, which Safari has only from 18
function parsed(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// The address went from one room (or none, null) to another
function moved(from: string | null, to: string | null): void {
  if (from === to) return;
  try {
    if (from !== null) sessionStorage.setItem(LEFT_KEY + from, "1");
    if (to !== null) sessionStorage.removeItem(LEFT_KEY + to);
  } catch {
    // no storage: itchRoom then takes no code
  }
}

function hasLeft(room: string): boolean {
  try {
    return sessionStorage.getItem(LEFT_KEY + room) !== null;
  } catch {
    // it can't be told, and nobody may be sent back to a room they left
    return true;
  }
}

/**
 * The code of the room the itch page at itchURL was opened with, for a page
 * whose own query (search) names none and that hasn't left that room, or null.
 * The referrer is untrusted: it counts only on itchURL's origin, and nothing
 * but a valid room code is read from it.
 */
export function itchRoom(
  itchURL: string,
  { search, origin }: { search: string; origin: string } = location,
  referrer: string = document.referrer,
): string | null {
  const from = parsed(referrer);
  if (from === null) return null;
  const room = roomOf(from.search);
  if (from.origin === origin) {
    // this frame's last page, such as the game before its Launcher row
    moved(room, roomOf(search));
    return null;
  }
  if (
    from.origin !== parsed(itchURL)?.origin || room === null ||
    new URLSearchParams(search).has("room")
  ) return null;
  return hasLeft(room) ? null : room;
}

/** hooks, noting the rooms that the address leaves for itchRoom */
export function itchPageHooks(hooks: SysPage): SysPage {
  return {
    ...hooks,
    replaceURL: (url) => {
      const from = roomOf(hooks.search());
      hooks.replaceURL(url);
      moved(from, roomOf(hooks.search()));
    },
  };
}
