// Importing it installs the browser's page hooks (sys.ts's sysSetPage), which
// read the test's fake `location` and `history` when called.

import { sysSetPage } from "../../src/platform/sys.ts";
import { browserPageHooks } from "../../src/platform/browser/page.ts";

sysSetPage(browserPageHooks);
