# Desktop spike: Icaro on Deno Desktop

Can the browser client run as a desktop app built with
[Deno Desktop](https://docs.deno.com/runtime/desktop/)? A one-day spike on
2026-11-29: Deno 2.9.8 (the latest release that day), macOS 27.2.1 on Apple
Silicon, the `dev` client at `62e731c`. A snapshot. "Measured" means run on that
machine; "upstream report" means read, not tried. Its Deno Desktop prototype
(#340, `287e337`) was replaced by the Electron host in `desktop/` (#341). This
file keeps the decision and its reasons; the full report (feature tables,
networking, packaging, the prototype's workarounds and next steps) is in git
history: `git show 3ab989a:docs/desktop-spike.md`.

## Verdict

**Don't ship a desktop build on Deno 2.9.8.** On macOS each backend fails
something a game can't do without:

| Measured on macOS             | WebView (WKWebView)  | CEF (Chromium 149)               |
| ----------------------------- | -------------------- | -------------------------------- |
| Reaches the menu, plays a map | yes                  | yes                              |
| Mouse look (pointer lock)     | **refused**          | granted                          |
| Storage kept after restart    | yes                  | **no: a new profile each run**   |
| `document.fullscreenEnabled`  | **false**            | true                             |
| Audio                         | runs with no gesture | runs after a click               |
| WebRTC, two peers in one page | connects             | **fails without a command flag** |
| `.app` / `.dmg`               | 74 MB / 34 MB        | 316 MB / 151 MB                  |

The page itself needed no change on either, so the idea is sound. Other shells
(Electron, Tauri and so on) were not evaluated by the spike.

## Reasons

- **WKWebView refuses pointer lock.** Four clicks sent by automation, two with
  the window in the foreground, were each refused with "Pointer lock requires
  the window to have focus". The `laufey_webview` launcher has no symbol for the
  delegate method through which WebKit asks its host app to allow pointer lock.
  That is the likely cause, not a proven one, and **a click from a real mouse
  was not tried**.
- **No fullscreen in WebView.** Deno 2.9.8's `BrowserWindow` has no call to
  enter fullscreen, and the page's fullscreen is disabled, so the game can't
  fill the screen there. The macOS window button was not tried.
- **CEF loses all storage.** CEF starts with
  `--user-data-dir=$TMPDIR/laufey_cef_<pid>`: a new, empty profile each run, so
  OPFS, `localStorage` and the service worker cache are lost, and the LibreQuake
  download with them. Passing `--user-data-dir` didn't replace it. Upstream:
  [denoland/deno#35444](https://github.com/denoland/deno/issues/35444) (open
  when checked).
- **CEF security.** Measured on the packaged app: Chromium switches on its
  command line are obeyed (`--remote-debugging-port` opened the DevTools
  protocol to any local process), and the renderer runs with `--no-sandbox`
  while the page parses data from strangers (maps, demos, server packets).
- **CEF WebRTC.** A loopback connection in one page failed until mDNS hiding was
  turned off (`--disable-features=WebRtcHideLocalIpsWithMdns`); why is unknown.
- **Licensing, unresolved.** Every Deno Desktop app ships laufey, its launcher,
  which is
  [Apache-2.0](https://github.com/littledivy/laufey/blob/v0.7.0/LICENSE); the
  FSF doesn't consider Apache-2.0 compatible with Icaro's GPL version 2
  (`THIRD_PARTY.md`). Whether launcher and client form one combined work was
  left open. The built apps also carried no licence notices. Facts, not legal
  advice.

CEF was the likelier candidate (it grants pointer lock and fullscreen, and its
lost storage could be worked around from Icaro's side), but its security
problems had to be solved first. The spike's advice was to wait for upstream
fixes and re-test the two blockers (CEF keeps its profile; WKWebView grants
pointer lock to a real click) on a later Deno release.

## What wasn't tried

- A real mouse or keyboard, a gamepad, XR, and listening to the sound.
- An engine client joining a server, a room through any lobby, WebRTC between
  two machines, and client and server in one executable.
- Windows, Linux and Intel macOS at run time (WebView builds for Windows and
  Linux were cross-built from macOS but not run); CEF cross-builds.
- Developer ID signing, notarisation, auto-update.
