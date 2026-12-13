import { relative, resolve } from "node:path";
import { defineConfig } from "vite";
import {
  distAssetsDir,
  fromRoot,
  icaroArtPlugin,
  icaroAudioWorkletPlugin,
  icaroBasePakPlugin,
  icaroEnginePreloadPlugin,
  icaroGameDataPlugin,
  icaroHtmlPlugin,
  icaroHtmlRestorePlugin,
  rootDir,
} from "./tools/vite/plugins.ts";

export default defineConfig({
  // web/ is what the site serves at its root (index.html, sw.js, the manifest
  // and static/); the page's modules are in src/, outside it
  root: fromRoot("./web"),
  cacheDir: fromRoot("./node_modules/.vite"),
  base: "./",
  // No SPA fallback: a missing file must be a 404, as from the client Worker
  // (not_found_handling "none"). The engine probes for loose game files
  // before its paks, and index.html served for a missing maps/*.bsp would be
  // read as the map.
  appType: "mpa",
  publicDir: false,
  plugins: [
    icaroHtmlPlugin(),
    icaroHtmlRestorePlugin(),
    icaroEnginePreloadPlugin(),
    icaroAudioWorkletPlugin(),
    // before the data folder, whose pak may be an older build
    icaroBasePakPlugin(),
    // before the data folder, which a loose file of the same name is in
    icaroArtPlugin(),
    icaroGameDataPlugin(),
  ],
  resolve: {
    alias: [
      // web/index.html loads ../src/app/main.ts, which the browser asks for as
      // /src/app/main.ts. Everything it imports is outside Vite's root (web/),
      // so it loads as /@fs/<checkout>/src/...; this alias is for the entry
      // alone, so that a script importing another /src/ URL gets a 404 rather
      // than a second copy of the module (tools/browser/lib.js devSrcUrl).
      {
        find: /^\/src\/app\/main\.ts(?=$|\?)/,
        replacement: fromRoot("./src/app/main.ts"),
      },
      // Route bare "three" to three/webgpu so Vite never bundles the unused
      // legacy WebGLRenderer + GLSL ShaderLib alongside WebGPURenderer + TSL.
      {
        find: /^three$/,
        replacement: fromRoot("./node_modules/three/build/three.webgpu.js"),
      },
      {
        find: "nipplejs",
        replacement: fromRoot("./web/static/vendor/nipplejs-1.0.4/index.mjs"),
      },
      {
        find: "@zip.js/zip.js",
        replacement: fromRoot(
          "./web/static/vendor/zip.js-2.25.0/zip-core-external.min.js",
        ),
      },
      {
        find: "libopenmpt",
        replacement: fromRoot(
          "./web/static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
        ),
      },
    ],
  },
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        // Vite's worker sub-build computes relative sourcemap paths from a
        // temporary dist/assets/ depth instead of web/dist/assets/.
        // Rebase real repository files onto distAssetsDir so Client_SourceMap
        // verifies every worker input identically to main chunks.
        sourcemapPathTransform(rel) {
          const abs = resolve(rootDir, rel.replace(/^(\.\.\/)+/, ""));
          return relative(distAssetsDir, abs).replaceAll("\\", "/");
        },
      },
    },
  },
  build: {
    // Relative to root (web/): the dev server's dependency scan skips the
    // output folder by this name, which an absolute path wouldn't match.
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    target: "es2026",
    // Vite's CSS minifier names no ES year after 2025 and would take
    // build.target; "esnext" keeps the CSS as written.
    cssTarget: "esnext",
    // Native modulepreload at build.target. Skips the entry polyfill;
    // the dynamic-import helper checks support at runtime instead.
    modulePreload: { polyfill: false },
    // Gzip of the three and engine chunks dominates the build.
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "three",
              test: /node_modules\/three\//,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    // Setting allow disables the workspace search. deno.json's workspace
    // field would allow this repo from root web/; name it here.
    fs: { allow: [rootDir] },
    // Relative to root (web/). The intro entry only: engine_start is the
    // rest of the graph.
    warmup: {
      clientFiles: ["../src/app/main.ts"],
    },
  },
});
