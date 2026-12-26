// The TURN spending cutoff. TURN is the one thing the lobby uses that
// Cloudflare bills past a free allowance (1,000 GB a month), so credentials
// are minted only while the account's relayed bytes are known to be under a
// cap. Anything else (no analytics token, a failed or odd answer) means no
// credentials: clients then get STUN only.
// The same check sends the usage alert (_alert): past TURN_ALERT_GB, at the
// cutoff, and when usage can't be read.

import type { LobbyStore } from "../../lobby_protocol.ts";

/** `fetch` with the parts of it and of its Response that the lobby uses */
export type LobbyFetch = (
  url: string,
  init: RequestInit,
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}>;

/** The Worker's variables and secrets that TurnBudget reads */
export interface TurnBudgetEnv {
  TURN_ANALYTICS_ACCOUNT_ID?: string;
  TURN_ANALYTICS_API_TOKEN?: string;
  TURN_CAP_GB?: string;
  TURN_ALERT_GB?: string;
  ALERT_WEBHOOK_URL?: string;
}

/** What an alert is about: each kind repeats on its own clock */
type AlertKind = "check" | "cutoff" | "usage";

/** GB (10^9 bytes) at which minting stops, unless TURN_CAP_GB says. */
export const TURN_CAP_GB = 500;
/** The share of the cap at which the usage alert goes, unless TURN_ALERT_GB says. */
export const TURN_ALERT_FRACTION = 0.5;
/** How often one kind of alert may repeat while its cause lasts. */
export const TURN_ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;
/** Days of usage summed: no monthly billing period is longer. */
export const TURN_WINDOW_DAYS = 31;
/** How long an answer is reused, and a failure before the next try. */
export const TURN_USAGE_TTL_MS = 5 * 60 * 1000;
export const TURN_USAGE_RETRY_MS = 60 * 1000;

/** The most of the usage API's own error text that a log or an alert repeats. */
export const TURN_ERROR_TEXT_MAX = 200;

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const ALERT_TIMEOUT_MS = 3000;
// Short: minting follows, and a client gives the whole request 10 s
const TIMEOUT_MS = 3000;
// Every TURN key in the account: they share the free allowance
const QUERY = `query($account: string!, $from: Date!, $to: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      callsTurnUsageAdaptiveGroups(
        limit: 1
        filter: { date_geq: $from, date_leq: $to }
      ) { sum { egressBytes } }
    }
  }
}`;

const _date = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** What `path` leads to in parsed JSON, or undefined where a step is missing */
function _at(json: unknown, ...path: (string | number)[]): unknown {
  let value = json;
  for (const key of path) {
    if (typeof value !== "object" || value === null) return undefined;
    value = Reflect.get(value, key);
  }
  return value;
}

