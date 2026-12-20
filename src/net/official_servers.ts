// Origin: Icaro
// The game's official servers, which the page lists in Join Game. Their list is
// apps/web/src/official_servers.ts.

import {
  sysPageHasContent,
  sysPageLink,
  sysPageOpenURL,
  sysPageReplaceURL,
} from "../platform/sys.ts";

/** A game server the page's owner runs */
export interface OfficialServer {
  /** What Join Game shows */
  readonly name: string;
  /** Its wss:// address, as `sysParseLobbyURL` returns it */
  readonly address: string;
  /** The game data it runs, as a link's `?base=` */
  readonly base: string;
  /** The game directories it runs over the base, as `?game=` */
  readonly games: readonly string[];
}

let officialServers: readonly OfficialServer[] = [];

export function netSetOfficialServers(
  servers: readonly OfficialServer[],
): void {
  officialServers = servers;
}

export function netOfficialServers(): readonly OfficialServer[] {
  return officialServers;
}

/** The link to server, which names the game data it runs */
function netOfficialServerURL(server: OfficialServer): string {
  const params = new URLSearchParams();
  params.set("base", server.base);
  for (const game of server.games) params.append("game", game);
  params.set("connect", server.address);
  return sysPageLink(params.toString());
}

/**
 * Puts server's link in the address bar, to share, and returns the address to
 * connect to. A page that runs other game data opens the link instead, which
 * starts again on the server's, and this returns null.
 */
export function netJoinOfficialServer(server: OfficialServer): string | null {
  const url = netOfficialServerURL(server);
  if (sysPageHasContent(server.base, server.games) === false) {
    sysPageOpenURL(url);
    return null;
  }
  sysPageReplaceURL(url);
  return server.address;
}
