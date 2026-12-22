// Origin: Icaro
//
// Per-IP connection counting for the servers (web-only, no C counterpart):
// the game server's handshakes and sessions (apps/room-server/connection_accept.ts)
// are capped in total and from one address. ipCountKey is what counts as one
// address, there and in the lobby (apps/lobby/).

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

/**
 * What the per-IP limits count `ip` under: an IPv6 address's /64, since one
 * client usually has all of it, and anything else (IPv4, IPv4-mapped IPv6,
 * "unknown") as it is. Logs, BLOCKED_HOSTS and Turnstile take the whole address.
 */
export function ipCountKey(ip: string): string {
  if (ip.includes(":") === false || ip.includes(".")) return ip;
  const halves = ip.toLowerCase().split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail = halves.length < 2 || halves[1] === "" ?
    [] :
    halves[1].split(":");
  const zeros = 8 - head.length - tail.length;
  if (halves.length === 1 ? zeros !== 0 : zeros < 1) return ip;
  const groups = [...head, ...new Array(zeros).fill("0"), ...tail]
    .map((g) => Number.parseInt(g, 16));
  if (groups.some((g) => Number.isNaN(g) || g > 0xffff)) return ip;
  // IPv4-mapped written in hex: its /64 would be every IPv4 address
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return ip;
  }
  return groups.slice(0, 4).map((g) => g.toString(16)).join(":") + "::/64";
}
