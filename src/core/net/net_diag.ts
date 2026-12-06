/**
 * Per-socket packet counters for showpackets, showdrop, r_netgraph and the
 * loss in ping and the scoreboard.
 * Ported from: QW/client/net_chan.c (showpackets, showdrop, net_drop) and
 * QW/client/cl_parse.c CL_CalcNet (the packet loss figure).
 *
 * Deviations: QW sends one packet per frame each way and its netgraph has a
 * column per client command, lost if no reply came back. Our server sends
 * once per tick however many moves arrive, so the window here has a column
 * per sequence number the peer sent, lost if that packet never arrived. It
 * measures the peer-to-us direction only. The transport hands over one
 * sequence for both lanes and drops stale packets itself, so a gap also
 * covers unreliables coalesced in its queue because we read too slowly (on a
 * server, that is most moves). Loopback has no sequences and isn't counted.
 */

import { Con_Printf } from "../common.ts";
import { cvar_t } from "../cvar.ts";
import type { qsocket_t } from "./net.ts";

export const showpackets = new cvar_t("showpackets", "0");
export const showdrop = new cvar_t("showdrop", "0");

/** QW's NET_TIMINGS: the columns of the netgraph and the loss window */
export const NET_TIMINGS = 256;
const NET_TIMINGSMASK = NET_TIMINGS - 1;

/** What a column of the window holds */
export const NET_COLUMN_OK = 1;
export const NET_COLUMN_DROPPED = 2;
/** QW's "invalid delta": arrived, but its entities couldn't be used */
export const NET_COLUMN_INVALID = 3;
/** A snapshot the server held back (svc_chokecount) */
export const NET_COLUMN_CHOKED = 4;

/** A socket's counters, indexed by sequence & (NET_TIMINGS - 1) */
export class net_diag_t {
  /** the socket's connecttime: sockets are pooled and reused */
  connecttime = 0;
  /** newest incoming sequence; meaningless while filled is 0 */
  highest = 0;
  /** columns in use, up to NET_TIMINGS */
  filled = 0;
  /** dropped columns among them */
  lost = 0;
  /** snapshots held back before the columns' packets */
  windowChoked = 0;
  /** snapshots held back since the connection began */
  choked = 0;
  /** packets showdrop would report, since the connection began */
  dropped = 0;
  outOfOrder = 0;
  /** the last outgoing sequence showpackets printed */
  sent = -1;
  /** round trip in seconds that a new column starts with */
  latency = 0;
  readonly state = new Uint8Array(NET_TIMINGS);
  readonly latencies = new Float32Array(NET_TIMINGS);
  /**
   * snapshots held back just before each column's packet. They have no
   * sequence of their own, so no column either (NET_DiagGraph gives them one)
   */
  readonly chokes = new Uint8Array(NET_TIMINGS);

  /** Empties the window; the totals stay */
  clearWindow(): void {
    this.filled = 0;
    this.lost = 0;
    this.windowChoked = 0;
    this.chokes.fill(0);
    this.state.fill(0);
    this.latencies.fill(0);
  }
}

const net_diags = new WeakMap<qsocket_t, net_diag_t>();

/** The socket's counters, started afresh for a new connection */
function NET_DiagFor(sock: qsocket_t): net_diag_t {
  let diag = net_diags.get(sock);
  if (diag === undefined) {
    diag = new net_diag_t();
    diag.connecttime = sock.connecttime;
    net_diags.set(sock, diag);
  } else if (diag.connecttime !== sock.connecttime) {
    diag.connecttime = sock.connecttime;
    diag.clearWindow();
    diag.dropped = 0;
    diag.choked = 0;
    diag.outOfOrder = 0;
    diag.sent = -1;
    diag.latency = 0;
  }
  return diag;
}

/** The counters of a socket that has received something numbered, or null */
export function NET_DiagGet(sock: qsocket_t | null): net_diag_t | null {
  if (sock === null || sock.driver === 0) return null;
  const diag = net_diags.get(sock);
  if (diag === undefined || diag.connecttime !== sock.connecttime) return null;
  return diag.filled === 0 ? null : diag;
}

function NET_DiagColumn(diag: net_diag_t, sequence: number, state: number) {
  const i = sequence & NET_TIMINGSMASK;
  if (diag.state[i] === NET_COLUMN_DROPPED) diag.lost--;
  if (state === NET_COLUMN_DROPPED) diag.lost++;
  diag.state[i] = state;
  diag.latencies[i] = diag.latency;
  diag.windowChoked -= diag.chokes[i];
  diag.chokes[i] = 0;
}

/**
 * Counts a message the driver has just handed over (QW Netchan_Process).
 * `r` is QGetMessage's result: 1 reliable, 2 unreliable.
 */
