// Origin: Icaro
/**
 * Browser-hosted room joiners for a server in a Worker: a Worker has no
 * RTCPeerConnection, so the page keeps each joiner's peer connection and
 * relays its two data channels' messages over the server Worker's port, and
 * the Worker's WebRTC driver (webrtc.ts, rtcAdoptPeer) runs the host's
 * side over a proxy of each channel.
 *
 * rtcRelayPage is the page's half: an RTCHostRelay for rtcSetHostRelay.
 * rtcRelayWorker is the Worker's: RTCChannelProxy objects, one per channel.
 * Each takes the other's messages through handle() and posts its own
 * through the `post` it is given; every message is `{ t: "rtc", ... }`, so
 * it can share a port with other traffic.
 *
 * What the Worker sends is copied into an ArrayBuffer that is transferred,
 * and the page sends it back with the channel's bufferedAmount once it has
 * gone out (an ack), so a proxy's bufferedAmount is the page's last word plus
 * what is still on its way: the send buffer limits hold as they do on the
 * page, and a page that has stopped reading stops the sends. A drain the
 * page sees (bufferedamountlow) is posted at once, with no timer. What the
 * joiner sends is transferred to the Worker as the channel delivered it.
 *
 * @module
 */

import {
  RTC_CHANNEL_RELIABLE,
  RTC_CHANNEL_UNRELIABLE,
  type RTCAdoptedPeer,
  rtcAdoptPeer,
  type RTCChannelLike,
  type RTCHostRelay,
  type RTCRelayLink,
} from "./webrtc.ts";

/** A message between the page and the Worker about one joiner. */
export type RTCRelayMessage =
  /** page: a joiner's peer connection opened a channel; its proxies start */
  | {
    t: "rtc";
    k: "join";
    id: number;
    address: string;
    peerKey: string | null;
  }
  /** page: a channel is open */
  | { t: "rtc"; k: "open"; id: number; r: boolean }
  /** page: what the joiner sent */
  | { t: "rtc"; k: "msg"; id: number; r: boolean; data: ArrayBuffer | string }
  /** page: a send went out, and the channel's buffer after it (-1: it didn't) */
  | {
    t: "rtc";
    k: "ack";
    id: number;
    r: boolean;
    n: number;
    amount: number;
    b: ArrayBuffer | null;
  }
  /** page: a channel's buffer drained below its low mark */
  | { t: "rtc"; k: "drain"; id: number; r: boolean; amount: number }
  /** page: the connection is gone */
  | { t: "rtc"; k: "closed"; id: number }
  /** Worker: send this on a channel; `n` bytes of `data` if a buffer */
  | {
    t: "rtc";
    k: "send";
    id: number;
    r: boolean;
    data: ArrayBuffer | string;
    n: number;
  }
  /** Worker: close the connection, after what was sent drains */
  | { t: "rtc"; k: "close"; id: number };

/** postMessage, or a driver's postControl. */
type RTCRelayPost = (
  message: RTCRelayMessage,
  transfer: Transferable[],
) => void;

/** True for a message rtcRelayPage or rtcRelayWorker takes. */
export function rtcRelayIsMessage(data: unknown): data is RTCRelayMessage {
  return data !== null && typeof data === "object" &&
    (data as { t?: unknown }).t === "rtc";
}

const noTransfer: Transferable[] = [];

type RelayMsg = Extract<RTCRelayMessage, { k: "msg" }>;
type RelayAck = Extract<RTCRelayMessage, { k: "ack" }>;
type RelaySend = Extract<RTCRelayMessage, { k: "send" }>;

