// Origin: Icaro
// What a page built for a game says of itself in its <meta> tags, which
// tools/client-build/ writes (join.js, and game_settings.js from the game's
// icaro.json). These come from the page alone, never a pak: a pak a player or a link adds must
// not name the site, nor choose a lobby that is used without asking.

/** The <meta name> of the game directory the page starts (join.js). */
export const PAGE_GAME_META = "icaro-game";

/** The <meta name> of the game's name. */
export const PAGE_NAME_META = "icaro-name";

/** The <meta name> of the game's own lobby, a wss: address. */
export const PAGE_LOBBY_META = "icaro-lobby";

/**
 * The <meta name> of a page built for a single-player game, icaro.json's
 * players.max of 1 (tools/client-build/game_settings.js). It offers no rooms.
 */
export const PAGE_SOLO_META = "icaro-solo";

/**
 * The <meta name> of a page packaged for itch.io (tools/client-build/itch.js),
 * holding the address of the game's itch page, icaro.json's url. It has no
 * service worker, and itch's games share one origin.
 */
export const PAGE_ITCH_META = "icaro-itch";

/** The content of the page's <meta name="name">, or null without one. */
export function pageSetting(
  name: string,
  doc: Document | undefined = globalThis.document,
): string | null {
  // a test's stand-in document may have no querySelector
  const meta = doc?.querySelector?.('meta[name="' + name + '"]');
  const content = meta?.getAttribute("content") ?? "";
  return content === "" ? null : content;
}

/**
 * The game's page on itch.io, whose frame shows this one, or null on a page not
 * packaged for itch.io
 */
export function pageItchURL(
  doc: Document | undefined = globalThis.document,
): string | null {
  return pageSetting(PAGE_ITCH_META, doc);
}

/** Whether the page is packaged for itch.io, where no player's data is kept */
export function pageOnItch(
  doc: Document | undefined = globalThis.document,
): boolean {
  return pageItchURL(doc) !== null;
}

/**
 * Whether rooms can be offered: not on a single-player game's page, whatever
 * its lobby, and not on an itch.io page with no lobby of its own, whose
 * default, /mp on the page's host, is itch's CDN. A ?room= link still joins:
 * someone chose it, and the room's server decides who fits.
 */
export function pageHasRooms(
  doc: Document | undefined = globalThis.document,
): boolean {
  if (pageSetting(PAGE_SOLO_META, doc) !== null) return false;
  return pageOnItch(doc) === false ||
    pageSetting(PAGE_LOBBY_META, doc) !== null;
}
