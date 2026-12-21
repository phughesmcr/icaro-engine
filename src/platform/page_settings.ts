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

/** The content of the page's <meta name="name">, or null without one. */
export function pageSetting(
  name: string,
  doc: Document | undefined = globalThis.document,
): string | null {
  const meta = doc?.querySelector('meta[name="' + name + '"]');
  const content = meta?.getAttribute("content") ?? "";
  return content === "" ? null : content;
}
