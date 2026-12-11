// Origin: Icaro; QW/client/net_chan.c; QW/client/cl_parse.c
/**
 * Per-socket packet counters for showpackets, showdrop, r_netgraph and the
 * loss in ping and the scoreboard.
 *
 * Deviations: QW sends one packet per frame each way and its netgraph has a
 * column per client command, lost if no reply came back. Our server sends
 * once per tick however many moves arrive, so the window here has a column
 * per sequence number the peer sent, lost if that packet never arrived. It
 * measures the peer-to-us direction only. Both lanes share one sequence. The
 * transport queues what arrives and, when we read too slowly (a stall, a
 * hidden tab), drops unreliables itself: it counts them, and they are left
 * out of the loss and the netgraph. Loss is over the columns received so far,
 * where CL_CalcNet divides by NET_TIMINGS. showpackets prints one ack, not
 * QW's sequence and reliable bit. Loopback has no sequences and isn't
 * counted.
 */

import { conPrintf } from "../common/common.ts";
import { Cvar } from "../console/cvar_registry.ts";
import type { NetSocket } from "./net.ts";

export const showpackets = new Cvar("showpackets", "0");
export const showdrop = new Cvar("showdrop", "0");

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
/** Arrived, but our own queue dropped it unread: neither lost nor graphed */
export const NET_COLUMN_SKIPPED = 5;

/** A socket's counters, indexed by sequence & (NET_TIMINGS - 1) */
export class NetDiag {
  /** newest incoming sequence; meaningless while filled is 0 */
  highest = 0;
  /** columns in use, up to NET_TIMINGS */
  filled = 0;
  /** dropped columns among them */
  lost = 0;
  /** skipped columns among them */
  windowSkipped = 0;
  /** how much of the socket's unreliableSkipped the gaps have used */
  skippedSeen = 0;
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
   * sequence of their own, so no column either (netDiagGraph gives them one)
   */
  readonly chokes = new Uint8Array(NET_TIMINGS);

  /** Empties the window; the totals stay */
  clearWindow(): void {
    this.filled = 0;
    this.lost = 0;
    this.windowSkipped = 0;
    this.windowChoked = 0;
    this.chokes.fill(0);
    this.state.fill(0);
    this.latencies.fill(0);
  }
}

const netDiags = new WeakMap<NetSocket, NetDiag>();

function netDiagFor(sock: NetSocket): NetDiag {
  let diag = netDiags.get(sock);
  if (diag === undefined) {
    diag = new NetDiag();
    netDiags.set(sock, diag);
  }
  return diag;
}

/** The counters of a socket that has received something numbered, or null */
export function netDiagGet(sock: NetSocket | null): NetDiag | null {
  if (sock === null || sock.driver === 0) return null;
  const diag = netDiags.get(sock);
  return diag === undefined || diag.filled === 0 ? null : diag;
}

function netDiagColumn(diag: NetDiag, sequence: number, state: number) {
  const i = sequence & NET_TIMINGSMASK;
  if (diag.state[i] === NET_COLUMN_DROPPED) diag.lost--;
  if (state === NET_COLUMN_DROPPED) diag.lost++;
  if (diag.state[i] === NET_COLUMN_SKIPPED) diag.windowSkipped--;
  if (state === NET_COLUMN_SKIPPED) diag.windowSkipped++;
  diag.state[i] = state;
  diag.latencies[i] = diag.latency;
  diag.windowChoked -= diag.chokes[i];
  diag.chokes[i] = 0;
}

/**
 * A column taken to be skipped has arrived, so one taken to be lost was the
 * skipped one: the newest, or a later gap's if there is none
 */
function netDiagMoveSkip(diag: NetDiag): void {
  for (let age = 1; age < diag.filled; age++) {
    const sequence = (diag.highest - age) | 0;
    if (diag.state[sequence & NET_TIMINGSMASK] === NET_COLUMN_DROPPED) {
      netDiagColumn(diag, sequence, NET_COLUMN_SKIPPED);
      diag.dropped--;
      return;
    }
  }
  diag.skippedSeen--;
}

/**
 * Counts a message the driver has just handed over (QW Netchan_Process).
 * `r` is qGetMessage's result: 1 reliable, 2 unreliable.
 * @see QW/client/net_chan.c Netchan_Process
 */
