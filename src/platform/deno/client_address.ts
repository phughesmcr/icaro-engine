// Origin: Icaro
//
// Client address behind a proxy (no C counterpart), for
// apps/room-server/websocket_server.ts.

const IP_TEXT = /^[0-9A-Fa-f:.]{2,45}$/;

function _isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "::1" || host.startsWith("127.") ||
    host.startsWith("::ffff:127.");
}

/**
 * The client's IP for session limits and logs. Behind a local proxy the
 * peer is loopback, so a loopback peer's CF-Connecting-IP header (Cloudflare's)
 * is used. Anything else is the peer itself.
 *
 * trustAnyPeer (-trustproxy) is for a listener that only a proxy can reach but
 * whose peer isn't loopback: a Cloudflare Container, reachable only through its
 * Durable Object. The header is then used whatever the peer. Never use it on a
 * port that anything other than the proxy can reach: every client could then
 * pick its own address and dodge the per-IP limits.
 *
 * Cloudflare documents CF-Connecting-IP as the client address it sends from
 * its edge to the origin, and recommends it over X-Forwarded-For
 * (https://developers.cloudflare.com/fundamentals/reference/http-headers/).
 * The page does not mention Tunnel traffic by name, and the "Remove visitor
 * IP headers" Managed Transform strips it; without it every tunnel client
 * shares 127.0.0.1 and the per-IP limits apply to all of them together.
 */
export function WS_ClientAddress(
  headers: Headers,
  remoteHostname: string,
  trustAnyPeer = false,
): string {
  if (trustAnyPeer || _isLoopback(remoteHostname)) {
    const ip = (headers.get("cf-connecting-ip") ?? "").trim();
    if (IP_TEXT.test(ip)) return ip;
  }
  return remoteHostname;
}
