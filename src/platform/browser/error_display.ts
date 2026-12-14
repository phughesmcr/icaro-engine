// Origin: Icaro
// The browser's error display for sys.ts, which itself stays free of DOM
// access. apps/web/src/error_display_install.ts installs it.

/// <reference lib="dom" />

/** Displays a fatal sysError message on the page as plain text. */
export function sysBrowserErrorDisplay(error: string): void {
  if (typeof document === "undefined" || document.body === null) return;
  const pre = document.createElement("pre");
  pre.style.cssText = "color:red;padding:20px;font-size:16px;";
  pre.setAttribute("role", "alert");
  pre.textContent = "Sys_Error: " + error;
  document.body.replaceChildren(pre);
}