/** The page's half: hand rtcSetHostRelay its `relay`. */
export function rtcRelayPage(post: RTCRelayPost): {
  relay: RTCHostRelay;
  handle(message: RTCRelayMessage): void;
  /**
   * Closes every joiner's connection, for a Worker that stopped: no one
   * there will close them.
   */
  closeAll(): void;
  /** Joiners whose connection is still open. */
  readonly joiners: number;
} {
  const links = new Map<number, RTCRelayLink>();
  let nextId = 1;
  const transfer: Transferable[] = [];
  // a packet's envelopes, reused: postMessage clones before it returns
  const msg: RelayMsg = { t: "rtc", k: "msg", id: 0, r: false, data: "" };
  const ack: RelayAck = {
    t: "rtc",
    k: "ack",
    id: 0,
    r: false,
    n: 0,
    amount: 0,
    b: null,
  };

  const relay: RTCHostRelay = {
    join(address, link, peerKey) {
      const id = nextId++;
      links.set(id, link);
      post({ t: "rtc", k: "join", id, address, peerKey }, noTransfer);
      return {
        opened(r) {
          if (links.has(id)) post({ t: "rtc", k: "open", id, r }, noTransfer);
        },
        message(r, data) {
          if (links.has(id) === false) return;
          // a Blob can't come: the channel's binaryType is arraybuffer
          const buffer = data instanceof ArrayBuffer;
          if (buffer === false && typeof data !== "string") return;
          msg.id = id;
          msg.r = r;
          msg.data = data as ArrayBuffer | string;
          if (buffer) transfer[0] = data as ArrayBuffer;
          post(msg, buffer ? transfer : noTransfer);
          msg.data = "";
        },
        drained(r, amount) {
          if (links.has(id)) {
            post({ t: "rtc", k: "drain", id, r, amount }, noTransfer);
          }
        },
        closed() {
          if (links.delete(id)) post({ t: "rtc", k: "closed", id }, noTransfer);
        },
      };
    },
  };

  return {
    relay,
    handle(message) {
      if (message.k === "send") {
        const link = links.get(message.id);
        const data = message.data;
        const amount = link === undefined ? -1 : link.send(
          message.r,
          typeof data === "string" ? data : new Uint8Array(data, 0, message.n),
        );
        const b = typeof data === "string" ? null : data;
        if (b !== null) transfer[0] = b;
        ack.id = message.id;
        ack.r = message.r;
        ack.n = message.n;
        ack.amount = amount;
        ack.b = b;
        post(ack, b !== null ? transfer : noTransfer);
        ack.b = null;
      } else if (message.k === "close") {
        links.get(message.id)?.close();
      }
    },
    closeAll() {
      for (const link of [...links.values()]) link.close();
    },
    get joiners() {
      return links.size;
    },
  };
}

/** Most spare send buffers kept for each size. */
export const RTCRELAY_POOL_MAX = 64;

/** The smallest send buffer: sizes go up in powers of two from here. */
const RTCRELAY_MIN_BUFFER = 256;

/** The event a proxy's handlers get: only `data` is read, at once. */
const relayEvent = { data: null as unknown };
const asEvent = relayEvent as unknown as MessageEvent;

/**
 * One of a joiner's channels, in the Worker. As an RTCDataChannel: send
 * throws unless open, and close starts a close that the page finishes.
 */
class RTCChannelProxy implements RTCChannelLike {
  readonly label: string;
  readyState: RTCDataChannelState = "connecting";
  binaryType: BinaryType = "arraybuffer";
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: RTCErrorEvent) => void) | null = null;
  /** the page's last bufferedAmount */
  reported = 0;
  /** bytes posted that the page hasn't acked */
  unacked = 0;
  readonly #send: (proxy: RTCChannelProxy, data: string | Uint8Array) => void;
  readonly #close: () => void;

  constructor(
    label: string,
    send: (proxy: RTCChannelProxy, data: string | Uint8Array) => void,
    close: () => void,
  ) {
    this.label = label;
    this.#send = send;
    this.#close = close;
  }

  get bufferedAmount(): number {
    return this.reported + this.unacked;
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (this.readyState !== "open") {
      throw new DOMException("the channel isn't open", "InvalidStateError");
    }
    this.#send(this, data);
  }

  close(): void {
    if (this.readyState === "closing" || this.readyState === "closed") return;
    this.readyState = "closing";
    this.#close();
  }
}

interface RelayJoiner {
  reliable: RTCChannelProxy;
  unreliable: RTCChannelProxy;
  closing: boolean;
}

