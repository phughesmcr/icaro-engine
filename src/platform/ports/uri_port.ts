// Origin: Icaro
/**
 * The HTTP requests of the client program's `uri_get` and `uri_post` (PR 24 of
 * the full CSQC): a core hook for uri.ts, and the driver that fills it
 * (platform/browser/uri_fetch.ts). Nothing here touches window, document or
 * location at import time.
 * @module
 */

/** What a request came back with: the status (-1 when none came), the body */
export interface UriReply {
  /** The HTTP status, or -1 for a network error, a redirect or a timeout */
  status: number;
  /** The body, cut off at the request's limit; null when there is none */
  body: Uint8Array | null;
}

export interface UriPort {
  /** The page's own origin ("https://host"), or null when there is none */
  origin: () => string | null;
  /**
   * One request, with no credentials, no redirects and no referrer. It never
   * rejects, and reads at most maxBytes of the body.
   */
  request: (
    method: "GET" | "POST",
    url: string,
    mimetype: string,
    body: Uint8Array | null,
    maxBytes: number,
  ) => Promise<UriReply>;
}

export const uriDefaults: Readonly<UriPort> = Object.freeze({
  origin: () => null,
  request: (
    _method: "GET" | "POST",
    _url: string,
    _mimetype: string,
    _body: Uint8Array | null,
    _maxBytes: number,
  ) => Promise.resolve({ status: -1, body: null }),
});

export const uriPort: UriPort = { ...uriDefaults };

/** Installs the whole port. */
export function uriInstall(port: UriPort): void {
  Object.assign(uriPort, port);
}
