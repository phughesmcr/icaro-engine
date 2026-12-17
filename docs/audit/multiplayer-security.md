# Audit: multiplayer, hosting and security

Built in part; status and open work: [netplay](../wiki/netplay.md). Full text with history: `git show fe7b366:docs/audit/multiplayer-security.md`. Not built: S3's always-on rooms (no longer planned); and, of "URL-param config
design", `?bind.<key>=`, the `?cfg=` shorthand and the "Needs care"
params other than `?map=`, `?skill=` and `?listen=` (`maxplayers`). The current allowlist is the one
in `src/platform/browser/url_config.ts`.

## Findings, ranked

Each finding says what holds today.

### S1 (High) A host can run any console command on joiners

A remote host's `stuffcmd` runs only the commands and cvars flagged `SERVER_OK`
(`src/platform/trust.ts`), and the cvars it changes are not saved and are
restored on disconnect. Only the player's own local server is trusted, and demos
aren't.

### S2 (High) Phone host dies when the tab is hidden; no wake lock

Hosting takes the screen wake lock that touch play takes
(`src/platform/browser/wake_lock.ts`), a Worker's ticks run a hidden host tab's
room (outside WebXR), and joiners are told. None of this keeps a room alive on a
locked phone: phones freeze a hidden page, Workers and all
(`src/platform/browser/host_hidden.ts`).

### S3 Rooms that outlive their host are not a goal

The deployed lobby is signalling only, and game traffic is peer to peer. A room
ends when its host leaves. `apps/room-server/` runs a room without a browser, as
a game's official server on a machine of its creator's.

### S4 (Medium) Any joiner has more power than a guest should

Guests can't `kick` or `pause`, cheats need `sv_guestcheats 1` (never in
deathmatch), and chat and name changes are limited as in QuakeWorld. A guest's
`color` commands get the name changes' limit, counted apart, and a guest's
`status` shows other players' addresses as `hidden`.

### S5 (Medium) TURN credentials can be farmed

