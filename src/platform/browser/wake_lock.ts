// Origin: Icaro
// One Screen Wake Lock for every feature that wants the screen kept on: touch
// play (touch.ts) and hosting a room in this browser (host_hidden.ts). Each
// holds it under its own reason, and the lock is released when the last
// reason goes. The browser releases the lock whenever the page is hidden, so
// it is asked for again when the page comes back.
//
// No browser global is touched at import time; tests swap the platform with
// WakeLock_SetPlatform.

/** The slice of WakeLockSentinel used here. */
export interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

/** The slice of Navigator used here. */
export interface WakeLockNavigatorLike {
  wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  } | null;
}

/** The slice of Document used here. */
export interface WakeLockDocumentLike {
  visibilityState?: string;
  addEventListener?: (type: "visibilitychange", listener: () => void) => void;
}

const wakeLockReasons = new Set<string>();
let wakeLockSentinel: WakeLockSentinelLike | null = null;
let wakeLockInFlight = false;
// { nav, doc } from WakeLock_SetPlatform
let wakeLockPlatform: {
  nav: WakeLockNavigatorLike | null;
  doc: WakeLockDocumentLike | null;
} | null = null;
let wakeLockListening = false;

/**
 * Replace navigator and document (tests); null goes back to the page's,
 * read when used. Forgets the reasons and any lock.
 */
export function wakeLockSetPlatform(
  nav: WakeLockNavigatorLike | null,
  doc: WakeLockDocumentLike | null,
): void {
  wakeLockPlatform = nav === null && doc === null ? null : { nav, doc };
  wakeLockReasons.clear();
  wakeLockSentinel = null;
  wakeLockInFlight = false;
  wakeLockListening = false;
}

/** Keep the screen on for reason (until WakeLock_Release(reason)). */
export function wakeLockHold(reason: string): void {
  wakeLockReasons.add(reason);
  _wakeLockListen();
  _wakeLockRequest();
}

/** reason no longer needs the screen on; the last one releases the lock. */
export function wakeLockRelease(reason: string): void {
  if (wakeLockReasons.delete(reason) === false) return;
  if (wakeLockReasons.size > 0) return;
  if (wakeLockSentinel !== null) {
    const lock = wakeLockSentinel;
    wakeLockSentinel = null;
    lock.release().catch(() => {});
  }
}

/** True while the browser holds the lock for us. */
export function wakeLockHeld(): boolean {
  return wakeLockSentinel !== null;
}

/** True while reason holds the lock (granted or not). */
export function wakeLockIsHeldFor(reason: string): boolean {
  return wakeLockReasons.has(reason);
}

/** True while a request is waiting for the browser's answer (tests). */
export function wakeLockPending(): boolean {
  return wakeLockInFlight;
}

function _wakeLockNav(): WakeLockNavigatorLike | null {
  if (wakeLockPlatform !== null) return wakeLockPlatform.nav;
  return typeof navigator !== "undefined" ? navigator : null;
}

function _wakeLockDoc(): WakeLockDocumentLike | null {
  if (wakeLockPlatform !== null) return wakeLockPlatform.doc;
  return typeof document !== "undefined" ? document : null;
}

function _wakeLockListen(): void {
  const doc = _wakeLockDoc();
  if (wakeLockListening === true || doc === null || doc === undefined) return;
  if (typeof doc.addEventListener !== "function") return;
  wakeLockListening = true;
  doc.addEventListener("visibilitychange", _wakeLockOnVisibility);
}

// The browser drops the lock while the page is hidden: take it back
function _wakeLockOnVisibility(): void {
  const doc = _wakeLockDoc();
  if (doc !== null && doc !== undefined && doc.visibilityState === "visible") {
    _wakeLockRequest();
  }
}

async function _wakeLockRequest(): Promise<void> {
  if (wakeLockReasons.size === 0) return;
  if (wakeLockSentinel !== null || wakeLockInFlight === true) return;
  const nav = _wakeLockNav();
  if (
    nav === null || nav === undefined || nav.wakeLock === undefined ||
    nav.wakeLock === null
  ) return;

  // Refused while the page is hidden; the visibilitychange handler retries
  const doc = _wakeLockDoc();
  if (doc === null || doc === undefined || doc.visibilityState !== "visible") {
    return;
  }

  wakeLockInFlight = true;
  try {
    const lock = await nav.wakeLock.request("screen");

    // Every reason went while the request was pending
    if (wakeLockReasons.size === 0) {
      lock.release().catch(() => {});
      return;
    }

    wakeLockSentinel = lock;
    lock.addEventListener("release", () => {
      if (wakeLockSentinel === lock) wakeLockSentinel = null;
    });
  } catch (err) {
    console.log(
      "Wake Lock request failed:",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    wakeLockInFlight = false;
  }
}
