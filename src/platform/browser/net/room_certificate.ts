// Origin: Icaro
/**
 * A joiner's DTLS certificate, one for each room code, kept for a day in this
 * browser. Its fingerprint is in the joiner's offer, so a host knows a
 * returning browser by it and `kick` can keep them out (webrtc.ts). No two
 * rooms get the same certificate, so it follows no player between rooms. Where
 * the browser won't store it, this page keeps it until it is unloaded.
 * @module
 */

import { netWithTimeout } from "../../../net/connect.ts";

const CERTIFICATE_DB = "icaro-room-certificates";
const CERTIFICATE_STORE = "certificates"; // room code -> RTCCertificate
const LIFETIME_MS = 24 * 60 * 60 * 1000;
// RTCPeerConnection refuses an expired one; none this close to it is used
const MARGIN_MS = 60 * 1000;
// Storage that doesn't answer must not hold up a connect
const STORAGE_TIMEOUT_MS = 1000;

/** This page's, by room code. */
const kept = new Map<string, RTCCertificate>();

function live(certificate: RTCCertificate | undefined): boolean {
  return certificate !== undefined &&
    certificate.expires - Date.now() > MARGIN_MS;
}

/**
 * The stored certificate of `room`, or `offered` once stored as it. One
 * transaction, so a live one is never written over. Expired ones go.
 */
function exchange(
  room: string,
  offered: RTCCertificate | null,
): Promise<RTCCertificate | null> {
  return new Promise((resolve, reject) => {
    const open = globalThis.indexedDB.open(CERTIFICATE_DB, 1);
    open.onupgradeneeded = () =>
      open.result.createObjectStore(CERTIFICATE_STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      let found = offered;
      const tx = db.transaction(CERTIFICATE_STORE, "readwrite");
      const cursor = tx.objectStore(CERTIFICATE_STORE).openCursor();
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (entry === null) {
          if (found !== null && found === offered) {
            tx.objectStore(CERTIFICATE_STORE).put(found, room);
          }
          return;
        }
        if (live(entry.value) === false) entry.delete();
        else if (entry.key === room) found = entry.value;
        entry.continue();
      };
      tx.oncomplete = () => {
        db.close();
        resolve(found);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** exchange, reading every failure as nothing stored. */
async function stored(
  room: string,
  offered: RTCCertificate | null,
): Promise<RTCCertificate | null> {
  try {
    return await netWithTimeout(
      exchange(room, offered),
      STORAGE_TIMEOUT_MS,
      offered,
    );
  } catch {
    return offered;
  }
}

/**
 * The certificate to join `code` with; null where the browser can't make one
 * (the connection then makes its own, as for a host).
 */
export async function rtcRoomCertificate(
  code: string,
): Promise<RTCCertificate | null> {
  const room = code.toUpperCase(); // the lobby reads codes in either case
  const mine = kept.get(room);
  if (live(mine)) return mine!;

  let certificate = await stored(room, null);
  if (certificate === null) {
    try {
      certificate = await RTCPeerConnection.generateCertificate(
        {
          name: "ECDSA",
          namedCurve: "P-256",
          expires: LIFETIME_MS,
        } as AlgorithmIdentifier,
      );
    } catch {
      return null;
    }
    certificate = await stored(room, certificate);
  }
  kept.set(room, certificate!);
  return certificate;
}

/** Test seam: what a reload forgets. */
export function rtcForgetRoomCertificatesForTest(): void {
  kept.clear();
}
