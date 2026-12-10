// Origin: Icaro
/**
 * The fixed-tick clock a room runs on: the dedicated server's loop
 * (server/game_server.ts) and a server in a page's Worker
 * (src/app/server_worker.ts). Pure functions over a room_clock_t.
 *
 * @module
 */

/**
 * The tick's length when sys_ticrate isn't usable: 60 Hz, as sys_ticrate's
 * default (src/core/host/host.ts)
 */
export const ROOM_TICK_DEFAULT = 1 / 60;

/**
 * The most game time one wake of the loop runs, in whole ticks: WinQuake's
 * 0.1 s cap on a frame. Time beyond it is dropped, so a room that can't keep
 * up runs slower rather than falling further behind (no spiral of death).
 */
export const ROOM_MAX_CATCHUP = 0.1;

/**
 * The fixed tick's clock. Tick n is due at start + n * step, in Sys_FloatTime
 * seconds; dropped counts the ticks skipped since the loop began.
 */
export interface room_clock_t {
  start: number;
  step: number;
  n: number;
  dropped: number;
}

/** Starts a clock whose first tick is due at `now` */
export function Room_ClockStart(
  clock: room_clock_t,
  now: number,
  step: number,
): void {
  clock.start = now;
  clock.step = step;
  clock.n = 0;
}

/** The tick's length from sys_ticrate: 0.001 to 0.1 s, as -ticrate takes */
export function Room_TickLength(ticrate: number): number {
  return ticrate >= 0.001 && ticrate <= 0.1 ? ticrate : ROOM_TICK_DEFAULT;
}

/**
 * How many ticks are due at `now`, taking them from the clock. At most
 * ROOM_MAX_CATCHUP's worth run in one wake; when more are due the rest are
 * dropped, and the clock starts again from `now`. A change of `step`
 * (sys_ticrate) starts it again too.
 */
export function Room_TicksDue(
  clock: room_clock_t,
  now: number,
  step: number,
): number {
  if (step !== clock.step) {
    Room_ClockStart(clock, now, step);
  }
  const due = Math.floor((now - clock.start) / step) + 1 - clock.n;
  if (due <= 0) return 0;
  const most = Math.max(1, Math.floor(ROOM_MAX_CATCHUP / step + 1e-6));
  if (due > most) {
    clock.dropped += due - most;
    Room_ClockStart(clock, now + step, step);
    return most;
  }
  clock.n += due;
  return due;
}

/** Seconds from `now` until the clock's next tick is due */
export function Room_NextTickIn(clock: room_clock_t, now: number): number {
  return Math.max(0, clock.start + clock.n * clock.step - now);
}
