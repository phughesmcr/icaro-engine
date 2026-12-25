// The client Worker's per-request CSP nonce, without the Workers-only parts
// (worker.ts holds those), so Deno tests can drive it.
//
// Cloudflare injects its JavaScript Detections script into the page as an
// inline script. It changes with every request, so build.ts can't hash it.
// When the response's Content-Security-Policy header has a nonce in
// script-src, Cloudflare reads it and puts it on the scripts it injects. So
// the Worker runs for the page alone (run_worker_first in wrangler.jsonc)
// and adds a fresh nonce to the policy _headers gives it. The page's own
// inline scripts keep their hashes; a nonce and hashes can sit together.

/** A fresh nonce: 16 random bytes, base64. */
export function Client_NewNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * csp with 'nonce-<nonce>' added to its script-src directive. Null when the
 * policy has no script-src, so the caller serves the page unchanged.
 */
export function Client_AddScriptNonce(
  csp: string,
  nonce: string,
): string | null {
  const directives = csp.split(";");
  let found = false;
  for (let i = 0; i < directives.length; i++) {
    const directive = directives[i].trim();
    if (directive.split(/\s+/)[0].toLowerCase() !== "script-src") continue;
    directives[i] = (i === 0 ? "" : " ") + directive + " 'nonce-" + nonce +
      "'";
    found = true;
    break;
  }
  return found ? directives.join(";") : null;
}

/**
 * The page's response with a fresh nonce in its policy. Anything but a 200
 * HTML response with a script-src policy passes through: a redirect, a 404,
 * and a 304 above all, whose headers the browser would merge into its cached
 * page while keeping the body, so a new nonce there would no longer match the
 * one Cloudflare put on the cached page's scripts.
 */
export function Client_WithNonce(
  response: Response,
  nonce: string = Client_NewNonce(),
): Response {
  if (response.status !== 200) return response;
  const type = response.headers.get("Content-Type");
  const csp = response.headers.get("Content-Security-Policy");
  if (type === null || type.startsWith("text/html") === false) return response;
  if (csp === null) return response;
  const policy = Client_AddScriptNonce(csp, nonce);
  if (policy === null) return response;

  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", policy);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