TURN credentials last 1 hour; a joiner renews them and restarts ICE over the
data channel, and a host answers with its newest. The lobby Worker stops minting
them once 31 days of relayed bytes reach a cap, or can't be read. An
allowlisting lobby refuses an upgrade with no `Origin`, which can still be
forged, but a join also needs a Turnstile token when it is on. Credentials go
to a session: a joiner's renewal needs the ticket its join was given and ends
12 hours after the join, and the `ALERT_WEBHOOK_URL` secret gets a daily usage
alert (#1005; `apps/lobby/worker/README.md`).

### S6 (Medium) Room creation abuse

The deployed lobby lists no player rooms (`PUBLIC_ROOMS` off), so strangers
can't browse to one or see its name. Where the list is on, both browser-room
lobbies refuse a public room whose name holds a link or a blocked word. Both
refuse to host for an IP in `BLOCKED_HOSTS`, and cap each IP's idle sockets
at 4. There is no sharding or report button; the per-IP host, join
and TURN-minting limits are kept in the Durable Object's storage (#1005). A WAF rule is a dashboard step. Hosting takes a Turnstile token when it
is on (the check fails closed), room codes are 8 characters, and the lobby holds
at most 500 rooms and 1000 open sockets (`RTC_LOBBY_LIMITS`; the per-IP limits
are in `apps/lobby/worker/README.md`, "Abuse limits").

A lost room's code is held for its host (browser-hosted-rooms, "A host that
loses the lobby"): taking it back needs the 120-bit ticket only the host's
socket was sent, compared without stopping early. The code alone can't take,
end or drop a held room. A host page that reloads for a lost graphics device
keeps the ticket in `sessionStorage`, for that address only, until the room is
back.

### S7 (Medium) Join links trust `?server=` and the host-supplied map name

- A crafted link `?server=wss://evil/mp/lobby&room=X` points the player at an
  attacker's lobby. `?server=` is limited to public DNS names and local or
  private hosts (`ws://` only to the latter), and one other than the page's
  default is asked about once per page load, on the engine's yes/no prompt with
  its whole host; `netLobbyServer` refuses it until a yes.
- A hostile host names the files a joiner fetches. The world model's path is
  checked before it's fetched, and skybox names and model names whose MD5 files
  would be fetched are refused if they could leave their folder or name a scheme
  or origin (`urlCfgAssetPathIsSafe`).
- Not done: the lobby host isn't shown on the connect screen itself, and the
  other names a server gives that are fetched aren't checked this way.

### S10 (Low) Malformed or oversized input

Both message parsers are fuzzed (`tests/server/player_test.ts`,
`tests/client/net/parse/message_test.ts`). Lobby requests are capped at 4 KB (an
offer's SDP at 16 KB); on the client, SDP is capped at 64 KB, candidates at 64
per connection and handshakes at 8 (`src/platform/browser/net/webrtc.ts`).
Unreliable datagrams are capped at 1200 bytes, with send buffer caps of 16 KB
(unreliable) and 256 KB (reliable). The lobby and RTC framing limits are not
fuzzed.

## Threat model (short)

| Actor                        | Can do today                                     | Gate                               |
| ---------------------------- | ------------------------------------------------ | ---------------------------------- |
| Anonymous web client         | Open 16 sockets per IP, list rooms, join by code | Turnstile on join, Origin (can be forged), rate limits |
| Room creator                 | Create 2 rooms per IP; take its own back         | Turnstile, host ticket             |
| Joiner (guest)               | Chat; coop cheats with `sv_guestcheats 1` (S4)   | No `kick` or `pause`; flood limits |
| Malicious host               | Listed `stuffcmd`s, grief (S1)                   | `SERVER_OK` allowlist              |
| Network observer             | See IPs through ICE; DTLS protects payload       | WebRTC DTLS; `relay` option absent |
| Site visitor on other origin | Open lobby socket via a visitor's browser        | Origin check                       |

## URL-param config design

Goal: `autoexec.cfg` through the URL, safe by construction.

### Classification

Safe (client-local, cannot affect other players, cannot persist beyond the page,
bounded range):

- Video and HUD: `fov`, `viewsize`, `gamma`, `crosshair`, `scr_sbarscale`,
  `scr_conscale`, `scr_menuscale`, `scr_sbaralpha`, `scr_showfps`, `scr_clock`,
  `host_maxfps`, `vid_quality`, `vid_dprcap`, `gl_texture_anisotropy`,
  `gl_texturemode` (value allowlist), `gl_picmip`, `gl_polyblend`,
  `gl_cshiftpercent*`, `r_wateralpha`, `r_lavaalpha`, `r_slimealpha`,
  `r_telealpha`, `r_lerpmodels`, `r_lerpmove`, `r_waterwarp`, `r_dynamic`,
  `r_particles`, `r_drawviewmodel`, `r_viewmodel_quake`, `scr_crosshairscale`,
  `cl_bob*`, `cl_rollangle`, `cl_gun_fovscale`, `v_gunkick`, `v_kick*`,
  `chase_*`, `con_notifytime`, `scr_centertime`.
- Audio: `volume`, `bgmvolume`, `ambient_level`, `ambient_fade`.
- Input feel: `sensitivity`, `m_pitch`, `m_yaw`, `m_forward`, `m_side`,
  `m_filter`, `in_rawmouse`, `lookspring`, `lookstrafe`, `cl_forwardspeed`
  family, `cl_maxpitch`, `cl_minpitch`, `joy_*`, `gp_look_*`, `xr_*`, `touch_*`,
  `invert` (as negative `m_pitch`).
- Identity: `name` and `color` (length and character limits already in
  `hostNameF`), `_cl_name`, `_cl_color`.
- Debug display only: `scr_showfps`, `cl_shownet` 0 only.
- Binds: `bind <key> <button>` where the target is in a fixed list of `+action`
  commands and `impulse 1-8`, `impulse 10`, `toggleconsole`, `togglemenu`,
  `screenshot` excluded. Optional `unbind`.

Needs care (allow only from the user's own URL, with a range clamp, never from a
host or server, and not persisted): `host_timescale` and `host_framerate`
(single-player only, clamp 0.5-2; offline only, otherwise disable), `skill`,
`coop`, `deathmatch`, `teamplay`, `fraglimit`, `timelimit`, `maxplayers`, `map`
(already `?map=`, regex-checked), `sv_*` and other server cvars (only meaningful
when hosting; accept as `host.*` params, range from `GAME_OPTION_RANGES`).

Unsafe (never from URL): `alias`, `exec`, `connect`, `quit`, `cmd`, `say`,
`load`, `save*`, `playdemo`, `record`, `startdemos`, `resetcfg`, `writeconfig`,
`stuffcmds`, `developer`, `sv_cheats`, `god`, `noclip`, `give`, `impulse`
outside the list, `rcon`-style anything, `net_*` and `*server*` cvars,
`cmdline`, `registered`, `gamecfg`, `max_edicts`, `sys_ticrate`, `pausable`
(room rule), any command that writes a file or sends a message, and any
free-text value containing `;`, `"`, `\`, a newline or control characters (reuse
`sysCommandArgIsSafe`, `src/platform/sys.ts`).

From the quakestarter annotated autoexec example: `host_maxfps`, `crosshair`,
`scr_crosshairscale`, `gl_texturemode`, `gl_texture_anisotropy`,
`r_viewmodel_quake`, `r_particles`, `r_wateralpha`, `r_lavaalpha`,
`r_slimealpha`, `r_telealpha`, `r_lerpmove`, `r_lerpmodels` are all in the safe
list; `sv_aim` and `skill` fall under "needs care". Only the first group is
video, the example sets no binds, aliases or network cvars.

### Mapping

One namespace, no free-form command string:

- `?cfg.<cvar>=<value>`, for example `?cfg.fov=100&cfg.sensitivity=4`. The
  `cfg.` prefix keeps it clear of the existing params (`game`, `base`, `map`,
  `room`, `server`, `listen`, `agent`, `dpr`, `scale`, `particles`).
- `?bind.<key>=<action>` for binds, for example `?bind.q=%2Bjump`.
- Optional shorthand `?cfg=fov:100,sensitivity:4` for links that must be short.
- No `?autoexec=` raw text. A raw text param is the thing to avoid: the C
  autoexec is a script; a URL is untrusted input.