export function netDiagIncoming(
  sock: NetSocket,
  r: number,
  size: number,
): void {
  if (sock.driver === 0) return;
  const sequence = r === 1 ?
    sock.receiveSequence | 0 :
    sock.unreliableReceiveSequence | 0;
  // a peer that sends no sequence header leaves it at -1
  if (sequence === -1) return;

  const diag = netDiagFor(sock);
  if (showpackets.value !== 0) {
    conPrintf(
      "<-- s=%i(%i) a=%i %i\n",
      sequence,
      r === 1 ? 1 : 0,
      sock.ackSequence,
      size,
    );
  }

  if (diag.filled === 0) {
    diag.skippedSeen = sock.unreliableSkipped;
    diag.highest = sequence;
    diag.filled = 1;
    netDiagColumn(diag, sequence, NET_COLUMN_OK);
    return;
  }

  const ahead = (sequence - diag.highest) | 0;
  if (ahead <= 0) {
    // the other lane overtook it: it wasn't lost after all
    const i = sequence & NET_TIMINGSMASK;
    const state = diag.state[i];
    if (
      -ahead < diag.filled &&
      (state === NET_COLUMN_DROPPED || state === NET_COLUMN_SKIPPED)
    ) {
      netDiagColumn(diag, sequence, NET_COLUMN_OK);
      if (state === NET_COLUMN_DROPPED) diag.dropped--;
      else netDiagMoveSkip(diag);
      diag.outOfOrder++;
      if (showdrop.value !== 0) {
        conPrintf(
          "%s:Out of order packet %i at %i\n",
          sock.address,
          sequence,
          diag.highest,
        );
      }
    }
    return;
  }

  // the gap's oldest are taken to be the ones our queue dropped
  const skipped = Math.min(
    ahead - 1,
    sock.unreliableSkipped - diag.skippedSeen,
  );
  diag.skippedSeen += skipped;
  if (skipped > 0 && showdrop.value !== 0) {
    conPrintf(
      "%s:Skipped %i packets at %i\n",
      sock.address,
      skipped,
      sequence,
    );
  }

  const netDrop = ahead - 1 - skipped;
  if (netDrop > 0) {
    diag.dropped += netDrop;
    if (showdrop.value !== 0) {
      conPrintf(
        "%s:Dropped %i packets at %i\n",
        sock.address,
        netDrop,
        sequence,
      );
    }
  }
  for (let back = Math.min(ahead, NET_TIMINGS) - 1; back > 0; back--) {
    netDiagColumn(
      diag,
      (sequence - back) | 0,
      ahead - 1 - back < skipped ? NET_COLUMN_SKIPPED : NET_COLUMN_DROPPED,
    );
  }
  netDiagColumn(diag, sequence, NET_COLUMN_OK);
  diag.highest = sequence;
  diag.filled = Math.min(diag.filled + ahead, NET_TIMINGS);
}

/**
 * A stale or duplicated packet the transport has discarded: showpackets' and
 * showdrop's lines for it. Its column already counts as lost, as QW's does.
 * @see QW/client/net_chan.c Netchan_Process
 */
export function netDiagStale(
  sock: NetSocket,
  sequence: number,
  reliable: boolean,
  size: number,
): void {
  if (showpackets.value !== 0) {
    conPrintf(
      "<-- s=%i(%i) a=%i %i\n",
      sequence,
      reliable === true ? 1 : 0,
      sock.ackSequence,
      size,
    );
  }
  if (showdrop.value !== 0) {
    conPrintf(
      "%s:Out of order packet %i at %i\n",
      sock.address,
      sequence,
      netDiags.get(sock)?.highest ?? -1,
    );
  }
}

/**
 * QW/client/cl_parse.c svc_chokecount: `count` snapshots were held back before
 * the newest packet. showdrop says so too, which QW's doesn't. They are not
 * counted as loss.
 * @see QW/client/cl_parse.c CL_ParseServerMessage
 */
export function netDiagChoked(sock: NetSocket | null, count: number): void {
  const diag = netDiagGet(sock);
  if (diag === null || count <= 0) return;
  const i = diag.highest & NET_TIMINGSMASK;
  const added = Math.min(count, 255 - diag.chokes[i]);
  diag.chokes[i] += added;
  diag.windowChoked += added;
  diag.choked += count;
  if (showdrop.value !== 0) {
    conPrintf(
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
export function netDiagChoke(sock: NetSocket | null): number {
  const diag = netDiagGet(sock);
  if (diag === null) return -1;
  const total = diag.filled - diag.windowSkipped + diag.windowChoked;
  return Math.round(100 * diag.windowChoked / total);
}

/**
 * The netgraph's columns, oldest first, filled from the right: each packet's
 * but the skipped, with one to its left for every snapshot held back before
 * it. Unused columns are 0.
 */
export function netDiagGraph(
  diag: NetDiag,
  states: Uint8Array,
  latencies: Float32Array,
): void {
  states.fill(0);
  let column = states.length - 1;
  for (let age = 0; age < diag.filled && column >= 0; age++) {
    const i = (diag.highest - age) & NET_TIMINGSMASK;
    if (diag.state[i] === NET_COLUMN_SKIPPED) continue;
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
 * @see QW/client/net_chan.c Netchan_Transmit
 */
export function netDiagSent(
  sock: NetSocket,
  reliable: boolean,
  size: number,
): void {
  if (showpackets.value === 0 || sock.driver === 0) return;
  if (sock.sendSequence === 0) return; // nothing numbered yet
  const sequence = (sock.sendSequence - 1) | 0;
  const diag = netDiagFor(sock);
  if (diag.sent === sequence) return; // still queued, or not sent
  diag.sent = sequence;
  conPrintf(
    "--> s=%i(%i) a=%i %i\n",
    sequence,
    reliable === true ? 1 : 0,
    diag.filled === 0 ? -1 : diag.highest,
    size,
  );
}

/**
 * Percentage of the window that never arrived, or -1 without a window
 * @see QW/client/cl_parse.c CL_CalcNet
 */
export function netDiagLoss(sock: NetSocket | null): number {
  const diag = netDiagGet(sock);
  if (diag === null) return -1;
  return (diag.lost * 100 / (diag.filled - diag.windowSkipped)) | 0;
}

/** Sets the round trip, in seconds, of the newest column and later ones */
export function netDiagSetLatency(
  sock: NetSocket | null,
  seconds: number,
): void {
  const diag = netDiagGet(sock);
  if (diag === null) return;
  diag.latency = seconds;
  diag.latencies[diag.highest & NET_TIMINGSMASK] = seconds;
}

/** Marks the newest column as an unusable delta */
export function netDiagSetInvalid(sock: NetSocket | null): void {
  const diag = netDiagGet(sock);
  if (diag === null) return;
  diag.state[diag.highest & NET_TIMINGSMASK] = NET_COLUMN_INVALID;
}

/** Forgets the window, so the stall of a level load doesn't count as loss */
export function netDiagClearWindow(sock: NetSocket | null): void {
  const diag = netDiagGet(sock);
  if (diag !== null) diag.clearWindow();
}
