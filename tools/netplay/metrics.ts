// Web-only developer tool, no Quake equivalent: what the netplay harness's
// client works out from its own frames (tools/netplay/README.md): how far
// other players move on screen per frame, and whether impulses and jump taps
// took effect. No engine imports.

export interface netplay_probe_t {
  /** Seconds between inputs: above the round trip plus a server frame */
  every: number;
}

export interface netplay_input_count_t {
  sent: number;
  /** Seen to take effect in the server's own state */
  arrived: number;
}

export interface netplay_inputs_t {
  /** "impulse 1" or "impulse 2", whichever weapon isn't out */
  impulse: netplay_input_count_t;
  /** +jump and -jump in one client frame: one move holds the button */
  tap: netplay_input_count_t;
  /** Jump held for 100 ms */
  hold: netplay_input_count_t;
  /**
   * Each input in the order sent: the seconds until it was seen to take
   * effect, or -1 if it wasn't before the next one
   */
  effects: number[];
}

// quakedef.h. The axe is told by "not the shotgun": IT_AXE is 4096, and
// protocol 15's activeweapon byte carries 0 for it.
const IT_SHOTGUN = 1;
/** A jump: the server origin this far above where it was when sent */
const JUMP_RISE = 8;
const HOLD_SECONDS = 0.1;
/** The keynum of a bound key: a typed -jump releases without sending it */
const KEY = 32;
const CYCLE = ["impulse", "tap", "impulse", "hold"] as const;

/**
 * Sends an input every probe.every seconds, in the CYCLE's order, while one
 * still has that long to show before seconds. For a player standing still on
 * level ground with an axe and a shotgun, attacking nothing.
 */
export function netplay_input_probe(probe: netplay_probe_t, seconds: number) {
  const counts: netplay_inputs_t = {
    impulse: { sent: 0, arrived: 0 },
    tap: { sent: 0, arrived: 0 },
    hold: { sent: 0, arrived: 0 },
    effects: [],
  };
  let sent_at = 0;
  let next = 0;
  let waiting: (typeof CYCLE)[number] | null = null;
  let want_shotgun = false;
  let z0 = 0;
  let release: number | null = null;

  return {
    /**
     * The commands to give this frame. weapon is the server's active weapon,
     * z the server's height of this player.
     */
    frame(time: number, weapon: number, z: number): string[] {
      const commands: string[] = [];
      if (waiting !== null) {
        const arrived = waiting === "impulse" ?
          (weapon === IT_SHOTGUN) === want_shotgun :
          z - z0 >= JUMP_RISE;
        if (arrived === true) {
          counts[waiting].arrived++;
          counts.effects[counts.effects.length - 1] =
            Math.round((time - sent_at) * 1000) / 1000;
          waiting = null;
        }
      }
      if (release !== null && time >= release) {
        commands.push("-jump " + KEY);
        release = null;
      }
      if (time >= next * probe.every && (next + 1) * probe.every <= seconds) {
        waiting = CYCLE[next % CYCLE.length];
        counts[waiting].sent++;
        counts.effects.push(-1);
        sent_at = time;
        next++;
        if (waiting === "impulse") {
          want_shotgun = weapon !== IT_SHOTGUN;
          commands.push("impulse " + (want_shotgun ? 2 : 1));
        } else {
          z0 = z;
          commands.push("+jump " + KEY);
          if (waiting === "tap") commands.push("-jump " + KEY);
          else release = time + HOLD_SECONDS;
        }
      }
      return commands;
    },
    result: (): netplay_inputs_t => counts,
  };
}

/** One other player as a client frame left it */
export interface netplay_sample_t {
  frame: number;
  /** Client seconds into the window */
  time: number;
  /** The server time of the newest message */
  serverTime: number;
  /** Where the client draws the player */
  drawn: number[];
  /** Where the newest snapshot put the player */
  server: number[];
  /** The newest snapshot's velocity, units a second */
  speed: number;
  /** The server time the player is drawn at, if the client says */
  drawnTime?: number;
}

