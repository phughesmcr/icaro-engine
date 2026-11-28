# Vendored browser libraries

Published npm builds, byte for byte, that `index.html`'s import map loads, so the
page needs no CDN for them. [THIRD_PARTY.md](../../THIRD_PARTY.md) lists their
licences. `.gitattributes` keeps git from rewriting them.
`tests/vendor_test.js` checks each file against the SHA-256 below, and each
module against its import-map integrity hash.

## Sources

Each npm tarball's sha512 matched the registry's `dist.integrity`.

- three:
  [three-0.183.0.tgz](https://registry.npmjs.org/three/-/three-0.183.0.tgz)
  (`build/`, `LICENSE`)
- nipplejs:
  [nipplejs-1.0.4.tgz](https://registry.npmjs.org/nipplejs/-/nipplejs-1.0.4.tgz)
  (`dist/index.mjs`, already minified). The tarball has no licence file, so
  `LICENSE` is
  [the v1.0.4 tag's](https://raw.githubusercontent.com/yoannmoinet/nipplejs/v1.0.4/LICENSE).
  `index.mjs` names a source map that isn't vendored; only developer tools ask
  for it.
- zip.js:
  [zip.js-2.25.0.tgz](https://registry.npmjs.org/@zip.js/zip.js/-/zip.js-2.25.0.tgz)
  (`dist/`, `LICENSE`). zip.js fetches `zip-module.wasm` from beside itself when
  the browser can't inflate natively. Its web worker script isn't vendored:
  `src/librequake.js` turns workers off. Under Deno, `deno.json` still imports
  the same bytes from jsDelivr, pinned in `deno.lock`. The wasm is built from
  [zlib-streams](https://github.com/gildas-lormeau/zlib-streams);
  `LICENSE-zlib-streams` is
  [its licence at ff804b0](https://raw.githubusercontent.com/gildas-lormeau/zlib-streams/ff804b00e19b92715b86951c6847dc4ae65f6f87/LICENSE)
  (zip.js doesn't say which commit it built).

## SHA-256

| File                                     | SHA-256                                                            |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `three-0.183.0/three.module.min.js`      | `e3ec4d5d223c0119f754150a3d9deef16139074ea17b073e93bbce315ad16eda` |
| `three-0.183.0/three.core.min.js`        | `c5f69a04c70de8c95152040c286a3c8a0489603b019dfd61b34c451e3371c4fd` |
| `three-0.183.0/LICENSE`                  | `8b378ebe60e2fe500158cb0ac71cb5e8b7d92953c2abcc63a0eb90499653b5bc` |
| `nipplejs-1.0.4/index.mjs`               | `6539da3ea8457a15e1b251ddd8b418847f8eadaa62bd3a37f141877ff23c4700` |
| `nipplejs-1.0.4/LICENSE`                 | `937bcca2f361c5da4d8206e33aafccb61ae8d98926c7bfa12f056de9c30e304c` |
| `zip.js-2.25.0/zip-core-external.min.js` | `d67a5754897c6f08f60015b7bdb60a837c709c96f2f04e2f750465a348213f8d` |
| `zip.js-2.25.0/zip-module.wasm`          | `1ebaf6e62f247a005189493097f460bc9050f248755c55ecba34fd54257a6bb2` |
| `zip.js-2.25.0/LICENSE`                  | `1b7ebc8d7889ed25491484ab2b102370742ca6c0b26650a0c62cc2269b579b84` |
| `zip.js-2.25.0/LICENSE-zlib-streams`     | `51f93b17de204652f05a0a97cd12fb3b914ed364c2721522c90e2941eec30556` |

## Updating a version

Take the files from the new release's npm tarball, checked against the registry's
`dist.integrity`, into a folder named for that version. Then update the table
above, the import map's paths and integrity hashes
(`openssl dgst -sha384 -binary <file> | base64`), `THIRD_PARTY.md`, and for
zip.js both `deno.json` files and `deno.lock`. For three, also check
`server/browser_shim.js` and `tests/three_r183_shaders.js`.
