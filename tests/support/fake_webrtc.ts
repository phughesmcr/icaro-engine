/// <reference lib="dom" />
// In-memory RTCPeerConnection and RTCDataChannel for driver tests
// (src/platform/browser/net/webrtc.ts).
//
// An offer and the answer to it link two FakeRTCPeerConnections by their SDP:
// once the offerer sets the answer as its remote description, every channel
// the offerer created gets a twin on the answerer (ondatachannel), and both
// ends open. Messages are delivered after a small delay. send() copies the
// bytes at call time, as browsers do. Tests can drop or delay the next
// messages on a channel (dropNext, extraDelayMs) and set bufferedAmount.
// close() on a channel closes both ends after the messages in flight, in
// either direction: it delivers them first rather than trusting timer order,
// since a 1 ms timer can fire after a 2 ms one set later under load. close()
// on a peer connection closes its channels without local events, and the
// remote ends see their channels close. send() throws, as browsers do, for a
// message over MAX_MESSAGE_SIZE.
// An ICE restart (restartIce, then an offer and answer) reconnects the same
// pair with the same channels. fail() and disconnect() change one end's state
// and leave the channels carrying; pathDown on a channel drops what it sends,
// as a dead path does (SCTP would retransmit it; the fake does not).

const DEFAULT_DELAY_MS = 1;

// RFC 8841's max-message-size for a peer whose SDP states none, the smallest
// limit a browser may hold the driver to (Chromium's is 262144)
export const MAX_MESSAGE_SIZE = 65536;

let nextId = 1;
// The connection of each offer or answer SDP
const bySdp = new Map<string, FakeRTCPeerConnection>();

interface FakeCertificate {
  expires: number;
  fingerprint: string;
}

interface FakeConfiguration extends Omit<RTCConfiguration, "certificates"> {
  certificates?: FakeCertificate[];
}

interface FakeDescription {
  type: RTCSdpType;
  sdp: string;
}

/** The parts of an RTCIceCandidate the driver sends on */
interface FakeCandidate extends RTCIceCandidateInit {
  toJSON(): RTCIceCandidateInit;
}

/** A message on its way to the other end */
interface Delivery {
  timer: ReturnType<typeof setTimeout>;
  run: () => void;
}

export class FakeRTCDataChannel {
  readonly label: string;
  readonly ordered: boolean;
  readonly maxRetransmits: number | null;
  delayMs: number;
  readyState: RTCDataChannelState = "connecting";
  bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  onopen: ((event: { type: "open" }) => void) | null = null;
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: ((event: { type: "close" }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  peer: FakeRTCDataChannel | null = null;
  /** every message passed to send(), as copies */
  readonly sent: (string | Uint8Array<ArrayBuffer>)[] = [];
  /** drop this many of the next sends */
  dropNext = 0;
  /** drop every send while set */
  pathDown = false;
  /** added to each delivery while set */
  extraDelayMs = 0;
  /** thrown by send() while set */
  sendError: Error | null = null;
  /** deliveries not yet run, in send order */
  private readonly inFlight = new Set<Delivery>();

  constructor(
    label: string,
    options: { ordered?: boolean; maxRetransmits?: number | null } = {},
    delayMs = DEFAULT_DELAY_MS,
  ) {
    this.label = label;
    this.ordered = options.ordered !== false;
    this.maxRetransmits = options.maxRetransmits ?? null;
    this.delayMs = delayMs;
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== "open") {
      throw new Error("InvalidStateError: channel not open");
    }
    if (this.sendError !== null) throw this.sendError;

    let copy: string | ArrayBuffer;
    if (typeof data === "string") {
      copy = data;
      this.sent.push(data);
    } else {
      const view = data instanceof ArrayBuffer ?
        new Uint8Array(data) :
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (view.byteLength > MAX_MESSAGE_SIZE) {
        throw new TypeError("message over max-message-size");
      }
      const bytes = view.slice();
      this.sent.push(bytes);
      copy = bytes.buffer;
    }

    if (this.pathDown === true) return;
    if (this.dropNext > 0) {
      this.dropNext--;
      return;
    }

    const peer = this.peer;
    if (peer === null) return;
    const run = () => {
      this.inFlight.delete(delivery);
      // Messages in flight still arrive while the remote end closes
      if (peer.readyState === "closed" || peer.readyState === "connecting") {
        return;
      }
      if (peer.onmessage !== null) peer.onmessage({ data: copy });
    };
    const delivery: Delivery = {
      timer: setTimeout(run, this.delayMs + this.extraDelayMs),
      run,
    };
    this.inFlight.add(delivery);
  }

  // Run the deliveries still in flight now, in send order
  _deliverInFlight() {
    for (const delivery of this.inFlight) {
      clearTimeout(delivery.timer);
      delivery.run();
    }
  }

  // Both ends close after the messages already in flight
  close() {
    if (this.readyState === "closing" || this.readyState === "closed") return;
    this.readyState = "closing";
    const peer = this.peer;
    setTimeout(() => {
      this._deliverInFlight();
      if (peer !== null) peer._deliverInFlight();
      this._closed();
      if (peer !== null) peer._closed();
    }, this.delayMs + 1);
  }

  _open() {
    if (this.readyState !== "connecting") return;
    this.readyState = "open";
    if (this.onopen !== null) this.onopen({ type: "open" });
  }

  _closed() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    if (this.onclose !== null) this.onclose({ type: "close" });
  }
}

