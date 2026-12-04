// Web-only developer tool, no Quake equivalent: the netplay harness's own
// latency, jitter and loss, at the client's WebSocket, below the transport
// driver (tools/netplay/README.md). A frame is held with the sequence and ack
// the driver stamped on it, as on a real network, which the engine's
// net_fakelag cvars, queueing above the driver, don't do. Loss takes only
// unreliable data frames, as datagram transports would; TCP itself would stall.

import {
  WS_CHANNEL_UNRELIABLE,
  WT_PACKET_HEADER_BYTES,
} from "../../src/platform/net_framing.ts";

export interface netplay_impairment_t {
  /** ms added each way */
  lag: number;
  /** A further 0 to this many ms per frame; order is kept */
  jitter: number;
  /** Percent of unreliable frames lost each way */
  loss: number;
}

/** Unreliable frames since the socket opened */
export interface netplay_impair_counts_t {
  sent: number;
  sentDropped: number;
  received: number;
  receivedDropped: number;
}

/** mulberry32: the same seed loses the same frames */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Runs deliveries after their delay, in the order given */
export function netplay_delay_line(delay: () => number) {
  const queue: { at: number; run: () => void }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;

  // One delivery a task: the driver swaps its handler between messages of the
  // handshake in a microtask, which must run before the next one
  const pump = () => {
    timer = null;
    if (queue.length > 0 && queue[0].at <= performance.now()) {
      queue.shift()!.run();
    }
    if (queue.length > 0) {
      timer = setTimeout(pump, Math.max(0, queue[0].at - performance.now()));
    }
  };

  return {
    push(run: () => void) {
      const ms = delay();
      if (ms <= 0 && queue.length === 0) return run();
      last = Math.max(last, performance.now() + ms);
      queue.push({ at: last, run });
      timer ??= setTimeout(pump, last - performance.now());
    },
    /** Runs everything held, now */
    flush() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      while (queue.length > 0) queue.shift()!.run();
    },
  };
}

/** Whether a frame is an unreliable data message */
const isUnreliable = (bytes: Uint8Array) =>
  bytes.length > WT_PACKET_HEADER_BYTES && bytes[0] === WS_CHANNEL_UNRELIABLE;

/**
 * Replaces globalThis.WebSocket with one that impairs both directions, and
 * returns its counts. Only for the driver's own use of it: send and
 * onmessage.
 */
export function netplay_impair_websocket(
  profile: netplay_impairment_t,
  seed: number,
): netplay_impair_counts_t {
  const counts = {
    sent: 0,
    sentDropped: 0,
    received: 0,
    receivedDropped: 0,
  };
  const Base = globalThis.WebSocket;

  /** One direction: its own jitter and loss sequences */
  const direction = (salt: number) => {
    const jitter = random(seed ^ salt);
    const loss = random(seed ^ (salt >>> 1));
    return {
      line: netplay_delay_line(() => profile.lag + profile.jitter * jitter()),
      lose: () => loss() * 100 < profile.loss,
    };
  };

  globalThis.WebSocket = class extends Base {
    #out = direction(0x8f1bbcdc);
    #in = direction(0x5a827999);

    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      let handler: ((event: MessageEvent) => void) | null = null;
      Object.defineProperty(this, "onmessage", {
        get: () => handler,
        set: (next) => handler = next,
      });
      this.addEventListener("message", (event) => {
        const { data } = event as MessageEvent;
        if (isUnreliable(new Uint8Array(data as ArrayBuffer))) {
          counts.received++;
          if (this.#in.lose()) {
            counts.receivedDropped++;
            return;
          }
        }
        // The handler of the time it arrives: the driver changes it
        this.#in.line.push(() => handler?.(event as MessageEvent));
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      const view = data as Uint8Array<ArrayBuffer>;
      if (isUnreliable(view)) {
        counts.sent++;
        if (this.#out.lose()) {
          counts.sentDropped++;
          return;
        }
      }
      const copy = view.slice(); // the driver reuses its buffer
      this.#out.line.push(() => {
        if (this.readyState === Base.OPEN) super.send(copy);
      });
    }

    override close(code?: number, reason?: string) {
      this.#out.line.flush();
      super.close(code, reason);
    }
  };
  return counts;
}
