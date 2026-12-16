// Origin: Icaro
/**
 * The page the game runs in, for the client program's `clipboard_set` and
 * `setwindowcaption` (PR 26 of the full CSQC): a core hook for
 * info.ts, and the driver that fills it (platform/browser/shell_web.ts).
 * Nothing here touches window, document or navigator at import time.
 * @module
 */

/** What became of a link: "refused" when the browser let it go nowhere */
export type ShareResult = "shared" | "copied" | "cancelled" | "refused";

export interface ShellPort {
  /**
   * Puts text on the system clipboard. It is called only from the frame that
   * took a key press, so the browser still counts it a user gesture. False
   * when the browser refuses, or there is no clipboard.
   */
  setClipboard: (text: string) => boolean;
  /**
   * Hands a link to the player: the system's share sheet where the browser has
   * one, else the clipboard. Call it inside a user gesture.
   */
  shareLink: (url: string) => Promise<ShareResult>;
  /**
   * Sets the page's title, remembering the one it had; null puts that back.
   * Safe to call again with null.
   */
  setTitle: (title: string | null) => void;
}

export const shellDefaults: Readonly<ShellPort> = Object.freeze({
  setClipboard: (_text: string) => false,
  shareLink: () => Promise.resolve<ShareResult>("refused"),
  setTitle: (_title: string | null) => {},
});

export const shellPort: ShellPort = { ...shellDefaults };

/** Installs the whole port. */
export function shellInstall(port: ShellPort): void {
  Object.assign(shellPort, port);
}
