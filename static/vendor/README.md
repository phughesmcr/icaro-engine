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
- libopenmpt:
  [chiptune3-0.8.10.tgz](https://registry.npmjs.org/chiptune3/-/chiptune3-0.8.10.tgz)
  (`libopenmpt.worklet.js`, not minified further, and `LICENSE`, chiptune3's MIT
  licence). The file reports libopenmpt 0.8.10, revision 25841. The other
  licence texts cover what is compiled into it. The tarball holds none of them:
  - `LICENSE-libopenmpt` and `LICENSE-miniz` are `LICENSE` and
    `include/miniz/LICENSE` from
    [libopenmpt 0.8.10's source](https://lib.openmpt.org/files/libopenmpt/src/libopenmpt-0.8.10+release.makefile.tar.gz)
    (SHA-256
    `95073a10d33d0ed4352f41b68edccb9636002d2626f9fd2e00b191fcaabdd876`).
  - `LICENSE-tinyfft` is
    [TinyFFT's at 1d1be6c](https://raw.githubusercontent.com/ryuhei-mori/tinyfft/1d1be6ca7027324631024fc444b8868d779e37b2/LICENSE).
    libopenmpt's `TinyFFT.cpp` adapts it.
  - `LICENSE-emscripten` and `LICENSE-musl` are
    [Emscripten's](https://raw.githubusercontent.com/emscripten-core/emscripten/6.0.12/LICENSE)
    and
    [its musl libc's](https://raw.githubusercontent.com/emscripten-core/emscripten/6.0.12/system/lib/libc/musl/COPYRIGHT)
    at 6.0.12.
  - `LICENSE-llvm` is
    [the licence of its copy of LLVM's libc++](https://raw.githubusercontent.com/emscripten-core/emscripten/6.0.12/system/lib/libcxx/LICENSE.TXT),
    also at 6.0.12.

  **Not confirmed:** which Emscripten release built the file. The npm package's
  commit isn't in chiptune's GitHub repository.

  Both `deno.json` files map `libopenmpt` to this copy. Nothing under Deno
  imports it (only the page does, once it finds a tracker file), so the server
  image, which has no `static/vendor/`, doesn't need it.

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
| `chiptune3-0.8.10/libopenmpt.worklet.js` | `a4dc170ba5f5904d2c22af57b002287bee77c4f0cf29bdeab2846f2f7c7eadf2` |
| `chiptune3-0.8.10/LICENSE`               | `b2e433ae3e14c3059db428677d53280edd9d85dfb293851ba1fee9f8bc791c83` |
| `chiptune3-0.8.10/LICENSE-libopenmpt`    | `2c999e99533c10a347916a72e075bacf10fcedeff793bd90d41d812b46161da2` |
| `chiptune3-0.8.10/LICENSE-miniz`         | `0115478d567121238cf6cc1c0c361926cf07a49d9e4c9e66da97fac6a01646b3` |
| `chiptune3-0.8.10/LICENSE-tinyfft`       | `ab4745157c29f614a59c4a35841746ba6d4aa3d79ef39728c0bf6461e7e1747d` |
| `chiptune3-0.8.10/LICENSE-emscripten`    | `620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86` |
| `chiptune3-0.8.10/LICENSE-musl`          | `b870108ec5e7790e9f9919064f1b9421d62d5f9b0e6c230c6adf7ea2da62e97b` |
| `chiptune3-0.8.10/LICENSE-llvm`          | `539dd7aed86e8a4f12cbdd0e6c50c189c7d74847e4fecc64ce2c6ee3a01da38b` |

## Updating a version

Take the files from the new release's npm tarball, checked against the registry's
`dist.integrity`, into a folder named for that version. Then update the table
above, the import map's paths and integrity hashes
(`openssl dgst -sha384 -binary <file> | base64`), `THIRD_PARTY.md`, for zip.js
both `deno.json` files and `deno.lock`, and for libopenmpt both `deno.json`
files. For three, also check `server/browser_shim.js` and
`tests/three_r183_shaders.js`. For libopenmpt, also check what the new build
compiles in and its licences.
