# Lobby Worker for rooms hosted in browsers

A Cloudflare Worker and one Durable Object that list rooms hosted in players'
browsers and relay their WebRTC signals. The design is
[docs/design/browser-hosted-rooms.md](../../docs/design/browser-hosted-rooms.md). The room
table and relay are `server/lobby_rtc.ts`, shared with the Deno lobby
(`deno task lobby`), which serves the same protocol for local development.

This lobby can't start Deno rooms: it refuses `LOBBY_CREATE`, and a deployment
that points its `/mp/lobby` here lists only rooms hosted in browsers.

## Files

- `wrangler.jsonc`: the Worker, its Durable Object binding (`LOBBY`) and the
  SQLite migration the Free plan needs, and the `/mp/lobby` route. No assets:
  the game page is the client Worker's (`../client/`).
- `src/worker.js`: routes `<prefix>/lobby` to the Durable Object and upgrades
  the WebSocket. Workers-only code.
- `src/turn_budget.js`: the TURN spending cutoff (see TURN).
- `src/gate.js`: the checks before the Durable Object (path, upgrade, Origin,
  connection rate; see Abuse limits). `tests/cloudflare_lobby_gate_test.js`
  covers it.
- `src/lobby_core.js`: the Durable Object's logic: hibernation-safe session
  state, the alarm that closes silent hosts and other stale sockets, TURN
  credentials. A request can drop stale sessions too; the next alarm closes
  their sockets, and a `LOBBY_HOST` or `LOBBY_JOIN` from one before then gets an
  error and a close. On waking, a socket whose session can't be restored is
  closed. `tests/cloudflare_lobby_test.js` runs it under Deno with a fake
  `ctx`.

## Deploy

Always run wrangler **from this folder**. From the repository root, wrangler
takes the whole repository for a static site and offers to upload it, any game
data in `static/` included.

```bash
cd cloudflare/lobby && npx wrangler deploy
```

The Worker is then at `https://quake.anglezarke.games/mp/lobby`, the lobby the
game page there uses by default, through the route in `wrangler.jsonc`. It has
no `workers.dev` URL, which a zone WAF rule wouldn't cover. For another zone,
change the route's `pattern` and `zone_name`. The route needs a proxied DNS
record for the hostname; the client Worker's Custom Domain (`../client/`) is
one. While a Cloudflare Tunnel still serves that hostname, the route takes
`/mp/lobby` from it as soon as it is deployed, and the Deno lobby behind the
tunnel stops receiving lobby connections.

## TURN

Without TURN, clients get Cloudflare's STUN server only, and players behind NATs
that need a relay (many mobile networks) can't join. To hand out TURN
credentials, create a TURN key in the Cloudflare dashboard (Realtime, TURN),
then store its id and API token as secrets:

```bash
cd cloudflare/lobby && npx wrangler secret put TURN_KEY_ID
```

```bash
cd cloudflare/lobby && npx wrangler secret put TURN_KEY_API_TOKEN
```

The lobby mints credentials only for a client that has just hosted a room or
joined one, for a live host's refresh, and for a joiner's renewal
(`LOBBY_RENEW`), within the lobby's rate limits. They last 10 minutes
here (`TURN_TTL_SECONDS` in `wrangler.jsonc`; unset or longer means 1 hour). Anyone
holding them can relay through the account until they expire, and Cloudflare
drops a relay soon after they do. So a joiner renews its own halfway through and
restarts ICE onto them (`docs/design/browser-hosted-rooms.md`, "NAT
traversal"). A host keeps its credentials for every joiner's connection, so once
a quarter of the TTL has passed its next heartbeat brings fresh ones
(`LOBBY_ICE`, `server/lobby_rtc.ts`), which it uses for new connections and ICE
restarts; a failed refresh keeps the old ones and tries again a minute later.
Each refresh and renewal counts toward `LOBBY_TURN_LIMIT`, and a renewal toward
the join limit too. If minting fails at host or join time, clients get STUN only.

### Spending cutoff

TURN is billed past 1,000 GB a month, so the lobby mints credentials only while
the account's TURN egress over the last 31 days (every key, whatever the billing
period) is known to be under 500 GB (`TURN_CAP_GB` changes that; `0` turns TURN
off). It reads it from Cloudflare's GraphQL Analytics API
(`src/turn_budget.js`), at most every 5 minutes while the object stays in
memory. It needs the account id and an API token with only **Account
Analytics: Read**:

```bash
cd cloudflare/lobby && wrangler secret put TURN_ANALYTICS_ACCOUNT_ID
```

```bash
cd cloudflare/lobby && wrangler secret put TURN_ANALYTICS_API_TOKEN
```

Without both, or when a check fails, there is no TURN: clients get STUN only.
`wrangler tail` shows each check (`TURN usage: …` or `TURN off: …`).

The cutoff isn't a billing guarantee. Credentials already handed out keep
relaying until they expire (10 minutes), each at up to 50-100 Mbps (about 7.5 GB
in that time), so about 66 flat out would use up the other half of the
allowance. Cloudflare also says
its analytics aren't the measure it bills by, and the allowance is shared with
Realtime SFU, which this doesn't count.

Deploy the client before, or with, the Worker: an older client doesn't renew, so
its relayed connections would drop after about an hour.

## Abuse limits

Three layers, from the edge in:

1. **The Worker** (`src/gate.js`) turns a request away before it wakes the
   Durable Object, so it costs no Durable Object request:
   - The page's `Origin` must be in `LOBBY_ORIGINS` (a var in `wrangler.jsonc`,
     comma-separated). Other sites' pages can't use this lobby, or its TURN
     relays, through their visitors' browsers. While the var is set, a request
     with no `Origin` (curl, a script's bare WebSocket) is refused too. A
     non-browser client could forge the header, so this only stops casual
     scripts; the limits below are what hold a determined one. Deno clients (the
     headless host, the agent MCP server) send no `Origin` and are refused, but
     lose nothing: this lobby serves only rooms hosted in browsers, and Deno has
     no WebRTC to join one. The Deno lobby (`deno task lobby`) doesn't use this
     gate. Leave the var empty to accept any request, or add
     `http://localhost:8137` to test a local page against the deployed lobby.
   - `LOBBY_CONNECT_LIMIT`, a Workers rate-limit binding: 30 lobby connections
     per IP per minute, then 429. Every room-list refresh, host and join is one
     connection.
2. **TURN minting.** `LOBBY_TURN_LIMIT`: 10 TURN credentials per IP per minute.
   Past it, a host or joiner gets STUN only, so a game can still start where no
   relay is needed. TURN is the one thing here billed by use (past the free
   allowance), and credentials are minted only after a `LOBBY_HOST` (behind
   Turnstile) or a `LOBBY_JOIN` for a live room.
3. **The Durable Object** (`server/lobby_rtc.ts`, `RTC_LOBBY_LIMITS`): per IP,
   16 open sockets (`maxSessionsPerIp`), of which 4 may be ones that haven't
   hosted or joined (`maxIdleSessionsPerIp`; past either, 503), 2 rooms
   (`maxHostsPerIp`) and 8 joiners still signalling (`maxJoinersPerIp`), 2 of
   them for one room (`maxJoinersPerIpPerRoom`); per IP
   per minute, 5 rooms created (`hostsPerIpPerWindow`), 10 joins
   (`joinsPerIpPerWindow`) and 20 missed joins (`joinMissesPerIpPerWindow`);
   and 400 frames per socket per 10 s (`messagesPerSessionPerWindow`).
   Requests over 4 KB are refused (a `LOBBY_SIGNAL`, over 16 KB). The per-minute
   limits live in its memory and start again when it hibernates, which is why
   the two bindings exist. The caps on open sockets, rooms and joiners per IP
   always hold, since they count live sockets. "IP" means one IPv4 address, or an
   IPv6 /64 (`Lobby_IpKey`), in the bindings too.

The bindings' counts are approximate and kept per Cloudflare location. Many
players behind one address (a school, a mobile carrier's NAT) share a limit;
raise `limit` in `wrangler.jsonc` if they hit it. Only 2 of them can be connecting to one room at once
(a joiner stops counting once its connection is made or refused); a third is
told to try again. Each binding needs a
`namespace_id` unused elsewhere in the account. The code treats a missing or
failing binding as "allowed", so if a deploy refuses the `ratelimits` block (for
example, if the account's plan lacks the binding), removing it leaves the Origin
check and the Durable Object's limits in place.

A Cloudflare WAF rate-limiting rule is a fourth, optional layer, set in the
dashboard (Security, WAF, Rate limiting rules). The Free plan allows one rule,
counted per IP over 10 s. For example: requests matching
`starts_with(http.request.uri.path, "/mp/lobby")` on `quake.anglezarke.games`,
more than 20 in 10 s, block for 10 s.

## Room names and blocked hosts

A public room's name is its host's player name, and the public room list sends
it to anyone who asks. A
`LOBBY_HOST` for a public room is refused if the name holds a link (a scheme,
`www.`, or a host name under a common ending) or one of a short list of words
(`ROOM_NAME_BLOCKED_WORDS` in `server/lobby_protocol.ts`, whole words only).
Private rooms aren't checked. This stops the obvious, not a determined spammer, and
there is no report button.

`BLOCKED_HOSTS` is the operator's kill switch: comma-separated client IP
addresses that may not host. Entries match the whole address as Cloudflare
writes it (`cf-connecting-ip`; IPv6 compressed), case aside: no ranges. A
blocked address can still list and join. Set it as a secret, which keeps the
addresses out of the repository:

```bash
cd cloudflare/lobby && wrangler secret put BLOCKED_HOSTS
```

Setting it deploys the Worker again, which should drop the lobby's sockets
[unverified]; a blocked address's room doesn't come back, even from a restored
socket. It takes rooms off the lobby only: players already connected to the host over WebRTC stay
connected. The lobby doesn't log which address hosts which room, so the address
has to come from elsewhere, such as the Cloudflare dashboard's traffic for
`/mp/lobby` [unverified]. The Deno lobby reads the same variable from its
environment, at startup.

Bots aren't to join public rooms. The lobby can't tell a bot driving a real
browser from a player, so it has no check of its own: the `Origin` check turns
Deno clients away, hosting needs Turnstile when it is on, and Deno has no WebRTC
to join a room with.

## Turnstile

With the `TURNSTILE_SITEKEY` secret stored, a `LOBBY_HOST` needs a Turnstile
token (`server/turnstile.ts`, and "Turnstile" in `server/README.md`).
`wrangler.jsonc` sets `TURNSTILE_HOSTNAMES`, the game page's hostnames (not the
Worker's). Until `TURNSTILE_SECRET` is stored too, every `LOBBY_HOST` token is
refused, so no room can be hosted. Store both from the Cloudflare dashboard's
widget settings, with an installed Wrangler rather than `npx`, since the
commands handle secrets:

```bash
cd cloudflare/lobby && wrangler secret put TURNSTILE_SITEKEY
```

```bash
cd cloudflare/lobby && wrangler secret put TURNSTILE_SECRET
```

The sitekey isn't secret (every visitor's browser gets it); it is stored as one
only to keep it out of the repository. To turn the check off, delete it:

```bash
cd cloudflare/lobby && wrangler secret delete TURNSTILE_SITEKEY
```

## Check the bundle without deploying

```bash
cd cloudflare/lobby && npx wrangler deploy --dry-run --outdir /tmp/icaro-lobby-bundle
```