/** The Worker's half: hand it the page's messages. */
export function rtcRelayWorker(
  post: RTCRelayPost,
  adopt: (
    address: string,
    peerKey: string | null,
  ) => RTCAdoptedPeer = rtcAdoptPeer,
): {
  handle(message: RTCRelayMessage): void;
  /** Joiners the page hasn't said are gone. */
  readonly joiners: number;
  /** Spare send buffers, for tests. */
  readonly spareBuffers: number;
} {
  const joiners = new Map<number, RelayJoiner>();
  const pools = new Map<number, ArrayBuffer[]>();
  const transfer: Transferable[] = [];
  // a packet's envelope, reused: postMessage clones before it returns
  const out: RelaySend = {
    t: "rtc",
    k: "send",
    id: 0,
    r: false,
    data: "",
    n: 0,
  };

  function take(n: number): ArrayBuffer {
    let size = RTCRELAY_MIN_BUFFER;
    while (size < n) size *= 2;
    const spare = pools.get(size)?.pop();
    return spare !== undefined ? spare : new ArrayBuffer(size);
  }

  function keep(buffer: ArrayBuffer): void {
    let pool = pools.get(buffer.byteLength);
    if (pool === undefined) {
      pool = [];
      pools.set(buffer.byteLength, pool);
    }
    if (pool.length < RTCRELAY_POOL_MAX) pool.push(buffer);
  }

  function fire(handler: ((event: never) => void) | null, data: unknown) {
    if (handler === null) return;
    relayEvent.data = data;
    try {
      (handler as (event: MessageEvent) => void)(asEvent);
    } finally {
      relayEvent.data = null;
    }
  }

  function join(
    id: number,
    address: string,
    peerKey: string | null,
  ): void {
    const joiner: RelayJoiner = {} as RelayJoiner;
    const send = (proxy: RTCChannelProxy, data: string | Uint8Array) => {
      out.id = id;
      out.r = proxy === joiner.reliable;
      if (typeof data === "string") {
        proxy.unacked += data.length;
        out.data = data;
        out.n = data.length;
        post(out, noTransfer);
        out.data = "";
        return;
      }
      const n = data.length;
      const b = take(n);
      new Uint8Array(b, 0, n).set(data);
      proxy.unacked += n;
      transfer[0] = b;
      out.data = b;
      out.n = n;
      post(out, transfer);
      out.data = "";
    };
    const close = () => {
      if (joiner.closing === true) return;
      joiner.closing = true;
      post({ t: "rtc", k: "close", id }, noTransfer);
    };
    joiner.reliable = new RTCChannelProxy(RTC_CHANNEL_RELIABLE, send, close);
    joiner.unreliable = new RTCChannelProxy(
      RTC_CHANNEL_UNRELIABLE,
      send,
      close,
    );
    joiner.closing = false;
    joiners.set(id, joiner);
    const peer = adopt(address, peerKey);
    peer.attach(joiner.reliable);
    peer.attach(joiner.unreliable);
  }

  return {
    handle(message) {
      if (message.k === "join") {
        join(message.id, message.address, message.peerKey);
        return;
      }
      const joiner = joiners.get(message.id);
      if (message.k === "ack") {
        if (message.b !== null) keep(message.b);
        if (joiner === undefined) return;
        const proxy = message.r ? joiner.reliable : joiner.unreliable;
        proxy.unacked = Math.max(0, proxy.unacked - message.n);
        if (message.amount >= 0) proxy.reported = message.amount;
        return;
      }
      if (joiner === undefined) return;
      switch (message.k) {
        case "open": {
          const proxy = message.r ? joiner.reliable : joiner.unreliable;
          if (proxy.readyState !== "connecting") return;
          proxy.readyState = "open";
          fire(proxy.onopen, null);
          return;
        }
        case "msg": {
          const proxy = message.r ? joiner.reliable : joiner.unreliable;
          if (proxy.readyState === "open") fire(proxy.onmessage, message.data);
          return;
        }
        case "drain": {
          const proxy = message.r ? joiner.reliable : joiner.unreliable;
          proxy.reported = message.amount;
          return;
        }
        case "closed": {
          joiners.delete(message.id);
          for (const proxy of [joiner.reliable, joiner.unreliable]) {
            if (proxy.readyState === "closed") continue;
            proxy.readyState = "closed";
            fire(proxy.onclose, null);
          }
          return;
        }
      }
    },
    get joiners() {
      return joiners.size;
    },
    get spareBuffers() {
      let n = 0;
      for (const pool of pools.values()) n += pool.length;
      return n;
    },
  };
}
