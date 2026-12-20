// Origin: Icaro
// Plain cvar descriptor shared by render, audio and platform modules.

import type { TrustFlags } from "./trust.ts";

/** Plain cvar descriptor accepted by `cvarRegisterVariable` when platform modules cannot import `cvar_t`. */
export interface CvarDesc {
  /** Variable name as entered at the console. */
  name: string;
  /** Initial string value. */
  string: string;
  /** Initial parsed numeric value. */
  value: number;
  /** When true, saved to `config.cfg` and persistent settings. */
  archive?: boolean;
  /** When true, broadcasts changes to connected players. */
  server?: boolean;
  /** Web-only trust flags (`trust.ts`: `SERVER_OK`, `URL_SAFE`). */
  flags?: TrustFlags;
}
