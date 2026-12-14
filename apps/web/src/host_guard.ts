// Origin: Icaro
// Keeps the browser's frame loop alive when something other than Quake's own
// error handling throws inside a frame. hostError and hostEndGame are
// caught inside Host_Frame (host.ts, C's longjmp to host_abortserver). Any
// other exception is a bug that would crash WinQuake; here it would end the
// loop with the page still up and nothing said: Three.js asks for the next
// animation frame only after the callback returns, and vsync.ts's
// uncapped loop and host_hidden.ts's timer queue their next frame after it
// too. main.ts runs hostFrame through this guard, so all of them are covered.
//
// What happens when a frame throws (an Icaro deviation):
// - It is logged to the browser console, with its stack, and to the game's,
//   and the next frame runs as usual. The frame that threw is left half run.
// - A message already logged in the last HOSTGUARD_LOG_REPEAT_MS isn't
//   logged again (only the last one is remembered).
// - Failures are counted until HOSTGUARD_CLEAN_FRAMES frames in a row have
//   run to the end. Failures don't have to be back to back: with
//   renderer/network isolation a server tick that always throws has complete
//   render frames between its ticks. A frame that ran nothing (one
//   _Host_FilterTime skipped, or one hostFrame ended itself) counts neither
//   way.
// - At HOSTGUARD_MAX_FAILURES the guard calls hostError once, which shuts
//   down the server and disconnects, as for any other unrecoverable game
//   error. It then stays quiet, and keeps running frames, until a clean run.
// - sysError is fatal, as in C: it has replaced the page with its message,
//   so it is rethrown and no more frames run.

import { conSafePrintf } from "../../../src/console/console.ts";
import { HostError } from "../../../src/util/host_error.ts";
import { hostError } from "../../../src/host/abort.ts";
import { hostFrame } from "../../../src/host/frame.ts";
import { sysIsFatalError } from "../../../src/platform/sys.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";

/** Failed frames, with no clean run between them, before hostError. */
export const HOSTGUARD_MAX_FAILURES = 30;

/** Completed frames in a row that end a run of failures. */
export const HOSTGUARD_CLEAN_FRAMES = 72;

/** How soon the same message may be logged again (ms). */
export const HOSTGUARD_LOG_REPEAT_MS = 10000;

function hostGuardFrameCount(): number {
  return hostTiming.hostFramecount;
}

function hostGuardNow(): number {
  return performance.now();
}

/** A thrown value as text. Anything can be thrown, so this can't throw. */
function hostGuardDescribe(error: unknown): string {
  try {
    return String(error);
  } catch {
    return "unprintable exception";
  }
}

/** The engine functions hostGuardCreate uses; tests replace them */
interface HostGuardExternals {
  /** hostFrame */
  frame?: (time: number) => void;
  /** hostFramecount: rises with each completed frame */
  framecount?: () => number;
  /** @see WinQuake/host.c Host_Error */
  hostError?: (error: string) => void;
  /** conSafePrintf */
  print?: (fmt: string, ...args: unknown[]) => void;
  /** performance.now() */
  now?: () => number;
}

/**
 * Returns the guarded hostFrame: frame( time ) is true after a frame, also
 * one that threw (the loop should carry on), and false once a sysError has
 * ended the game. externals replaces the engine functions in tests: frame,
 * framecount (rises with each completed frame), hostError, print and now.
 */
export function hostGuardCreate(
  externals: HostGuardExternals = {},
): (time: number) => boolean {
  const run = externals.frame ?? hostFrame;
  const framecount = externals.framecount ?? hostGuardFrameCount;
  const fail = externals.hostError ?? hostError;
  // Not conPrintf: before signon it redraws the screen, which may be what
  // is throwing
  const print = externals.print ?? conSafePrintf;
  const now = externals.now ?? hostGuardNow;

  let failures = 0;
  let clean = 0;
  let tripped = false;
  let halted = false;
  let loggedMessage: string | null = null;
  let loggedTime = 0;

  function say(text: string): void {
    try {
      print("%s", text);
    } catch (e) {
      console.error("Host_Frame guard: couldn't print:", e);
    }
  }

  function halt(error: unknown): never {
    halted = true;
    throw error;
  }

  function cutOff(message: string): void {
    tripped = true;
    say(
      "Host_Frame failed " + failures + " times: ending the game\n",
    );
    try {
      fail("Host_Frame keeps failing: " + message);
    } catch (e) {
      if (sysIsFatalError(e)) halt(e);
      // hostError ends by throwing for _Host_Frame to catch. Anything else
      // means the shutdown itself failed on the broken state.
      if ((e instanceof HostError) === false) {
        console.error("Host_Frame guard: Host_Error failed:", e);
        say("Host_Error failed: " + hostGuardDescribe(e) + "\n");
      }
    }
  }

  function failed(error: unknown): void {
    clean = 0;
    if (tripped === true) return;
    failures++;
    const message = hostGuardDescribe(error);
    const time = now();
    if (
      message !== loggedMessage ||
      time - loggedTime >= HOSTGUARD_LOG_REPEAT_MS
    ) {
      loggedMessage = message;
      loggedTime = time;
      console.error("Host_Frame threw:", error);
      say("Host_Frame threw: " + message + "\n");
    }
    if (failures >= HOSTGUARD_MAX_FAILURES) cutOff(message);
  }

  return function hostGuardFrame(time: number): boolean {
    if (halted === true) return false;
    const before = framecount();
    try {
      run(time);
    } catch (e) {
      if (sysIsFatalError(e)) halt(e);
      failed(e);
      return true;
    }
    if (failures !== 0 && framecount() !== before) {
      clean++;
      if (clean >= HOSTGUARD_CLEAN_FRAMES) {
        failures = 0;
        clean = 0;
        tripped = false;
      }
    }
    return true;
  };
}
