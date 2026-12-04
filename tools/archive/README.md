# tools/archive

Finished spikes and probes, kept because docs cite their code and results. No
task, test or CI job runs them.

- `webrtc_spike/`: the WebRTC spike for `docs/design/browser-hosted-rooms.md` (one
  static page; see its `index.html`).
- `do_cpu_probe/`: the throwaway Durable Object Worker that measured CPU limits
  for `docs/archive/always-on-hosting.md`. Run `wrangler` only from inside its folder.
