- `architecture-plan.md`, Status (Phase 7): step 7.16 is done. `MAX_DATAGRAM` is
  64000, QuakeSpasm's and Ironwail's, so the loopback client's datagram and
  `sv.datagram` hold a big map's frame; network clients keep `DATAGRAM_MTU`
  (1400) and their drivers' limits. The loopback queue takes one datagram of the
  full size.
- `fidelity-baseline-2026-12.md`, F14: fixed. A headless tour that fires the
  triggers of `ad_magna`, `ad_swampy` and `ad_tears` printed `packet overflow`
  26, 12 and 21 times before and none after; the largest datagram was 8361
  bytes. Save, load and a changelevel on two of them printed none either.
- `port-review.md`, fix status (`MAX_DATAGRAM` stays 4096, the datagram size
  entry): `MAX_DATAGRAM` is now 64000.
