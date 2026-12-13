// Origin: Icaro
// URL-config menu-cvar pages port (cvars.ts -> url_config.ts)
// (docs/archive/architecture-plan-2026-11.md step 11, P5).
// The page list and its listeners live here, once.

/**
 * A row of the Options menu's Advanced pages (cvars.ts), as url_config.ts
 * reads it: a slider (min and max), a choice (values) or a toggle (neither).
 */
export type URLCfgMenuRow =
  | {
    readonly cvar: string;
    readonly min: number;
    readonly max: number;
    readonly values?: undefined;
  }
  | {
    readonly cvar: string;
    readonly min?: undefined;
    readonly values: readonly number[];
  }
  | {
    readonly cvar: string;
    readonly min?: undefined;
    readonly values?: undefined;
  };

/** A page of the Options menu's Advanced pages (cvars.ts) */
export interface URLCfgMenuPage {
  readonly items: readonly URLCfgMenuRow[];
}

let _urlMenuPages: readonly URLCfgMenuPage[] | null = null;
const _urlMenuPageListeners: ((pages: readonly URLCfgMenuPage[]) => void)[] =
  [];

/** The menu pages and their listeners, for tools/wiring_snapshot.ts. */
export function urlCfgMenuPageState() {
  return { pages: _urlMenuPages, listeners: _urlMenuPageListeners };
}

export function urlCfgRegisterMenuPages(
  pages: readonly URLCfgMenuPage[],
): void {
  _urlMenuPages = pages;
  for (let i = 0; i < _urlMenuPageListeners.length; i++) {
    _urlMenuPageListeners[i](pages);
  }
}

export function urlCfgOnMenuPages(
  listener: (pages: readonly URLCfgMenuPage[]) => void,
): void {
  _urlMenuPageListeners.push(listener);
  if (_urlMenuPages !== null) {
    listener(_urlMenuPages);
  }
}
