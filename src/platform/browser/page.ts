// Origin: Icaro
// The browser's page hooks for sys.ts (sysSetPage): the address the page runs
// at, and putting a new one in the address bar. Each reads the globals when
// called, so a page in a test or one that navigates is read as it is.
// apps/web/src/main.ts installs it.

import type { SysPage } from "../sys.ts";

export const browserPageHooks: SysPage = {
  base: () => {
    const loc = globalThis.location;
    return loc === undefined ? "" : loc.origin + loc.pathname;
  },
  search: () => globalThis.location?.search ?? "",
  replaceURL: (url) => {
    if (typeof history !== "undefined") history.replaceState(null, "", url);
  },
  openURL: (url) => globalThis.location?.assign(url),
};