export interface netplay_steps_t {
  /** Frames counted: those with the player moving */
  count: number;
  /** Units moved on screen per frame */
  p50: number;
  p95: number;
  max: number;
  /** Mean of speed times frame time: what even motion would show */
  ideal: number;
  /** Share of frames that moved under a quarter of that */
  stalled: number;
  /**
   * Each frame's step over that frame's ideal step, at the 5th and 95th
   * percentile: 1 for both is even motion, whatever the frame times and speeds
   */
  ratioP5: number;
  ratioP95: number;
}

export interface netplay_drawn_t {
  /**
   * As the client draws it (interpolated, or extrapolated with
   * cl_predict_players 1)
   */
  extrapolated: netplay_steps_t;
  /**
   * Worked out from the same snapshots: interpolated by server time, one
   * server frame behind with a steady clock (the engine's own interpolation
   * is in `extrapolated`, the drawn positions)
   */
  interpolated: netplay_steps_t;
}

/** Slower players are not counted */
const MOVING_SPEED = 100;
/** A longer step is a teleport or a respawn */
const MAX_STEP = 100;

const distance = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function steps(
  disp: number[],
  ideal: number[],
): netplay_steps_t {
  const sorted = disp.slice().sort((a, b) => a - b);
  const rank = (q: number) =>
    sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
  const n = disp.length || 1;
  const ratios = disp.map((d, i) => d / ideal[i]).sort((a, b) => a - b);
  const ratio = (q: number) =>
    ratios.length > 0 ? ratios[Math.ceil(q * ratios.length) - 1] : 0;
  return {
    count: disp.length,
    p50: rank(0.5),
    p95: rank(0.95),
    max: rank(1),
    ideal: ideal.reduce((a, b) => a + b, 0) / n,
    stalled: disp.filter((d, i) => d < ideal[i] / 4).length / n,
    ratioP5: ratio(0.05),
    ratioP95: ratio(0.95),
  };
}

type shot_t = { at: number; seen: number; origin: number[] };

/** Each new snapshot the samples saw */
function snapshots(samples: netplay_sample_t[]): shot_t[] {
  const shots: shot_t[] = [];
  for (const s of samples) {
    const last = shots[shots.length - 1];
    if (last === undefined || s.serverTime > last.at) {
      shots.push({ at: s.serverTime, seen: s.time, origin: s.server });
    }
  }
  return shots;
}

/**
 * The player's speed along the snapshots' path at server time `t`, or null
 * if no two snapshots close together bracket it
 */
function speedAt(shots: shot_t[], t: number): number | null {
  let lo = 0;
  let hi = shots.length - 1;
  if (hi < 1 || t < shots[0].at || t >= shots[hi].at) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (shots[mid].at <= t) lo = mid;
    else hi = mid;
  }
  const dt = shots[hi].at - shots[lo].at;
  if (!(dt > 0) || dt > 0.25) return null;
  return distance(shots[lo].origin, shots[hi].origin) / dt;
}

/** The snapshots one behind: position at each sample's time */
function interpolate(samples: netplay_sample_t[], behind: number) {
  const shots = snapshots(samples);
  // The client's estimate of the server clock: the median over the window
  const offsets = shots.map((s) => s.at - s.seen).sort((a, b) => a - b);
  const offset = offsets[offsets.length >> 1] ?? 0;

  let newest = 0;
  return samples.map((s) => {
    while (newest + 1 < shots.length && shots[newest + 1].seen <= s.time) {
      newest++;
    }
    const render = s.time + offset - behind;
    let i = newest;
    while (i > 0 && shots[i - 1].at >= render) i--;
    const to = shots[i];
    if (i === 0 || render >= to.at) return to.origin;
    const from = shots[i - 1];
    const frac = Math.max(0, (render - from.at) / (to.at - from.at));
    return from.origin.map((v, k) => v + (to.origin[k] - v) * frac);
  });
}

/**
 * Per-frame movement on screen of the other players, as drawn and as drawing
 * `behind` seconds behind would; players is one list of samples per player.
 */
