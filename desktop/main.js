/** The desktop build's entry point (deno task desktop). See host.js. */

import { Desktop_Start } from "./host.js";

await Desktop_Start(Deno.args);
