// Frames for a headless client whose server runs in its Worker
// (headlessInit's serverWorker). The Worker's replies arrive as messages, so
// each frame yields a task (a microtask doesn't let them in), as
// apps/web/tests/server_worker_levels_test.ts does.

import { headlessFrame } from "../../apps/headless/host.ts";
import { localServer } from "../../src/host/local_server.ts";

/** Resolves after the event loop's next task. */
export const nextTask = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** Runs n frames, yielding a task after each. */
export async function frames(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    headlessFrame();
    await nextTask();
  }
}

/** Runs frames until until() is true, throwing "what after max frames". */
export async function framesUntil(
  until: () => boolean,
  max: number,
  what: string,
): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (until()) return;
    headlessFrame();
    await nextTask();
  }
  if (until() === false) throw new Error(what + " after " + max + " frames");
}

/**
 * Runs frames until the server has spawned a level after spawnCount (its
 * localServer().spawnCount before the command), so a signon wait that follows
 * is for the new level, not the old one.
 */
export function framesUntilSpawn(
  spawnCount: number,
  max = 2000,
): Promise<void> {
  return framesUntil(
    () => localServer().spawnCount !== spawnCount,
    max,
    "no new level",
  );
}
