- `audit/compat-standard.md`, Finding 9: stored tracks and the service worker's
  offline music cover every format that plays. Stored tracker tracks are read
  from their file, as the client build's CSP blocks `fetch()` of a `blob:` URL.
  The tracker player was checked under that CSP (`wrangler dev`): its worklet
  loaded and played a test MOD with no policy violation (output level measured,
  audio not listened to; no UMX, S3M, XM or IT file, and not the deployed site).
  Remove "stored and offline tracks are still `.ogg` and `.mp3` only" and "the
  tracker player wasn't tried under the client build's CSP".
- `mobile-roadmap.md`, Status: the player's stored tracks and the service
  worker's offline music (#232) take every format that plays; no mobile browser
  was tried.
