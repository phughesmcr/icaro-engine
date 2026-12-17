// A forced garbage collection, for tests that check what still holds an
// object. deno test doesn't pass --expose-gc, so it is turned on here.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

setFlagsFromString("--expose-gc");
const gc: () => void = runInNewContext("gc");

/**
 * Collects until every one of refs is gone, or ten times.
 * @returns the names of those still reachable
 */
export async function keptAfterGc(
  refs: Record<string, WeakRef<WeakKey>>,
): Promise<string[]> {
  let kept: string[] = [];
  for (let i = 0; i < 10; i++) {
    // a WeakRef holds its target until the task that made or read it ends
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    kept = Object.keys(refs).filter((k) => refs[k].deref() !== undefined);
    if (kept.length === 0) break;
  }
  return kept;
}
