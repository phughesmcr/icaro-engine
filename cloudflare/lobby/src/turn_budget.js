// The TURN spending cutoff. TURN is the one thing the lobby uses that
// Cloudflare bills past a free allowance (1,000 GB a month), so credentials
// are minted only while the account's relayed bytes are known to be under a
// cap. Anything else (no analytics token, a failed or odd answer) means no
// credentials: clients then get STUN only.

/** GB (10^9 bytes) at which minting stops, unless TURN_CAP_GB says. */
export const TURN_CAP_GB = 500;
/** Days of usage summed: no monthly billing period is longer. */
export const TURN_WINDOW_DAYS = 31;
/** How long an answer is reused, and a failure before the next try. */
export const TURN_USAGE_TTL_MS = 5 * 60 * 1000;
export const TURN_USAGE_RETRY_MS = 60 * 1000;

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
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

const _date = (ms) => new Date(ms).toISOString().slice(0, 10);

export class TurnBudget {
  /**
   * env holds TURN_ANALYTICS_ACCOUNT_ID and TURN_ANALYTICS_API_TOKEN (an
   * Account Analytics: Read token), and optionally TURN_CAP_GB (0 turns
   * TURN off).
   */
  constructor(env, { fetch, now }) {
    this.account = env.TURN_ANALYTICS_ACCOUNT_ID ?? "";
    this.token = env.TURN_ANALYTICS_API_TOKEN ?? "";
    const cap = Number(env.TURN_CAP_GB ?? TURN_CAP_GB);
    this.capBytes = (Number.isFinite(cap) && cap >= 0 ? cap : 0) * 1e9;
    this.fetch = fetch;
    this.now = now;
    this.allowed = false;
    this.until = -Infinity;
    this.pending = null;
  }

  /** True if TURN credentials may be minted now. Never rejects. */
  allows() {
    if (this.account === "" || this.token === "") {
      console.log("TURN off: no analytics token, so usage is unknown");
      return Promise.resolve(false);
    }
    if (this.now() < this.until) return Promise.resolve(this.allowed);
    // Requests that arrive during a check share it
    this.pending ??= this._check().finally(() => this.pending = null);
    return this.pending;
  }

  async _check() {
    try {
      const bytes = await this._egressBytes();
      this.allowed = bytes < this.capBytes;
      this.until = this.now() + TURN_USAGE_TTL_MS;
      console.log(
        "TURN usage: " + (bytes / 1e9).toFixed(2) + " of " +
          this.capBytes / 1e9 + " GB" + (this.allowed ? "" : ", TURN off"),
      );
    } catch (error) {
      this.allowed = false;
      this.until = this.now() + TURN_USAGE_RETRY_MS;
      console.log("TURN off: usage check failed: " + error.message);
    }
    return this.allowed;
  }

  async _egressBytes() {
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
    if (Array.isArray(body?.errors) && body.errors.length > 0) {
      throw new Error(String(body.errors[0]?.message));
    }
    const groups = body?.data?.viewer?.accounts?.[0]
      ?.callsTurnUsageAdaptiveGroups;
    if (Array.isArray(groups) === false) throw new Error("no usage data");
    if (groups.length === 0) return 0; // nothing relayed yet
    const bytes = groups[0]?.sum?.egressBytes;
    if (Number.isFinite(bytes) === false) throw new Error("no byte count");
    return bytes;
  }
}
