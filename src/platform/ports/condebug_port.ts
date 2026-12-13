// Origin: Icaro
/**
 * The `-condebug` console log port: a host that can write files hands `open`
 * a function that starts the log (truncating it) and returns the writer, which
 * its wiring installs; the
 * core (`src/console/debug.ts`) calls it when `-condebug` is given
 * and installs the writer as `sink`, which every console print then feeds.
 * The browser installs nothing.
 * @module
 */

/** Appends text to the log; throws nothing */
export type ConDebugSink = (text: string) => void;

export interface ConDebugPort {
  /** Host hook: creates or truncates the log, then returns its writer, or null when it cannot */
  open: (() => ConDebugSink | null) | null;
  /** The active writer, set by `conDebugStart`; null while no log is kept */
  sink: ConDebugSink | null;
}

export const conDebugDefaults: Readonly<ConDebugPort> = Object.freeze({
  open: null,
  sink: null,
});

export const conDebugPort: ConDebugPort = { ...conDebugDefaults };

/** Installs the host's hook; `sink` is conDebugStart's to set. */
export function conDebugInstall(open: ConDebugPort["open"]): void {
  conDebugPort.open = open;
}
