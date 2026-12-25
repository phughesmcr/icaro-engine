// What the WebRTC tests read of webrtc.ts's connections and of the signals a
// fake lobby recorded.

import type { QSocket } from "../../src/net/framing.ts";
import type {
  rtcHandleSignal,
  RTCSignaller,
} from "../../src/platform/browser/net/webrtc.ts";
import { assertExists } from "./assert.ts";
import type {
  FakeRTCDataChannel,
  FakeRTCPeerConnection,
} from "./fake_webrtc.ts";

/** Some fields of webrtc.ts's RTCConnection, made over fake_webrtc.ts */
interface FakeRTCConnection {
  pc: FakeRTCPeerConnection;
  reliable: FakeRTCDataChannel;
  unreliable: FakeRTCDataChannel;
  pendingMessages: readonly unknown[];
  dead: boolean;
  /** null unless the connection is counting down to its end */
  failTimer: unknown;
}

/** `sock`'s connection, which it must still have */
export function rtcConnection(sock: QSocket): FakeRTCConnection {
  assertExists(sock.driverdata, "the socket has a connection");
  // C's void *driverdata: only webrtc.ts knows its class
  return sock.driverdata as FakeRTCConnection;
}

/** What rtcHandleSignal takes: a signal's data as the lobby relays it */
export type SignalData = Parameters<typeof rtcHandleSignal>[2];

/** A signal the driver gave the lobby */
export interface Signal {
  to: string;
  kind: Parameters<RTCSignaller["send"]>[1];
  data: SignalData;
}

/** The first answer sent to `to` in `log`, from entry `from` on, if any */
export function answerTo(
  log: readonly Signal[],
  to: string,
  from = 0,
): { type: "answer"; sdp: string } | null {
  const data = log.find((m, i) =>
    i >= from && m.to === to && m.kind === "answer"
  )?.data;
  if (data === null || typeof data !== "object") return null;
  if (typeof data.sdp !== "string") throw new Error("an answer with no SDP");
  return { type: "answer", sdp: data.sdp };
}
