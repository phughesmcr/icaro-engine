// Origin: Icaro
// Connection lifecycle shared by the browser net drivers
// (platform/browser/net/websocket.ts and webrtc.ts)
// New module: C's drivers connect synchronously. Each
// driver opens, reads, writes and closes its own byte pipe; the connect
// deadline, the return to the menu on failure and the wait for closing
// connections are here. It sits beside framing.ts.

import { type JoinFailure, netPort } from "./framing.ts";
import { sysPageURL } from "../platform/sys.ts";

/** Resolves to timeoutValue if promise has not settled within timeoutMs. */
export function netWithTimeout<T, U>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutValue: U,
): Promise<T | U> {
  // Set at once: a Promise executor runs inside the constructor
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<U>((resolve) => {
    timer = setTimeout(() => resolve(timeoutValue), timeoutMs);
  });

  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A connect attempt ran out of time (NetConnectAttempt's deadline). */
export class ConnectTimeoutError extends Error {
  constructor() {
    super("Connection timed out");
    this.name = "ConnectTimeoutError";
  }
}

/** The lobby didn't open, or didn't answer a request, in time. */
export class LobbyTimeoutError extends Error {
  constructor(
    message: "Lobby connection timed out" | "Lobby request timed out",
  ) {
    super(message);
    this.name = "LobbyTimeoutError";
  }
}

/**
 * One whole connect, lobby exchange included. Its deadline closes every pipe
 * the attempt is tracking and rejects whatever the connect is waiting on, so
 * the connect always settles (with null) before the caller's own timeout and
 * never hands back a socket nobody owns.
 */
export class NetConnectAttempt<Pipe extends { close(): void }> {
  declare aborted: boolean;
  declare quiet: boolean;
  declare pipes: Set<Pipe>;
  /** rejects abortPromise */
  declare _reject: (error: Error) => void;
  declare abortPromise: Promise<never>;
  declare _timer: ReturnType<typeof setTimeout> | null;

  /**
   * quiet is web-only: a reconnect's silent retry (reconnect.ts) shows no
   * menu on failure. The driver reads it once, as the connect starts, so a
   * later connect can't change how this one fails.
   */
  constructor(timeoutMs: number, quiet: boolean) {
    this.aborted = false;
    this.quiet = quiet;
    this.pipes = new Set();
    const { promise, reject } = Promise.withResolvers<never>();
    this.abortPromise = promise;
    this._reject = reject;
    this.abortPromise.catch(() => {});
    this._timer = setTimeout(() => {
      this._timer = null;
      this.abort(new ConnectTimeoutError());
    }, timeoutMs);
  }

  /** Close this pipe if the attempt is aborted. */
  track(pipe: Pipe): void {
    this.pipes.add(pipe);
  }

  /** The pipe has been closed, or handed to a connection. */
  untrack(pipe: Pipe): void {
    this.pipes.delete(pipe);
  }

  abort(error: Error): void {
    if (this.aborted === true) return;
    this.aborted = true;

    for (const pipe of this.pipes) {
      try {
        pipe.close();
      } catch { /* ignore */ }
    }

    this.pipes.clear();
    this._reject(error);
  }

  wait<T>(promise: Promise<T>): Promise<T> {
    if (typeof promise.catch === "function") {
      promise.catch(() => {});
    }

    return Promise.race([promise, this.abortPromise]);
  }

  finish(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}

/**
 * A printable message for any caught value: an object's `message`, a thrown
 * string as it is, else the value's string form (a bare `reject()` gives
 * "undefined"). Never throws.
 */
export function netErrorMessage(e: unknown): string {
  if (typeof e === "object" && e !== null && "message" in e) {
    return String(e.message);
  }
  try {
    return String(e);
  } catch {
    return "unknown error";
  }
}

/**
 * Clear the room from the URL so a refresh doesn't retry. sysPageURL keeps
 * game= and server=, so the menus still reach the same lobby afterwards.
 */
function _netClearRoomFromUrl(): void {
  if (typeof history !== "undefined" && typeof window !== "undefined") {
    history.replaceState(null, "", sysPageURL(null));
  }
}

/**
 * Return to the Join Game menu with a reason the player can read. clearRoom is
 * for the drivers whose address came from the page URL's room.
 */
export function netFailConnect(
  reason: string,
  quiet: boolean,
  clearRoom: boolean,
  failure?: JoinFailure,
): null {
  // Web-only: a silent reconnect attempt (reconnect.ts) reports for itself
  if (quiet === true) return null;

  if (clearRoom === true) _netClearRoomFromUrl();
  netPort.setKeyDestMenu();
  netPort.connectionError(reason, failure);
  return null;
}

/** Generic failure: clear the room and go back to the main menu. */
export function netFailConnectToMainMenu(quiet: boolean): null {
  if (quiet === true) return null;

  _netClearRoomFromUrl();
  netPort.openMainMenu();
  netPort.setKeyDestMenu();
  return null;
}

/**
 * Report what a connect to a lobby's server threw: the deadline returns to the
 * Join Game menu, anything else to the main menu. driver and step name the
 * connect on the console.
 */
export function netFailCaughtConnect(
  attempt: { aborted: boolean; quiet: boolean },
  error: unknown,
  timeoutMs: number,
  driver: string,
  step: string,
): null {
  if (attempt.aborted === true) {
    netPort.conPrintf(
      driver + " connect timed out after %d seconds\n",
      timeoutMs / 1000,
    );
    return netFailConnect(
      "Connection timed out - server may be offline",
      attempt.quiet,
      true,
    );
  }

  netPort.conPrintf(
    driver + " " + step + " failed: " + netErrorMessage(error) + "\n",
  );
  return netFailConnectToMainMenu(attempt.quiet);
}

/**
 * A driver's closed connections whose close has not finished, and the connects
 * waiting for them. Each driver has its own, so one transport's connect never
 * waits on another's close.
 *
 * Deliberate deviation: the C client reconnects at once, and the C server frees
 * the old slot itself, because _Datagram_CheckNewConnections (net_dgrm.c) closes
 * any qsocket from the connecting IP. That rule would also drop other players
 * behind the same NAT or in another tab, so the client waits for the server
 * instead. Without the wait, the room server (svCheckForNewClients before
 * svRunClients) can accept the reconnect into a new slot in the same tick
 * that it drops the old one.
 */
export class NetClosingSet<Conn> {
  declare connections: Set<Conn>;
  declare waiters: (() => void)[];

  constructor() {
    this.connections = new Set();
    this.waiters = [];
  }

  /** how many closes have not finished */
  get size(): number {
    return this.connections.size;
  }

  add(conn: Conn): void {
    this.connections.add(conn);
  }

  /** conn's close has finished; the last one wakes the waiting connects. */
  finished(conn: Conn): void {
    if (this.connections.delete(conn) === false) return;
    if (this.connections.size !== 0) return;

    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Resolves once every closing connection has finished. */
  wait(): Promise<void> {
    if (this.connections.size === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }
}
