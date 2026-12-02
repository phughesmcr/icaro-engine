// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Browser-specific system hooks registered into target-neutral sys.js (P5).
// Imported by main.js so sys.js itself stays free of DOM access.

import { Sys_SetErrorDisplay } from "../sys.ts";

/** Displays a fatal Sys_Error message on the page as plain text. */
export function Sys_BrowserErrorDisplay(error) {
  if (typeof document === "undefined" || document.body === null) return;
  const pre = document.createElement("pre");
  pre.style.cssText = "color:red;padding:20px;font-size:16px;";
  pre.textContent = "Sys_Error: " + error;
  document.body.replaceChildren(pre);
}

Sys_SetErrorDisplay(Sys_BrowserErrorDisplay);
