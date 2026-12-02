- `base-content.md`, status line: step 1 (builder and the core files) is built:
  `tools/base/` writes a deterministic pak from `base/` (LibreQuake's palette
  and licence, `quake.rc`, a generated colormap) with `deno task base-build`
  into `<data>/icaro/id1/pak0.pak`, 19 KB of the 2 MiB budget. `pak.ts` pins its
  SHA-256 and exempts it from the modified check. Nothing loads the pak yet.
