// Origin: Icaro
// The client wiring that the page and the headless host share
// (docs/design/stage-2-wiring.md, "Composition roots"). It imports neither
// render/'s three.js half nor browser drivers: each root passes its own.

import { clHostRegister, type ClientPlatform } from "../client/client_setup.ts";
import type { ClientHost } from "../host/client_port.ts";

/** The engine client for a root, to pass to hostInit (clHostRegister). */
export function wireClient(platform: ClientPlatform): ClientHost {
  return clHostRegister(platform);
}
