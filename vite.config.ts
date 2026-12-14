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
  // apps/web/ is what the site serves at its root (index.html, sw.js, the manifest
  // and static/); the page's modules are in src/, outside it
  root: fromRoot("./apps/web"),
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
      // Route bare "three" to three/webgpu so Vite never bundles the unused
      // legacy WebGLRenderer + GLSL ShaderLib alongside WebGPURenderer + TSL.
      {
        find: /^three$/,
        replacement: fromRoot("./node_modules/three/build/three.webgpu.js"),
      },
      {
        find: "nipplejs",
        replacement: fromRoot("./vendor/nipplejs-1.0.4/index.mjs"),
      },
      {
        find: "@zip.js/zip.js",
        replacement: fromRoot(
          "./vendor/zip.js-2.25.1/zip-core-external.min.js",
        ),
      },
      // deno.json maps Miski to JSR's npm build, which deno install puts in
      // node_modules under that name (.npmrc names the registry)
      {
        find: "@phughesmcr/miski",
        replacement: "@jsr/phughesmcr__miski",
      },
      {
        find: "libopenmpt",
        replacement: fromRoot(
          "./vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
        ),
      },
    ],
  },
  // Miski is served from node_modules as it is, not prebundled: the dep
  // cache's hash doesn't cover deno.lock, so a Miski bump would leave the old
  // version prebundled in node_modules/.vite. Its packages are plain ESM.
  // Both names: the import's, and the alias's that node_modules holds.
  optimizeDeps: {
    exclude: ["@phughesmcr/miski", "@jsr/phughesmcr__miski"],
  },
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        // Vite's worker sub-build computes relative sourcemap paths from a
        // temporary dist/assets/ depth instead of apps/web/dist/assets/.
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
    // Relative to root (apps/web/): the dev server's dependency scan skips the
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
    // Relative to root (apps/web/). The intro entry only: engine_start is the
    // rest of the graph.
    warmup: {
      clientFiles: ["./src/main.ts"],
    },
  },
});
