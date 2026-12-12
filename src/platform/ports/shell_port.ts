// Origin: Icaro
/**
 * The page the game runs in, for the client program's `clipboard_set` and
 * `setwindowcaption` (PR 26 of the full CSQC): a core hook for
 * cl_csqc_info.ts, and the driver that fills it (platform/browser/shell_web.ts).
 * Nothing here touches window, document or navigator at import time.
 * @module
 */

import { portRegister } from "./port_register.ts";

interface ShellPort {
  /**
   * Puts text on the system clipboard. It is called only from the frame that
   * took a key press, so the browser still counts it a user gesture. False
   * when the browser refuses, or there is no clipboard.
   */
  setClipboard: (text: string) => boolean;
  /**
   * Sets the page's title, remembering the one it had; null puts that back.
   * Safe to call again with null.
   */
  setTitle: (title: string | null) => void;
}

export const shellPort: ShellPort = {
  setClipboard: (_text: string) => false,
  setTitle: (_title: string | null) => {},
};

export function shellRegister(hooks: Partial<ShellPort>): void {
  portRegister(shellPort, hooks);
}
