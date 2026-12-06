// Origin: Icaro
// Browser-specific system hooks registered into target-neutral sys.js (P5).
// Imported by src/app/main.ts so sys.js itself stays free of DOM access.

/// <reference lib="dom" />

import { Sys_SetErrorDisplay } from "../sys.ts";

/** Displays a fatal Sys_Error message on the page as plain text. */
export function Sys_BrowserErrorDisplay(error: string): void {
  if (typeof document === "undefined" || document.body === null) return;
  const pre = document.createElement("pre");
  pre.style.cssText = "color:red;padding:20px;font-size:16px;";
  pre.setAttribute("role", "alert");
  pre.textContent = "Sys_Error: " + error;
  document.body.replaceChildren(pre);
}

Sys_SetErrorDisplay(Sys_BrowserErrorDisplay);
