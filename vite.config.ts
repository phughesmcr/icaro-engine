import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const rootDir = fileURLToPath(new URL("./", import.meta.url));
const distAssetsDir = resolve(rootDir, "cloudflare/client/dist/assets");
const fromRoot = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * Adapts `index.html` for Vite:
 * - Strips the dev-only `<script type="importmap">` (and its comment) so Vite
 *   resolves bare specifiers directly and the production page has zero inline
 *   `<script>` tags. Source `index.html` keeps it as the list of vendored
 *   libraries and their integrity hashes.
 * - During builds, preserves `static/*` and `manifest.webmanifest` `<link>`
 *   hrefs at their canonical paths; `cloudflare/client/build.js` copies those
 *   git-tracked allowlisted files directly into `dist/`.
 */
function icaroHtmlPlugin(): Plugin {
  let isBuild = false;
  return {
    name: "icaro-html",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let out = html.replace(
          /\s*<!--(?:(?!-->)[\s\S])*?static\/vendor\/README\.md(?:(?!-->)[\s\S])*?-->\s*<script type="importmap">[\s\S]*?<\/script>/i,
          "",
        ).replace(
          /\s*<script type="importmap">[\s\S]*?<\/script>/i,
          "",
        );
        if (isBuild) {
          out = out.replace(
            /\bhref="(static\/[^"]+|manifest\.webmanifest)"/g,
            'data-icaro-static-href="$1"',
          );
        }
        return out;
      },
    },
  };
}

function icaroHtmlRestorePlugin(): Plugin {
  let isBuild = false;
  return {
    name: "icaro-html-restore",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (!isBuild) return html;
        return html.replace(
          /\bdata-icaro-static-href="([^"]+)"/g,
          'href="$1"',
        );
      },
    },
  };
}

/**
 * Bundles `src/platform/browser/bgm_tracker_worklet.js` as a standalone
 * content-hashed AudioWorklet chunk with sourcemaps and rewrites the URL in
 * `bgm_tracker.ts` during production builds, while keeping unbundled ESM
 * working under the dev server and Deno tests.
 */
function icaroAudioWorkletPlugin(): Plugin {
  let isBuild = false;
  let workletRefId: string | null = null;
  const workletId = fromRoot("./src/platform/browser/bgm_tracker_worklet.js");
  return {
    name: "icaro-audio-worklet",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    buildStart() {
      if (!isBuild) return;
      workletRefId = this.emitFile({
        type: "chunk",
        id: workletId,
        name: "bgm_tracker_worklet",
      });
    },
    transform(code, id) {
      if (!isBuild || workletRefId === null) return null;
      if (
        !id.replaceAll("\\", "/").endsWith(
          "src/platform/browser/bgm_tracker.ts",
        )
      ) {
        return null;
      }
      const needle =
        'new URL("./bgm_tracker_worklet.js", import.meta.url).href';
      if (!code.includes(needle)) return null;
      return {
        code: code.replace(
          needle,
          `import.meta.ROLLUP_FILE_URL_${workletRefId}`,
        ),
        map: null,
      };
    },
  };
}

export default defineConfig({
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
    icaroAudioWorkletPlugin(),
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
        replacement: fromRoot("./static/vendor/nipplejs-1.0.4/index.mjs"),
      },
      {
        find: "@zip.js/zip.js",
        replacement: fromRoot(
          "./static/vendor/zip.js-2.25.0/zip-core-external.min.js",
        ),
      },
      {
        find: "libopenmpt",
        replacement: fromRoot(
          "./static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
        ),
      },
    ],
  },
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        // Vite's worker sub-build computes relative sourcemap paths from a
        // temporary dist/assets/ depth instead of cloudflare/client/dist/assets/.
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
    outDir: "cloudflare/client/dist",
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    target: "es2022",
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
  },
});
