# Lobby Worker for rooms hosted in browsers

A Cloudflare Worker and one Durable Object that list rooms hosted in players'
browsers and relay their WebRTC signals. How it works is on
[netplay](../../../docs/wiki/netplay.md#how-a-browser-hosts). The room
table and relay are `apps/lobby/lobby_rtc.ts`, shared with
`apps/lobby/local_lobby.ts` (`deno task lobby`), which serves them at
`ws://127.0.0.1:4433/lobby` for local development: a page on `localhost` uses it,
any other page `wss://<its host>/mp/lobby`, unless `?server=` names another.

## Files

- `wrangler.jsonc`: the Worker, its Durable Object binding (`LOBBY`) and the
  SQLite migration the Free plan needs, and the `/mp/lobby` route. No assets:
  the game page is the client Worker's (`../../edge/client/`).
- `src/worker.ts`: routes `<prefix>/lobby` to the Durable Object and upgrades
  the WebSocket. Workers-only code.
- `src/turn_budget.ts`: the TURN spending cutoff and usage alert (see TURN).
- `src/gate.ts`: the checks before the Durable Object (path, upgrade, Origin,
  connection rate; see Abuse limits). `apps/lobby/tests/gate_test.ts`
  covers it.
- `src/lobby_core.ts`: the Durable Object's logic: hibernation-safe session
  state, the per-IP limits and renewal tickets in its storage, the alarm that
  closes silent hosts and other stale sockets, TURN credentials. A request can drop stale sessions too; the next alarm closes
  their sockets, and a `LOBBY_HOST` or `LOBBY_JOIN` from one before then gets an
  error and a close. On waking, a socket whose session can't be restored is
  closed. `apps/lobby/tests/lobby_core_test.ts` runs it under Deno with a fake
  `ctx`.

## Deploy

Always run wrangler **from this folder**. From the repository root, wrangler
takes the whole repository for a static site and offers to upload it, any game
data in `static/` included.

```bash
cd apps/lobby/worker && deno task wrangler deploy
```

The Worker is then at `https://quake.anglezarke.games/mp/lobby`, the lobby the
game page there uses by default, through the route in `wrangler.jsonc`. It has
no `workers.dev` URL, which a zone WAF rule wouldn't cover. For another zone,
change the route's `pattern` and `zone_name`. The route needs a proxied DNS
record for the hostname; the client Worker's Custom Domain (`../../edge/client/`) is
one.

## TURN

Without TURN, clients get Cloudflare's STUN server only, and players behind NATs
that need a relay (many mobile networks) can't join. To hand out TURN
credentials, create a TURN key in the Cloudflare dashboard (Realtime, TURN),
then store its id and API token as secrets:

```bash
cd apps/lobby/worker && deno task wrangler secret put TURN_KEY_ID
```

```bash
cd apps/lobby/worker && deno task wrangler secret put TURN_KEY_API_TOKEN
```

Credentials go to a session, not a request. The lobby mints them for a client
that has just hosted a room or joined one (behind Turnstile when it is on), for
a live host's refresh, and for a joiner's renewal (`LOBBY_RENEW`), which must
present the ticket its join was given. They last 10 minutes
here (`TURN_TTL_SECONDS` in `wrangler.jsonc`; unset or longer means 1 hour). Anyone
holding them can relay through the account until they expire, and Cloudflare
drops a relay soon after they do. So a joiner renews its own halfway through and
restarts ICE onto them (`docs/wiki/netplay.md`, "How a browser
hosts"). A host keeps its credentials for every joiner's connection, so once
a quarter of the TTL has passed its next heartbeat brings fresh ones
(`LOBBY_ICE`, `apps/lobby/lobby_rtc.ts`), which it uses for new connections and ICE
restarts; a failed refresh keeps the old ones and tries again a minute later.
A ticket renews at most once per 40% of the TTL, only while its room lasts, and
for at most 12 hours after the join (`turnSessionMs`); a reconnect to the same
room sends it with its `LOBBY_JOIN` and needs no new Turnstile token, at most
once per that same interval (sooner, it shows the widget again). Every
mint spends the IP's hourly budget (see "Abuse limits"). If minting fails at
host or join time, clients get STUN only.

### Spending cutoff

TURN is billed past 1,000 GB a month, so the lobby mints credentials only while
the account's TURN egress over the last 31 days (every key, whatever the billing
period) is known to be under 500 GB (`TURN_CAP_GB` changes that; `0` turns TURN
off). It reads it from Cloudflare's GraphQL Analytics API
(`src/turn_budget.ts`), at most every 5 minutes while the object stays in
memory. It needs the account id and an API token with only **Account
Analytics: Read**:

```bash
cd apps/lobby/worker && deno task wrangler secret put TURN_ANALYTICS_ACCOUNT_ID
```

```bash
cd apps/lobby/worker && deno task wrangler secret put TURN_ANALYTICS_API_TOKEN
```

Without both, or when a check fails, there is no TURN: clients get STUN only.
`deno task wrangler tail` shows each check (`TURN usage: …` or `TURN off: …`).

### Usage alert

Cloudflare has no notification for TURN usage, so the lobby sends its own from
the same check: once usage passes `TURN_ALERT_GB` (a var; half of
`TURN_CAP_GB` when unset), when the cutoff stops minting, and when usage can't
be read. Each goes at most once a day while its cause lasts (remembered in the
Durable Object's storage). It is a `console.error` line starting `Icaro lobby:`
and, with the `ALERT_WEBHOOK_URL` secret set to an `https` URL, a POST of
`{ "text": …, "content": … }`, the fields a Slack or Discord incoming webhook
reads:

```bash
cd apps/lobby/worker && deno task wrangler secret put ALERT_WEBHOOK_URL
```

The check runs only when the lobby is about to mint, so a lobby nobody uses
sends nothing. For the account as a whole, a pay-as-you-go account can add a
budget alert (Manage Account, Billing, Billable Usage, Create budget alert),
which emails when usage-based spend passes a dollar amount; Cloudflare's docs
don't say whether TURN counts toward it.

The cutoff isn't a billing guarantee. Credentials already handed out keep
relaying until they expire (10 minutes), each at up to 50-100 Mbps (about 7.5 GB
in that time), so about 66 flat out would use up the other half of the
allowance. Cloudflare also says
its analytics aren't the measure it bills by, and the allowance is shared with
Realtime SFU, which this doesn't count.

## Abuse limits

What holds a script is Turnstile on `LOBBY_HOST` and `LOBBY_JOIN` (whose
Siteverify answer names the page that ran the widget) and the Durable Object's
budgets per IP and per session, kept in its storage so hibernation doesn't
reset them. The `Origin` check and the rate-limit bindings in front are cheap
filters. Three layers, from the edge in:

1. **The Worker** (`src/gate.ts`) turns a request away before it wakes the
   Durable Object, so it costs no Durable Object request:
   - The page's `Origin` must be in `LOBBY_ORIGINS` (a var in `wrangler.jsonc`,
     comma-separated). Other sites' pages can't use this lobby, or its TURN
     relays, through their visitors' browsers. While the var is set, a request
     with no `Origin` (curl, a script's bare WebSocket) is refused too. A
     non-browser client can send any `Origin` it likes, so this is a filter for
     browsers, not a check on scripts: Turnstile and the limits below are what
     hold those. Deno clients (the
     headless host, the agent MCP server) send no `Origin` and are refused, but
     lose nothing: Deno has no WebRTC to join a room. The local lobby
     (`deno task lobby`) doesn't use this gate. Leave the var empty to accept any request, or add
     `http://localhost:8137` to test a local page against the deployed lobby.
   - `LOBBY_CONNECT_LIMIT`, a Workers rate-limit binding: 30 lobby connections
     per IP per minute, then 429. Every room-list refresh, host and join is one
     connection.
2. **TURN minting.** 120 TURN credentials per IP per hour
   (`turnMintsPerIpPerWindow`, kept in storage), with `LOBBY_TURN_LIMIT`, a
   binding allowing 10 per IP per minute, in front of it. Past either, a host
   or joiner gets STUN only, so a game can still start where no relay is
   needed. At the deployed 10-minute TTL a joiner renews every 5 minutes (12
   credentials an hour) and a host about every 3 (about 20), so one IP keeps
   about 10 joiners, or 6 hosts, relayed; a shorter `TURN_TTL_SECONDS` makes
   each spend more. TURN is the one thing here billed by use (past the free allowance),
   and credentials are minted only after a `LOBBY_HOST` or `LOBBY_JOIN` for a
   live room (both behind Turnstile), a live host's refresh, or a renewal with
   a joiner's ticket.
3. **The Durable Object** (`apps/lobby/lobby_rtc.ts`, `RTC_LOBBY_LIMITS`): per IP,
   16 open sockets (`maxSessionsPerIp`), of which 4 may be ones that haven't
   hosted or joined (`maxIdleSessionsPerIp`; past either, 503), 2 rooms
   (`maxHostsPerIp`) and 8 joiners still signalling (`maxJoinersPerIp`), 2 of
   them for one room (`maxJoinersPerIpPerRoom`); per IP
   per minute, 5 rooms created (`hostsPerIpPerWindow`), 10 joins
   (`joinsPerIpPerWindow`), 20 missed joins (`joinMissesPerIpPerWindow`) and
   10 lost rooms taken back (`restoresPerIpPerWindow`);
   and 400 frames per socket per 10 s (`messagesPerSessionPerWindow`).
   Requests over 4 KB are refused (a `LOBBY_SIGNAL`, over 16 KB). The
   per-minute and hourly limits, joiners' renewal tickets and hosts' held codes
   (one row a room, and six an hour from its heartbeats) are kept in the
   object's storage (`ctx.storage.kv`), so they hold exactly however often it
   hibernates; each counted request is a row written, against the Free plan's
   100,000 a day. If storage refuses a write, the lobby keeps that count in
   memory, as it did before. The frame limit per socket stays in memory (a
   write per frame would cost too much) and starts again when the object
   wakes. The caps on open sockets, rooms and joiners per IP always hold,
   since they count live sockets. "IP" means one IPv4 address, or an IPv6 /64
   (`Lobby_IpKey`), in the bindings too.

The bindings' counts are approximate and kept per Cloudflare location. Many
players behind one address (a school, a mobile carrier's NAT) share a limit;
raise `limit` in `wrangler.jsonc` if they hit it. Only 2 of them can be connecting to one room at once
(a joiner stops counting once its connection is made or refused); a third is
told to try again. Each binding needs a
`namespace_id` unused elsewhere in the account. The code treats a missing or
failing binding as "allowed", so if a deploy refuses the `ratelimits` block (for
example, if the account's plan lacks the binding), removing it leaves the Origin
check and the Durable Object's exact limits in place.

A Cloudflare WAF rate-limiting rule is a fourth, optional layer, set in the
dashboard (Security, WAF, Rate limiting rules). The Free plan allows one rule,
counted per IP over 10 s. For example: requests matching
`starts_with(http.request.uri.path, "/mp/lobby")` on `quake.anglezarke.games`,
more than 20 in 10 s, block for 10 s.

## Public room list

`PUBLIC_ROOMS` set to `off`, as in `wrangler.jsonc`, turns the list off, so
every room is private and joined by its code. A `LOBBY_HOST` that asks for a
public room still gets one, and the reply says `public: false`. Any other value,
or none, leaves the list on, as it is for `deno task lobby` and `deno task lan`.
`wrangler dev` reads the file, so pass `--var PUBLIC_ROOMS:on` for a list there.

A `LOBBY_LIST` payload of `{ "rtc": true, "info": true }` is answered with
`{ "publicRooms": true or false, "rooms": [...] }`; without `info` the reply is
the bare array.

## Room names and blocked hosts

With the list on, a public room's name is its host's player name, and the public room list sends
it to anyone who asks. A
`LOBBY_HOST` for a public room is refused if the name holds a link (a scheme,
`www.`, or a host name under a common ending) or one of a short list of words
(`ROOM_NAME_BLOCKED_WORDS` in `apps/lobby/lobby_protocol.ts`, whole words only).
Private rooms aren't checked. This stops the obvious, not a determined spammer, and
there is no report button.

`BLOCKED_HOSTS` is the operator's kill switch: comma-separated client IP
addresses that may not host. Entries match the whole address as Cloudflare
writes it (`cf-connecting-ip`; IPv6 compressed), case aside: no ranges. A
blocked address can still list and join. Set it as a secret, which keeps the
addresses out of the repository:

```bash
cd apps/lobby/worker && deno task wrangler secret put BLOCKED_HOSTS
```

Setting it deploys the Worker again, which should drop the lobby's sockets
[unverified]; a blocked address's room doesn't come back, even from a restored
socket. It takes rooms off the lobby only: players already connected to the host over WebRTC stay
connected. The lobby doesn't log which address hosts which room, so the address
has to come from elsewhere, such as the Cloudflare dashboard's traffic for
`/mp/lobby` [unverified].

With the list on, bots aren't to join public rooms. The lobby can't tell a bot driving a real
browser from a player, so it has no check of its own: the `Origin` check turns
Deno clients away, hosting and joining need Turnstile when it is on, and Deno
has no WebRTC to join a room with.

## Turnstile

With the `TURNSTILE_SITEKEY` secret stored, a `LOBBY_HOST` and a `LOBBY_JOIN`
need a Turnstile token (`apps/lobby/turnstile.ts`), with the actions
`create_room` and `join_room`. Without one the lobby answers `LOBBY_VERIFY`,
`{ "sitekey", "action" }`; the page shows the widget over the game
(`src/platform/browser/turnstile.ts`) and sends the request again with the token,
which works once. A token spends its address's budget before Siteverify sees it.
A reconnect that presents its join's ticket needs none, once per renewal interval
(40% of the TURN credentials' lifetime). Listing rooms needs none. `wrangler.jsonc` sets
`TURNSTILE_HOSTNAMES`, the game page's hostnames (not the Worker's). Until
`TURNSTILE_SECRET` is stored too, every token is refused, so no room can be
hosted or joined. Deploy the game page before a lobby that checks joins: an
older page can't answer `LOBBY_VERIFY` on a join, nor renew without a ticket.
Players already in a room when the lobby is deployed hold no ticket either: a
joiner relayed through TURN loses its relay within one TTL (10 minutes) and
reconnects through the widget.
Store both from the Cloudflare dashboard's
widget settings, with the pinned Wrangler (`deno task wrangler`), since the
commands handle secrets:

```bash
cd apps/lobby/worker && deno task wrangler secret put TURNSTILE_SITEKEY
```

```bash
cd apps/lobby/worker && deno task wrangler secret put TURNSTILE_SECRET
```

The sitekey isn't secret (every visitor's browser gets it); it is stored as one
only to keep it out of the repository. To turn the check off, delete it:

```bash
cd apps/lobby/worker && deno task wrangler secret delete TURNSTILE_SITEKEY
```

## A game on itch.io

Icaro's own lobby takes no other games, so a game on itch.io
([its build](../../../docs/wiki/web.md#itchio)) needs a lobby of its own: this Worker,
deployed by the game's maker, as the `lobby` in the game's `icaro.json`. itch
serves every game from `https://html-classic.itch.zone`, in a frame on the game's
page, so that is the page the lobby and Turnstile see. In the fork:

- `LOBBY_ORIGINS` (`wrangler.jsonc`) includes `https://html-classic.itch.zone`;
- `TURNSTILE_HOSTNAMES` (`wrangler.jsonc`) includes `html-classic.itch.zone`;
- the Turnstile widget's own settings, in the Cloudflare dashboard, list the
  hostname `html-classic.itch.zone` too.

**Any game on itch.io then passes the origin check**, and the hostname check on
Turnstile's answer: neither can tell one itch game from another. Turnstile and
the rate limits are what protect the lobby and its TURN allowance, so don't run it
without Turnstile. Not tried yet with a real itch.io upload.

## Check the bundle without deploying

```bash
cd apps/lobby/worker && deno task wrangler deploy --dry-run --outdir /tmp/icaro-lobby-bundle
```
