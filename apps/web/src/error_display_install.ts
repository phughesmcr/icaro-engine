// Origin: Icaro
// Imported first by main.ts: the error display must be in place before the
// rest of the graph evaluates.

import { sysSetErrorDisplay } from "../../../src/platform/sys.ts";
import {
  crashWatchPage,
  sysBrowserErrorDisplay,
} from "../../../src/platform/browser/error_display.ts";

sysSetErrorDisplay(sysBrowserErrorDisplay);
crashWatchPage(globalThis);
