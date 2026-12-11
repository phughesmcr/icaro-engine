// Origin: Icaro
// Web-only developer tool: the client's netcode metrics
// (Phase 9 step 9.3, docs/architecture-plan.md): how far each acknowledged
// move's prediction was from the server, and how far each other player moved
// between snapshots. A script in the client's process imports read(); a dev
// session calls dev("netplay", "read"). Read-only. Nothing the game or the
// room server loads may import src/app/dev/.

import {
  clPlayermoves,
  clPrederrors,
  clViewcorrections,
  type NetMetricRing,
} from "../../core/client/cl_pred.ts";

/** Records already read: a read's next, passed back, skips them */
export interface NetplayCursor {
  errors: number;
  moves: number;
  corrections: number;
}

export interface NetplayError {
  /** The command's sequence (restarts at a level change) */
  sequence: number;
  /** The client's realtime when the server's origin was parsed */
  time: number;
  predicted: number[];
  server: number[];
  /** Distance between the two, in Quake units */
  error: number;
}

export interface NetplayMove {
  player: number;
  serverSequence: number;
  time: number;
  /** Server sequences since the player was last sent: 1 = the one before */
  gap: number;
  /** Distance between the two server origins, in Quake units */
  distance: number;
}

export interface NetplayCorrection {
  /** The client's realtime of the frame */
  time: number;
  /** How far corrections moved the drawn view in it, in Quake units */
  distance: number;
  /** The same before smoothing: what the frame's replay moved */
  replay: number;
}

export interface NetplayRead {
  errors: NetplayError[];
  moves: NetplayMove[];
  /** One per predicted frame */
  corrections: NetplayCorrection[];
  /** Records overwritten before this read */
  dropped: NetplayCursor;
  next: NetplayCursor;
}

function readRing<T>(
  ring: NetMetricRing,
  since: number,
  record: (data: Float64Array, at: number) => T,
): { records: T[]; dropped: number } {
  const first = Math.max(since, ring.total - ring.capacity);
  const records: T[] = [];
  for (let i = first; i < ring.total; i++) {
    records.push(record(ring.data, (i % ring.capacity) * ring.stride));
  }

  return { records, dropped: first - since };
}

function errorRecord(data: Float64Array, at: number): NetplayError {
  const predicted = [data[at + 2], data[at + 3], data[at + 4]];
  const server = [data[at + 5], data[at + 6], data[at + 7]];
  return {
    sequence: data[at],
    time: data[at + 1],
    predicted,
    server,
    error: Math.hypot(
      server[0] - predicted[0],
      server[1] - predicted[1],
      server[2] - predicted[2],
    ),
  };
}

function moveRecord(data: Float64Array, at: number): NetplayMove {
  return {
    player: data[at],
    serverSequence: data[at + 1],
    time: data[at + 2],
    gap: data[at + 3],
    distance: data[at + 4],
  };
}

/** The records since the cursor (all that are held, without one), as copies */
export function read(
  since: NetplayCursor = { errors: 0, moves: 0, corrections: 0 },
): NetplayRead {
  const errors = readRing(clPrederrors, since.errors, errorRecord);
  const moves = readRing(clPlayermoves, since.moves, moveRecord);
  const corrections = readRing(
    clViewcorrections,
    since.corrections,
    (data, at) => ({
      time: data[at],
      distance: data[at + 1],
      replay: data[at + 2],
    }),
  );
  return {
    errors: errors.records,
    moves: moves.records,
    corrections: corrections.records,
    dropped: {
      errors: errors.dropped,
      moves: moves.dropped,
      corrections: corrections.dropped,
    },
    next: {
      errors: clPrederrors.total,
      moves: clPlayermoves.total,
      corrections: clViewcorrections.total,
    },
  };
}
