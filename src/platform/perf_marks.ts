// Web-only addition, no Quake equivalent: User Timing marks for the load
// phases (pak open, map models, world build, warm-up), which tools/browser/
// perf.js reads as `phases` and a DevTools performance trace shows. Names
// start with "icaro:". A mark is a few microseconds and is not called per
// frame; this module imports nothing, so any layer can use it. Under Deno
// (servers, tests) `performance` has the same two methods.

/** Marks "icaro:<name>" now. */
export function Perf_Mark(name: string): void {
  performance.mark("icaro:" + name);
}

/**
 * Records the measure "icaro:<name>" from the mark "icaro:<from>" to now, or
 * to the mark "icaro:<to>". A missing start mark is ignored, so a measure
 * across a path that did not run (a demo, a reconnect) never throws.
 */
export function Perf_Measure(name: string, from: string, to?: string): void {
  try {
    if (to === undefined) {
      performance.measure("icaro:" + name, "icaro:" + from);
    } else {
      performance.measure("icaro:" + name, "icaro:" + from, "icaro:" + to);
    }
  } catch {
    // the start mark does not exist
  }
}
