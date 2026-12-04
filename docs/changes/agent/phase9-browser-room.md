- `architecture-plan.md`, Phase 9, step 9.6: done. `deno task netplay-browser`
  plays a browser-hosted room with a host page and a guest page at 100 ms and
  5 % loss, and reports the guest as the 9.4 harness does
  (`tools/netplay/README.md`).
- Audit finding S2 and `design/browser-hosted-rooms.md`, "Hidden host": checked
  by that task in desktop headless Chromium (2026-12-04): with the host page
  hidden for 60 s the guest stayed in the game, server time kept the wall
  clock, snapshots came at 19 a second with gaps up to 169 ms, and the guest's
  mean prediction error was about twice that with the host shown. Phones are
  still unchecked (9.15).