export function drawn_steps(
  players: netplay_sample_t[][],
  behind: number,
): netplay_drawn_t {
  const extrapolated: number[] = [];
  const interpolated: number[] = [];
  const ideal: number[] = [];
  for (const samples of players) {
    const lerped = interpolate(samples, behind);
    const shots = snapshots(samples);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      // the speed where the player is drawn, if the client says when that
      // is: a player drawn further back is still moving as it was then
      const speed = b.drawnTime === undefined ?
        b.speed :
        speedAt(shots, b.drawnTime) ?? b.speed;
      if (b.frame !== a.frame + 1 || speed < MOVING_SPEED) continue;
      if (distance(a.server, b.server) > MAX_STEP) continue;
      if (!(b.time > a.time)) continue;
      extrapolated.push(distance(a.drawn, b.drawn));
      interpolated.push(distance(lerped[i - 1], lerped[i]));
      ideal.push(speed * (b.time - a.time));
    }
  }
  return {
    extrapolated: steps(extrapolated, ideal),
    interpolated: steps(interpolated, ideal),
  };
}

export interface netplay_snapshots_t {
  /** Snapshots seen in the window */
  count: number;
  /** The longest the window went without a new one, ms */
  maxGapMs: number;
}

/**
 * The longest gap between snapshots. `times` are the client seconds into a
 * window of `seconds` at which a frame first saw a newer one, in order; the
 * window's own ends count, so a stall at either end shows.
 */
export function snapshot_gaps(
  times: number[],
  seconds: number,
): netplay_snapshots_t {
  let last = 0;
  let longest = 0;
  for (const time of times) {
    longest = Math.max(longest, time - last);
    last = time;
  }
  longest = Math.max(longest, seconds - last);
  return { count: times.length, maxGapMs: Math.round(longest * 1000) };
}

/** The middle of the values (the mean of the two middle ones if even) */
export function netplay_median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ?
    sorted[mid] :
    (sorted[mid - 1] + sorted[mid]) / 2;
}

/** One statistic over the runs of a script */
export interface netplay_spread_t {
  median: number;
  min: number;
  max: number;
}

export function netplay_spread(values: number[]): netplay_spread_t {
  return {
    median: netplay_median(values),
    min: values.length > 0 ? Math.min(...values) : 0,
    max: values.length > 0 ? Math.max(...values) : 0,
  };
}

/** What one client measured in one run: the part netplay_stable reads */
export interface netplay_run_client_t {
  name: string;
  health: number;
  predictionError: {
    count: number;
    mean: number;
    p50: number;
    p95: number;
    max: number;
    dropped: number;
  };
}

export interface netplay_stable_client_t {
  name: string;
  /** Runs it counts in: alive, with acknowledged moves and no overwritten records */
  runs: number;
  /** Per-run mean, p50, p95 and max prediction error, over the runs */
  mean: netplay_spread_t;
  p50: netplay_spread_t;
  p95: netplay_spread_t;
  max: netplay_spread_t;
}

/**
 * The prediction error of each client over all of a script's runs, as the
 * median and range of its per-run figures. A run's mean is driven by a few
 * large errors (a respawn, a stall, a jump landed a frame early), so the
 * median of the means is what to compare between two builds; min and max say
 * how far one run can stray. The client in slot i of one run is the one in
 * slot i of the next. A run where it died, has no acknowledged moves or
 * overwritten records doesn't count.
 */
export function netplay_stable(
  runs: netplay_run_client_t[][],
): netplay_stable_client_t[] {
  const count = runs.reduce((n, clients) => Math.max(n, clients.length), 0);
  const out: netplay_stable_client_t[] = [];
  for (let i = 0; i < count; i++) {
    const used = runs.flatMap((clients) => {
      const c = clients[i];
      if (c === undefined) return [];
      const e = c.predictionError;
      return c.health > 0 && e.count > 0 && e.dropped === 0 ? [c] : [];
    });
    const of = (pick: (e: netplay_run_client_t["predictionError"]) => number) =>
      netplay_spread(used.map((c) => pick(c.predictionError)));
    out.push({
      name: runs.find((clients) => clients[i] !== undefined)![i].name,
      runs: used.length,
      mean: of((e) => e.mean),
      p50: of((e) => e.p50),
      p95: of((e) => e.p95),
      max: of((e) => e.max),
    });
  }
  return out;
}
