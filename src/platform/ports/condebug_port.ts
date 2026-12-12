// Origin: Icaro
/**
 * The `-condebug` console log port: a host that can write files hands `open`
 * a function that starts the log (truncating it) and returns the writer; the
 * core (`src/core/console/con_debug.ts`) calls it when `-condebug` is given
 * and installs the writer as `sink`, which every console print then feeds.
 * The browser registers nothing.
 * @module
 */

import { portRegister } from "./port_register.ts";

/** Appends text to the log; throws nothing */
export type ConDebugSink = (text: string) => void;

interface ConDebugPort {
  /** Host hook: creates or truncates the log, then returns its writer, or null when it cannot */
  open: (() => ConDebugSink | null) | null;
  /** The active writer, set by `conDebugStart`; null while no log is kept */
  sink: ConDebugSink | null;
}

export const conDebugPort: ConDebugPort = { open: null, sink: null };

export function conDebugRegisterPort(hooks: Partial<ConDebugPort>): void {
  portRegister(conDebugPort, hooks);
}
