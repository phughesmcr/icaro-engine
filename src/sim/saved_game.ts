// Origin: Icaro
// What the page's halves of `load`, `restart` and `changelevel` (src/host/)
// pass the server's (src/server/commands/): neither folder imports the other.

/**
 * Asks whether to load the last save, and calls answer with the reply. False,
 * asking nothing, with no screen to ask on.
 */
export type AskLoadLastSave = (answer: (yes: boolean) => void) => boolean;

/** What load has read of a save before the server loads it. */
export interface SaveToLoad {
  readonly name: string;
  readonly mapname: string;
  readonly time: number;
  readonly spawnParms: Float32Array;
  /** the save's lines, and the index of the first light style */
  readonly lines: readonly string[];
  readonly lineIdx: number;
}