export function NET_DiagIncoming(
  sock: qsocket_t,
  r: number,
  size: number,
): void {
  if (sock.driver === 0) return;
  const sequence = r === 1 ?
    sock.receiveSequence | 0 :
    sock.unreliableReceiveSequence | 0;
  // a peer that sends no sequence header leaves it at -1
  if (sequence === -1) return;

  const diag = NET_DiagFor(sock);
  if (showpackets.value !== 0) {
    Con_Printf(
      "<-- s=%i(%i) a=%i %i\n",
      sequence,
      r === 1 ? 1 : 0,
      sock.ackSequence,
      size,
    );
  }

  if (diag.filled === 0) {
    diag.highest = sequence;
    diag.filled = 1;
    NET_DiagColumn(diag, sequence, NET_COLUMN_OK);
    return;
  }

  const ahead = (sequence - diag.highest) | 0;
  if (ahead <= 0) {
    // the other lane overtook it: it wasn't lost after all
    const i = sequence & NET_TIMINGSMASK;
    if (-ahead < diag.filled && diag.state[i] === NET_COLUMN_DROPPED) {
      NET_DiagColumn(diag, sequence, NET_COLUMN_OK);
      diag.dropped--;
      diag.outOfOrder++;
      if (showdrop.value !== 0) {
        Con_Printf(
          "%s:Out of order packet %i at %i\n",
          sock.address,
          sequence,
          diag.highest,
        );
      }
    }
    return;
  }

  const net_drop = ahead - 1;
  if (net_drop > 0) {
    diag.dropped += net_drop;
    if (showdrop.value !== 0) {
      Con_Printf(
        "%s:Dropped %i packets at %i\n",
        sock.address,
        net_drop,
        sequence,
      );
    }
  }
  for (let back = Math.min(ahead, NET_TIMINGS) - 1; back > 0; back--) {
    NET_DiagColumn(diag, (sequence - back) | 0, NET_COLUMN_DROPPED);
  }
  NET_DiagColumn(diag, sequence, NET_COLUMN_OK);
  diag.highest = sequence;
  diag.filled = Math.min(diag.filled + ahead, NET_TIMINGS);
}

/**
 * QW/client/cl_parse.c svc_chokecount: `count` snapshots were held back before
 * the newest packet. showdrop says so too, which QW's doesn't. They are not
 * counted as loss.
 */
export function NET_DiagChoked(sock: qsocket_t | null, count: number): void {
  const diag = NET_DiagGet(sock);
  if (diag === null || count <= 0) return;
  const i = diag.highest & NET_TIMINGSMASK;
  const added = Math.min(count, 255 - diag.chokes[i]);
  diag.chokes[i] += added;
  diag.windowChoked += added;
  diag.choked += count;
  if (showdrop.value !== 0) {
    Con_Printf(
      "%s:Choked %i packets at %i\n",
      sock!.address,
      count,
      diag.highest,
    );
  }
}

/**
 * Percentage of the window's snapshots the server held back, or -1 without a
 * window
 */
export function NET_DiagChoke(sock: qsocket_t | null): number {
  const diag = NET_DiagGet(sock);
  if (diag === null) return -1;
  const total = diag.filled + diag.windowChoked;
  return Math.round(100 * diag.windowChoked / total);
}

/**
 * The netgraph's columns, oldest first, filled from the right: each packet's,
 * with one to its left for every snapshot held back before it. Unused columns
 * are 0.
 */
export function NET_DiagGraph(
  diag: net_diag_t,
  states: Uint8Array,
  latencies: Float32Array,
): void {
  states.fill(0);
  let column = states.length - 1;
  for (let age = 0; age < diag.filled && column >= 0; age++) {
    const i = (diag.highest - age) & NET_TIMINGSMASK;
    states[column] = diag.state[i];
    latencies[column] = diag.latencies[i];
    column--;
    for (let k = 0; k < diag.chokes[i] && column >= 0; k++) {
      states[column--] = NET_COLUMN_CHOKED;
    }
  }
}

/**
 * showpackets' line for a message a driver has just numbered (QW
 * Netchan_Transmit). Called after the send; prints each number once.
 */
export function NET_DiagSent(
  sock: qsocket_t,
  reliable: boolean,
  size: number,
): void {
  if (showpackets.value === 0 || sock.driver === 0) return;
  if (sock.sendSequence === 0) return; // nothing numbered yet
  const sequence = (sock.sendSequence - 1) | 0;
  const diag = NET_DiagFor(sock);
  if (diag.sent === sequence) return; // still queued, or not sent
  diag.sent = sequence;
  Con_Printf(
    "--> s=%i(%i) a=%i %i\n",
    sequence,
    reliable === true ? 1 : 0,
    diag.filled === 0 ? -1 : diag.highest,
    size,
  );
}

/** Percentage of the window that never arrived, or -1 without a window */
export function NET_DiagLoss(sock: qsocket_t | null): number {
  const diag = NET_DiagGet(sock);
  if (diag === null) return -1;
  return (diag.lost * 100 / diag.filled) | 0;
}

/** Sets the round trip, in seconds, of the newest column and later ones */
export function NET_DiagSetLatency(
  sock: qsocket_t | null,
  seconds: number,
): void {
  const diag = NET_DiagGet(sock);
  if (diag === null) return;
  diag.latency = seconds;
  diag.latencies[diag.highest & NET_TIMINGSMASK] = seconds;
}

/** Marks the newest column as an unusable delta */
export function NET_DiagSetInvalid(sock: qsocket_t | null): void {
  const diag = NET_DiagGet(sock);
  if (diag === null) return;
  diag.state[diag.highest & NET_TIMINGSMASK] = NET_COLUMN_INVALID;
}

/** Forgets the window, so the stall of a level load doesn't count as loss */
export function NET_DiagClearWindow(sock: qsocket_t | null): void {
  const diag = NET_DiagGet(sock);
  if (diag !== null) diag.clearWindow();
}
