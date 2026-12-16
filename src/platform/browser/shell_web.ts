// Origin: Icaro
/**
 * The browser's driver for shellPort (PR 26 of the full CSQC): the clipboard
 * through `navigator.clipboard.writeText`, links through `navigator.share`, the
 * title through `document.title`.
 * The page's compose.ts installs it.
 * @module
 */

import { type ShareResult, type ShellPort } from "../ports/shell_port.ts";

/** The title before a program changed it, or null when it hasn't */
let savedTitle: string | null = null;

function setClipboard(text: string): boolean {
  const clipboard = globalThis.navigator?.clipboard;
  if (clipboard === undefined || typeof clipboard.writeText !== "function") {
    return false;
  }
  // the promise is not waited for: a refusal (no focus, no gesture) is a
  // warning in the console and nothing else
  clipboard.writeText(text).catch(() => {});
  return true;
}

async function shareLink(url: string): Promise<ShareResult> {
  // a plain http:// page has neither of the two
  const { share, clipboard } = navigator as Partial<Navigator>;
  if (share !== undefined) {
    try {
      await share.call(navigator, { url });
      return "shared";
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return "cancelled";
    }
  }
  if (clipboard === undefined) return "refused";
  try {
    await clipboard.writeText(url);
    return "copied";
  } catch {
    return "refused";
  }
}

function setTitle(title: string | null): void {
  if (typeof document === "undefined") return;
  if (title === null) {
    if (savedTitle !== null) document.title = savedTitle;
    savedTitle = null;
    return;
  }
  if (savedTitle === null) savedTitle = document.title;
  document.title = title;
}

export const shellWebDriver: ShellPort = { setClipboard, shareLink, setTitle };
