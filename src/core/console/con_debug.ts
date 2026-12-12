/**
 * `-condebug`: logs everything printed to the console to `qconsole.log`.
 * The file belongs to the host (`conDebugPort`); this only decides whether to
 * start it and writes the header line.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
 *
 * @module
 */

import { conDebugPort } from "../../platform/ports/condebug_port.ts";
import { sysPrintf } from "../../platform/sys.ts";
import { comCheckParm } from "../common/com_args.ts";

const pad = (n: number): string => (n < 10 ? "0" : "") + n;

/**
 * Starts the log when `-condebug` is on the command line: the host opens
 * (and empties) the file, and "LOG started on" goes first, as QuakeSpasm
 * does. A host that cannot keep a file says so and goes on without.
 * @see WinQuake/console.c Con_Init
 * @see QuakeSpasm Quake/console.c LOG_Init
 */
export function conDebugStart(now: Date = new Date()): void {
  conDebugPort.sink = null;
  if (comCheckParm("-condebug") === 0) return;

  if (conDebugPort.open === null) {
    sysPrintf("-condebug: this host keeps no log file (use condump)\n");
    return;
  }
  const sink = conDebugPort.open();
  if (sink === null) {
    sysPrintf("Error: Unable to create log file qconsole.log\n");
    return;
  }
  conDebugPort.sink = sink;
  sink(
    "LOG started on: " + pad(now.getMonth() + 1) + "/" + pad(now.getDate()) +
      "/" + now.getFullYear() + " " + pad(now.getHours()) + ":" +
      pad(now.getMinutes()) + ":" + pad(now.getSeconds()) + " \n",
  );
}
