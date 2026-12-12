// Origin: Icaro; WinQuake/console.c; QuakeSpasm Quake/console.c
// The file behind -condebug on a host that runs under Deno (the dedicated
// server): <game directory>/qconsole.log, emptied at start.

import type { ConDebugSink } from "../src/platform/ports/condebug_port.ts";

/** The log's file name in the game directory */
export const CONSOLE_LOG_FILE = "qconsole.log";

/**
 * Creates or truncates `<gameDir>/qconsole.log` and returns a writer that
 * appends to it, or null when the file cannot be created (no write
 * permission, no such directory), as QuakeSpasm's LOG_Init gives up. A write
 * that fails later closes the log and stops writing, as Con_DebugLog's
 * caller does.
 * @see QuakeSpasm Quake/console.c LOG_Init
 */
export function consoleLogOpen(gameDir: string): ConDebugSink | null {
  let file: Deno.FsFile;
  try {
    file = Deno.openSync(gameDir + "/" + CONSOLE_LOG_FILE, {
      write: true,
      create: true,
      truncate: true,
    });
  } catch {
    return null;
  }
  const encoder = new TextEncoder();
  let open = true;
  return (text: string): void => {
    if (open === false) return;
    try {
      file.writeSync(encoder.encode(text));
    } catch {
      open = false;
      try {
        file.close();
      } catch { /* already closed */ }
    }
  };
}
