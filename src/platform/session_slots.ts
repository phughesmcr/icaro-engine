// Origin: Icaro
//
// Per-IP connection counting for the servers (web-only, no C counterpart):
// the lobby's sessions and room proxies, and the handshakes and sessions of
// the WebTransport and WebSocket game drivers all cap how many connections
// are open in total and from one address. Each keeps one SessionSlots.

/** Counts open connections, in total and per IP, under two caps. */
export interface SessionSlots {
  /**
   * Take a slot for ip. Returns the function that gives it back (calling it
   * again does nothing), or null when the total or ip's count is at its cap.
   */
  reserve(ip: string): (() => void) | null;
  /** Slots taken, in total. */
  total(): number;
  /** Slots ip has taken. */
  countFor(ip: string): number;
}

/**
 * SessionSlots capped at max() in total and maxPerIp() per IP. The caps are
 * read on every reserve, so a server can change them while running; pass
 * () => Infinity for no cap.
 */
export function createSessionSlots(
  max: () => number,
  maxPerIp: () => number,
): SessionSlots {
  let total = 0;
  const byIp = new Map<string, number>();
  return {
    reserve(ip: string): (() => void) | null {
      const n = byIp.get(ip) ?? 0;
      if (total >= max() || n >= maxPerIp()) return null;
      total++;
      byIp.set(ip, n + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        total--;
        const left = (byIp.get(ip) ?? 1) - 1;
        if (left <= 0) byIp.delete(ip);
        else byIp.set(ip, left);
      };
    },
    total: () => total,
    countFor: (ip: string) => byIp.get(ip) ?? 0,
  };
}