function fakeFingerprint(n: number): string {
  return n.toString(16).padStart(64, "0").replace(/..(?=.)/g, "$&:")
    .toUpperCase();
}

export class FakeRTCPeerConnection {
  /** Every connection made, oldest first */
  static readonly instances: FakeRTCPeerConnection[] = [];

  readonly id = nextId++;
  config: FakeConfiguration;
  localDescription: FakeDescription | null = null;
  remoteDescription: FakeDescription | null = null;
  connectionState: RTCPeerConnectionState = "new";
  readonly channels: FakeRTCDataChannel[] = [];
  readonly candidatesAdded: RTCIceCandidateInit[] = [];
  onicecandidate:
    | ((event: { candidate: FakeCandidate | null }) => void)
    | null = null;
  ondatachannel: ((event: { channel: FakeRTCDataChannel }) => void) | null =
    null;
  onconnectionstatechange: (() => void) | null = null;
  remote: FakeRTCPeerConnection | null = null;
  closed = false;
  delayMs = DEFAULT_DELAY_MS;
  /** restartIce() calls */
  restarts = 0;
  /** setConfiguration() calls, in order */
  readonly configurations: FakeConfiguration[] = [];

  constructor(config: FakeConfiguration = {}) {
    this.config = config;
    FakeRTCPeerConnection.instances.push(this);
  }

  restartIce() {
    this.restarts++;
  }

  // Its certificate's, else its own, as a browser makes one per connection
  _fingerprint(): string {
    return this.config.certificates?.[0]?.fingerprint ??
      fakeFingerprint(this.id);
  }

  static generateCertificate(
    { expires = 30 * 24 * 60 * 60 * 1000 } = {},
  ): Promise<FakeCertificate> {
    return Promise.resolve({
      expires: Date.now() + expires,
      fingerprint: fakeFingerprint(nextId++),
    });
  }

  setConfiguration(config: FakeConfiguration): void {
    // As a browser: the certificates may not change, or be left out
    if (
      this.config.certificates !== undefined &&
      config.certificates?.[0] !== this.config.certificates[0]
    ) {
      throw new Error("InvalidModificationError: certificates");
    }
    this.config = config;
    this.configurations.push(config);
  }

  // A restarted pair's SDP differs, as its ICE credentials do
  _generation(): string {
    return this.restarts === 0 ? "" : "-r" + this.restarts;
  }

  createDataChannel(
    label: string,
    options: RTCDataChannelInit = {},
  ): FakeRTCDataChannel {
    const channel = new FakeRTCDataChannel(label, options, this.delayMs);
    this.channels.push(channel);
    return channel;
  }

