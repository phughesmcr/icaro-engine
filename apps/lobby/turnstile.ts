// Cloudflare Turnstile checks for lobby room creation, and for joining a room
// hosted in a browser (which gives the joiner TURN credentials), shared by
// the Deno lobby (apps/lobby/lobby_server.ts) and the Cloudflare lobby Worker
// (apps/lobby/worker/). New module, with no C counterpart.
//
// A lobby with a sitekey answers a room request that carries no token with
// LOBBY_VERIFY { sitekey, action }; the client shows the widget
// (src/platform/browser/turnstile.ts) and sends the request again with the
// token in its `turnstile` field. The lobby redeems the token at Siteverify
// and goes on only if Cloudflare reports success for the expected action and
// for one of the page hostnames it serves. Tokens are single-use.
//
// That hostname is the real check on where a request comes from: Siteverify
// reports the page that ran the widget, which a script can't forge. A
// request's Origin header only stops other sites' pages in a browser
// (apps/lobby/worker/src/gate.js).
//
// Configuration (environment variables for Deno, vars and secrets for the
// Worker):
//   TURNSTILE_SITEKEY    public sitekey; unset or empty turns the check off
//   TURNSTILE_SECRET     the widget's secret; never commit it
//   TURNSTILE_HOSTNAMES  comma-separated page hostnames whose tokens count
// With a sitekey but no secret or no hostnames, every token is refused:
// the check fails closed rather than open.
//
// Nothing here touches Deno or Worker APIs, so both runtimes and the tests
// can use it; callers pass fetch.

export const TURNSTILE_SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ACTION_CREATE_ROOM = "create_room";
export const TURNSTILE_ACTION_JOIN_ROOM = "join_room";
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;
export const TURNSTILE_TIMEOUT_MS = 10 * 1000;

/** The check's settings (Turnstile_ConfigFrom). */
export interface TurnstileConfig {
  sitekey: string;
  secret: string;
  hostnames: Set<string>;
}

/** Turnstile_Check's answer: null to go on, a challenge, or a refusal. */
export type TurnstileOutcome =
  | null
  | { challenge: { sitekey: string; action: string } }
  | { error: string };

/** The fetch the caller passes: the runtime's own, or a test's stand-in. */
export type TurnstileFetch = (
  url: string,
  init: RequestInit,
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The check's settings from get( name ), which returns a variable's value
 * or undefined. Resolves to null (no check) when there is no sitekey.
 */
export function Turnstile_ConfigFrom(
  get: (name: string) => unknown,
): TurnstileConfig | null {
  const read = (name: string): string => {
    const value = get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const sitekey = read("TURNSTILE_SITEKEY");
  if (sitekey === "") return null;
  const hostnames = new Set(
    read("TURNSTILE_HOSTNAMES").split(",").map((h) => h.trim().toLowerCase())
      .filter((h) => h !== ""),
  );
  return { sitekey, secret: read("TURNSTILE_SECRET"), hostnames };
}

/**
 * Check a room request's token. Resolves to null if the request may go on,
 * { challenge: { sitekey, action } } if it carried no token, or
 * { error: text } if the token was refused. Never rejects.
 */
export async function Turnstile_Check(
  config: TurnstileConfig | null,
  token: unknown,
  ip: string,
  action: string,
  fetchFn: TurnstileFetch,
): Promise<TurnstileOutcome> {
  if (config === null) return null;
  if (token === undefined || token === null || token === "") {
    return { challenge: { sitekey: config.sitekey, action } };
  }
  if (await Turnstile_Verify(config, token, ip, action, fetchFn) === true) {
    return null;
  }
  return { error: "Verification failed. Try again." };
}

/**
 * Redeem token at Siteverify. True only if Cloudflare reports success for
 * `action` and for one of config.hostnames; any other answer, a network
 * error or a timeout is false.
 */
export async function Turnstile_Verify(
  config: TurnstileConfig,
  token: unknown,
  ip: string,
  action: string,
  fetchFn: TurnstileFetch,
): Promise<boolean> {
  if (
    typeof token !== "string" || token.length === 0 ||
    token.length > TURNSTILE_MAX_TOKEN_LENGTH
  ) return false;
  if (config.secret === "" || config.hostnames.size === 0) return false;

  const body = new URLSearchParams({ secret: config.secret, response: token });
  if (typeof ip === "string" && ip !== "" && ip !== "unknown") {
    body.set("remoteip", ip);
  }

  let result: unknown;
  try {
    const response = await fetchFn(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });
    if (response.ok !== true) return false;
    result = await response.json();
  } catch {
    return false;
  }

  if (result === null || typeof result !== "object") return false;
  const r = result as Record<string, unknown>;
  return r.success === true && r.action === action &&
    typeof r.hostname === "string" &&
    config.hostnames.has(r.hostname.toLowerCase());
}
