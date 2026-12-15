// Origin: Icaro
//
// The servers' log of who connects and why a join was refused or dropped
// (web-only, no C counterpart): the room server's two transports and the
// engine's svDropClient, and the lobby. These lines go straight to the log,
// past sysPrintf's quiet filter (sys.ts), so a new refusal needs no pattern
// there.
//
// Anyone who can reach the port can cause these lines, so each kind has a
// budget, and text from outside is cleaned before it is written.

/** A budget's window */
const JOIN_LOG_WINDOW_MS = 60 * 1000;
/** Lines a window for each reason a join is refused or dropped */
export const JOIN_LOG_REFUSALS = 10;
/** Lines a window for connections opened, and for connections closed */
export const JOIN_LOG_CONNECTIONS = 60;
/** The longest outside text a line holds */
const JOIN_LOG_MAX_TEXT = 120;

interface Budget {
  windowStart: number;
  lines: number;
  /** Lines not written since the last one that was */
  skipped: number;
}

const budgets = new Map<string, Budget>();

/**
 * Outside text (a name, an error's message) made safe for one line: cut short,
 * and anything but printable ASCII shown as "?", so it can't end the line,
 * move the cursor or reorder the text.
 */
export function joinLogClean(text: string): string {
  const cut = text.length > JOIN_LOG_MAX_TEXT ?
    text.slice(0, JOIN_LOG_MAX_TEXT) + "..." :
    text;
  return cut.replace(/[^\x20-\x7e]/g, "?");
}

/**
 * Spends one line of kind's budget. Returns the note to put in the line (""
 * or how many of its kind were skipped before it), or null to skip it.
 */
function _spend(kind: string, limit: number): string | null {
  const now = performance.now();
  let budget = budgets.get(kind);
  if (budget === undefined) {
    budget = { windowStart: now, lines: 0, skipped: 0 };
    budgets.set(kind, budget);
  } else if (now - budget.windowStart >= JOIN_LOG_WINDOW_MS) {
    budget.windowStart = now;
    budget.lines = 0;
  }
  if (budget.lines >= limit) {
    budget.skipped++;
    return null;
  }
  budget.lines++;
  const note = budget.skipped > 0 ?
    " (" + budget.skipped + " more not logged)" :
    "";
  budget.skipped = 0;
  return note;
}

/**
 * Logs one refused or dropped join: "<what>: <address>: <reason> (<detail>)".
 * what and reason are fixed text, never built from a client's input: the two
 * together have a budget of their own, so a flood of one refusal doesn't hide
 * another. What varies goes in detail, which may be anything. address is "" when
 * the server hasn't logged the connection's address.
 */
export function joinLog(
  what: string,
  address: string,
  reason: string,
  detail = "",
): void {
  const note = _spend(what + ": " + reason, JOIN_LOG_REFUSALS);
  if (note === null) return;
  console.log(
    what + note + ": " +
      (address !== "" ? joinLogClean(address) + ": " : "") + reason +
      (detail !== "" ? " (" + joinLogClean(detail) + ")" : ""),
  );
}

/**
 * Logs a connection opened or closed, as "<what> <address><detail>". Each what
 * has its own budget.
 */
export function joinLogConnection(
  what: "Connection from" | "Connection closed:" | "Room connection from",
  address: string,
  detail = "",
): void {
  const note = _spend(what, JOIN_LOG_CONNECTIONS);
  if (note === null) return;
  console.log(what + " " + joinLogClean(address + detail) + note);
}