  createOffer(): Promise<FakeDescription> {
    return Promise.resolve({
      type: "offer",
      sdp: "v=0 fake-offer-" + this.id + this._generation() +
        "\na=fingerprint:sha-256 " + this._fingerprint() + "\n",
    });
  }

  createAnswer(): Promise<FakeDescription> {
    if (this.remoteDescription === null) {
      return Promise.reject(
        new Error("InvalidStateError: no remote description"),
      );
    }
    return Promise.resolve({
      type: "answer",
      sdp: "v=0 fake-answer-" + this.id + this.remoteDescription.sdp,
    });
  }

  setLocalDescription(description: FakeDescription): Promise<void> {
    this.localDescription = { type: description.type, sdp: description.sdp };
    bySdp.set(description.sdp, this);

    // Trickle one host candidate, then end-of-candidates
    setTimeout(() => {
      if (this.closed === true || this.onicecandidate === null) return;
      const init = {
        candidate: "candidate:" + this.id + " 1 udp 1 127.0.0.1 9 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      };
      this.onicecandidate({
        candidate: { ...init, toJSON: () => ({ ...init }) },
      });
      if (this.onicecandidate !== null) {
        this.onicecandidate({ candidate: null });
      }
    }, this.delayMs);

    return Promise.resolve();
  }

  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    if (
      typeof description.sdp !== "string" ||
      description.sdp.startsWith("v=0") === false
    ) {
      return Promise.reject(new Error("OperationError: bad SDP"));
    }

    this.remoteDescription = { type: description.type, sdp: description.sdp };

    if (description.type === "answer") {
      const answerer = bySdp.get(description.sdp);
      if (answerer !== undefined) {
        setTimeout(() => _link(this, answerer), this.delayMs);
      }
    }

    return Promise.resolve();
  }

  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.remoteDescription === null) {
      return Promise.reject(
        new Error("InvalidStateError: no remote description"),
      );
    }
    this.candidatesAdded.push(candidate);
    return Promise.resolve();
  }

  close() {
    if (this.closed === true) return;
    this.closed = true;
    this.connectionState = "closed";
    for (const channel of this.channels) {
      channel.readyState = "closed";
      const peer = channel.peer;
      if (peer !== null) setTimeout(() => peer._closed(), this.delayMs);
    }
  }

  // Test helper: the ICE transport fails
  fail() {
    this._setState("failed");
  }

  // Test helper: consent checks stop getting answers
  disconnect() {
    this._setState("disconnected");
  }

  _setState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    if (this.onconnectionstatechange !== null) this.onconnectionstatechange();
  }
}

function _link(
  offerer: FakeRTCPeerConnection,
  answerer: FakeRTCPeerConnection,
): void {
  if (offerer.closed === true || answerer.closed === true) return;
  // An ICE restart: the same channels carry on
  if (offerer.remote === answerer) {
    offerer._setState("connected");
    answerer._setState("connected");
    return;
  }
  offerer.remote = answerer;
  answerer.remote = offerer;
  offerer.connectionState = "connected";
  answerer.connectionState = "connected";

  for (const channel of offerer.channels) {
    const twin = new FakeRTCDataChannel(channel.label, {
      ordered: channel.ordered,
      maxRetransmits: channel.maxRetransmits,
    }, channel.delayMs);
    channel.peer = twin;
    twin.peer = channel;
    answerer.channels.push(twin);
    if (answerer.ondatachannel !== null) {
      answerer.ondatachannel({ channel: twin });
    }
    twin._open();
    channel._open();
  }
}

// Game packet helpers: [magic][sequence:u32le][ack:u32le][payload]
export function packetSequence(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint32(1, true) | 0;
}

export function packetAck(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint32(5, true) | 0;
}

export function gamePacket(
  sequence: number,
  ack: number,
  payload: ArrayLike<number>,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(9 + payload.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x71;
  view.setUint32(1, sequence >>> 0, true);
  view.setUint32(5, ack >>> 0, true);
  bytes.set(payload, 9);
  return bytes;
}
