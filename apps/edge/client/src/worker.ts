// The client Worker's script: it runs only for the page itself ("/", see
// run_worker_first in wrangler.jsonc). Every other path is served as a
// static asset without it. nonce.ts says why it exists.

import { Client_WithNonce } from "./nonce.ts";

/** The Worker's bindings (wrangler.jsonc) */
interface Env {
  /** the static assets, as the site serves them */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return Client_WithNonce(await env.ASSETS.fetch(request));
  },
};