function _messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class TurnBudget {
  readonly account: string;
  readonly token: string;
  readonly capBytes: number;
  readonly alertBytes: number;
  /** "" when there is none to post to */
  readonly webhook: string;
  readonly store: LobbyStore;
  readonly fetch: LobbyFetch;
  readonly now: () => number;
  /** The last check's answer, which holds until `until` */
  allowed: boolean;
  until: number;
  pending: Promise<boolean> | null;

  /**
   * env holds TURN_ANALYTICS_ACCOUNT_ID and TURN_ANALYTICS_API_TOKEN (an
   * Account Analytics: Read token), and optionally TURN_CAP_GB (0 turns
   * TURN off), TURN_ALERT_GB and ALERT_WEBHOOK_URL (see _alert). store
   * (lobby_protocol.ts LobbyStore) remembers which alerts have gone, so
   * hibernation doesn't repeat them.
   */
  constructor(
    env: TurnBudgetEnv,
    { fetch, now, store }: {
      fetch: LobbyFetch;
      now: () => number;
      store: LobbyStore;
    },
  ) {
    this.account = env.TURN_ANALYTICS_ACCOUNT_ID ?? "";
    this.token = env.TURN_ANALYTICS_API_TOKEN ?? "";
    const cap = Number(env.TURN_CAP_GB ?? TURN_CAP_GB);
    this.capBytes = (Number.isFinite(cap) && cap >= 0 ? cap : 0) * 1e9;
    const alertGb = Number(env.TURN_ALERT_GB ?? Number.NaN);
    this.alertBytes = Number.isFinite(alertGb) && alertGb > 0 ?
      alertGb * 1e9 :
      this.capBytes * TURN_ALERT_FRACTION;
    const webhook = env.ALERT_WEBHOOK_URL ?? "";
    this.webhook = typeof webhook === "string" &&
        webhook.startsWith("https://") ?
      webhook :
      "";
    this.store = store;
    this.fetch = fetch;
    this.now = now;
    this.allowed = false;
    this.until = -Infinity;
    this.pending = null;
  }

  /** True if TURN credentials may be minted now. Never rejects. */
  allows(): Promise<boolean> {
    if (this.account === "" || this.token === "") {
      console.log("TURN off: no analytics token, so usage is unknown");
      return Promise.resolve(false);
    }
    if (this.now() < this.until) return Promise.resolve(this.allowed);
    // Requests that arrive during a check share it
    this.pending ??= this._check().finally(() => this.pending = null);
    return this.pending;
  }

  async _check(): Promise<boolean> {
    try {
      const bytes = await this._egressBytes();
      this.allowed = bytes < this.capBytes;
      this.until = this.now() + TURN_USAGE_TTL_MS;
      const usage = "TURN usage: " + (bytes / 1e9).toFixed(2) + " of " +
        this.capBytes / 1e9 + " GB";
      console.log(usage + (this.allowed ? "" : ", TURN off"));
      if (this.allowed === false) {
        await this._alert(
          "cutoff",
          usage +
            ". The lobby has stopped minting TURN credentials: players get STUN only.",
        );
      } else if (bytes >= this.alertBytes) {
        await this._alert(
          "usage",
          usage + ", past the alert level of " + this.alertBytes / 1e9 + " GB.",
        );
      }
    } catch (error) {
      this.allowed = false;
      this.until = this.now() + TURN_USAGE_RETRY_MS;
      console.log("TURN off: usage check failed: " + _messageOf(error));
      await this._alert(
        "check",
        "TURN usage can't be read (" + _messageOf(error) +
          "), so the lobby mints no TURN credentials: players get STUN only.",
      );
    }
    return this.allowed;
  }

  /**
   * The usage alert: a console.error line in the Worker's logs and, with
   * ALERT_WEBHOOK_URL set (an https URL, kept as a secret), a POST of
   * { text, content } to it, the fields Slack's and Discord's incoming
   * webhooks read. Cloudflare has no notification for TURN usage, so this
   * is the only alert before its bill. Each kind goes at most once per
   * TURN_ALERT_REPEAT_MS while its cause lasts. Never rejects.
   */
  async _alert(kind: AlertKind, message: string): Promise<void> {
    const key = "alert:" + kind;
    const now = this.now();
    const until = _at(this.store.get(key), "until");
    if (typeof until === "number" && until > now) return;
    this.store.put(key, { until: now + TURN_ALERT_REPEAT_MS });
    const text = "Icaro lobby: " + message;
    console.error(text);
    if (this.webhook === "") return;
    try {
      await this.fetch(this.webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
      });
    } catch (error) {
      console.error(
        "Icaro lobby: the alert webhook failed: " + _messageOf(error),
      );
    }
  }

  async _egressBytes(): Promise<number> {
    const now = this.now();
    const response = await this.fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        authorization: "Bearer " + this.token,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query: QUERY,
        variables: {
          account: this.account,
          from: _date(now - (TURN_WINDOW_DAYS - 1) * 24 * 3600 * 1000),
          to: _date(now),
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok === false) throw new Error("HTTP " + response.status);
    const body = await response.json();
    const errors = _at(body, "errors");
    if (Array.isArray(errors)) {
      if (errors.length > 0) {
        const message = String(_at(errors, 0, "message"));
        throw new Error(message.slice(0, TURN_ERROR_TEXT_MAX));
      }
    } else if (errors !== undefined && errors !== null) {
      throw new Error("errors isn't a list");
    }
    const groups = _at(
      body,
      "data",
      "viewer",
      "accounts",
      0,
      "callsTurnUsageAdaptiveGroups",
    );
    if (!Array.isArray(groups)) throw new Error("no usage data");
    if (groups.length === 0) return 0; // nothing relayed yet
    const bytes = _at(groups, 0, "sum", "egressBytes");
    // A negative count would pass as under the cap
    if (
      typeof bytes !== "number" || Number.isFinite(bytes) === false || bytes < 0
    ) {
      throw new Error("no byte count");
    }
    return bytes;
  }
}
