// Origin: Icaro
//
// Edits the path map cannot make by moving paths: folder copies, regexes over
// folder names, file checks on folder contents, and paths built from a bare
// folder name. `file` is the old path; `find` is matched after the generic
// rewrite, and must occur `count` times.

export interface Patch {
  file: string;
  find: string;
  replace: string;
  count?: number;
}

const DOCKERFILE = "server/Dockerfile";
const DOCKERIGNORE = ".dockerignore";
const CHECK_IMAGE = "tools/check_container_image.sh";
const RUNTIME = ".github/workflows/runtime.yml";
const LAYER_GRAPH = "tools/layer_graph.js";

export const PATCHES: Patch[] = [
  // The room image. fetch_data.js is the only file the data stage needs
  // outside src/, and nothing under tools/ runs in the room.
  {
    file: DOCKERFILE,
    find: "COPY apps/room-server/deno.json server/\nCOPY gamedata/ gamedata/\n",
    replace:
      "COPY apps/room-server/deno.json apps/room-server/\nCOPY tools/fetch_data.js tools/\n",
  },
  {
    file: DOCKERFILE,
    find: "COPY server/ server/\n",
    replace: "COPY apps/room-server/ apps/room-server/\n",
  },
  {
    file: DOCKERFILE,
    find:
      "# Code that finds and fetches game data; it holds none itself.\nCOPY gamedata/ gamedata/\n",
    replace: "",
  },
  {
    file: DOCKERIGNORE,
    find: "!server/\n!src/\n!gamedata/\ngamedata/tests/\n",
    replace: "!apps/room-server/\n!src/\n!tools/fetch_data.js\n",
  },
  {
    file: DOCKERIGNORE,
    find: "server/tests/\n",
    replace: "apps/room-server/tests/\n",
  },
  {
    file: CHECK_IMAGE,
    find: "src/, and\n#    server/ and gamedata/ but their tests)",
    replace:
      "src/,\n#    apps/room-server/ but its tests, and tools/fetch_data.js)",
  },
  {
    file: CHECK_IMAGE,
    find: `[ "$top" = "deno.json deno.lock gamedata server src " ] ||`,
    replace: `[ "$top" = "apps deno.json deno.lock src tools " ] ||`,
  },
  {
    file: CHECK_IMAGE,
    find: "expected 'deno.json deno.lock gamedata server src '",
    replace: "expected 'apps deno.json deno.lock src tools '",
  },
  {
    file: CHECK_IMAGE,
    find:
      `gamedata=$(cd "$ctx/gamedata" && find . -type f | sed 's|^\\./||' | sort | tr '\\n' ' ')
	[ "$gamedata" = "console_log.ts data_dir.ts data_files.ts fetch_data.js game_data.ts " ] ||
		fail "$label: build context gamedata/ holds '$gamedata', expected only its five code files"`,
    replace:
      `outside=$(cd "$ctx" && find apps tools -mindepth 1 -maxdepth 1 | sort | tr '\\n' ' ')
	[ "$outside" = "apps/room-server tools/fetch_data.js " ] ||
		fail "$label: build context holds '$outside' under apps/ and tools/"`,
  },
  {
    file: CHECK_IMAGE,
    find: "server/decoy.pak server/decoy.PAK src/decoy.pak gamedata/decoy.pak",
    replace:
      "apps/room-server/decoy.pak apps/room-server/decoy.PAK src/decoy.pak tools/decoy.pak",
  },
  {
    file: CHECK_IMAGE,
    find: `server/cert.pem server/key.pem server/decoy.key server/decoy.crt \\
	server/.env .env; do`,
    replace: `apps/room-server/cert.pem apps/room-server/key.pem \\
	apps/room-server/decoy.key apps/room-server/decoy.crt \\
	apps/room-server/.env .env; do`,
  },
  {
    file: CHECK_IMAGE,
    find: `-f "$work/decoy/server/Dockerfile"`,
    replace: `-f "$work/decoy/apps/room-server/Dockerfile"`,
  },
  {
    file: RUNTIME,
    find:
      "smoke='^(src/|web/|base/|tools/formats/|tools/browser/|tools/vite/|vite\\.config\\.ts$|gamedata/)'",
    replace:
      "smoke='^(src/|apps/web/|content/base/|tools/client-build/|tools/formats/|tools/browser/|tools/vite/|vendor/|apps/headless/agent/|vite\\.config\\.ts$)'",
  },
  {
    file: RUNTIME,
    find:
      "image='^(src/|server/|\\.dockerignore$|tools/check_container_image\\.sh$|gamedata/)'",
    replace:
      "image='^(src/|apps/room-server/|\\.dockerignore$|tools/check_container_image\\.sh$|tools/fetch_data\\.js$)'",
  },
  // The layer tool walks src/ and the apps.
  {
    file: LAYER_GRAPH,
    find: `const OPTIONAL_DIRS = ["gamedata", "lobby"];`,
    replace: `const OPTIONAL_DIRS = ["apps", "server", "gamedata", "lobby"];`,
  },
  {
    file: LAYER_GRAPH,
    find: `  "apps/room-server/tests",\n];`,
    replace: `  "apps/room-server/tests",
  "apps/headless/tests",
  "apps/edge",
  "apps/web/static",
  "apps/web/tests",
  "apps/web/sw.js",
];`,
  },
  {
    file: LAYER_GRAPH,
    find: `  walk("src");\n  walk("server");\n`,
    replace: `  walk("src");\n`,
  },
  // paths built from a bare folder name
  {
    file: "web/tests/manifest_test.js",
    find: `new URL("base", root)`,
    replace: `new URL("content/base", root)`,
  },
  {
    file: "web/tests/client_build_test.js",
    find: `new URL("base", root)`,
    replace: `new URL("content/base", root)`,
  },
  {
    file: "tools/dev/headless_child.ts",
    find: `new URL("base", ROOT)`,
    replace: `new URL("content/base", ROOT)`,
  },
  {
    file: "tools/browser/lib.js",
    find: `ROOT + "base"`,
    replace: `ROOT + "content/base"`,
    count: 2,
  },
  // The web app's own TypeScript sits under apps/web/src/, so the client build
  // takes that folder and static/, not the whole app, and the agent the page
  // imports from apps/headless/agent/.
  {
    file: "web/build/policy.js",
    find: 'export const CLIENT_DIRS = ["src/", "apps/web/static/"];',
    replace:
      'export const CLIENT_DIRS = [\n  "src/",\n  "apps/web/src/",\n  "apps/web/static/",\n  "apps/headless/agent/",\n  "vendor/",\n];',
  },
  {
    file: "web/build/bundle.js",
    find:
      'path.startsWith("src/") || path.startsWith(CLIENT_WEB + "static/vendor/");',
    replace:
      'path.startsWith("src/") || path.startsWith(CLIENT_WEB + "src/") ||\n    path.startsWith("apps/headless/agent/") ||\n    path.startsWith("vendor/");',
  },
  // The vendored libraries moved to vendor/: published builds, not our code,
  // kept byte for byte.
  {
    file: ".gitattributes",
    find: "static/vendor/** -text",
    replace: "vendor/** -text",
  },
  // Their own README's links, and the licence notes that point at them.
  {
    file: "web/static/vendor/README.md",
    find: "](../../../THIRD_PARTY.md)",
    replace: "](../THIRD_PARTY.md)",
  },
  {
    file: "web/static/vendor/README.md",
    find: "`web/tests/vendor_test.js`",
    replace: "`apps/web/tests/vendor_test.js`",
  },
  {
    file: "web/static/vendor/README.md",
    find: "has no `web/static/vendor/`",
    replace: "has no `vendor/`",
  },
  {
    file: "THIRD_PARTY.md",
    find: "web/static/vendor/",
    replace: "vendor/",
    count: 12,
  },
  // The vendored libraries are outside web/ now, so the import map's URLs climb
  // out of apps/web/ and no longer start with "./".
  {
    file: "web/index.html",
    find: "(static/vendor/README.md)",
    replace: "(vendor/README.md)",
  },
  {
    file: "tools/vite/plugins.ts",
    find: "static\\/vendor\\/README\\.md",
    replace: "vendor\\/README\\.md",
  },
  {
    file: ".gitattributes",
    find: "(static/vendor/README.md)",
    replace: "(vendor/README.md)",
  },
  {
    file: "web/tests/vendor_test.js",
    find: "// static/vendor/ holds",
    replace: "// vendor/ holds",
  },
  {
    file: "web/tests/vendor_test.js",
    find: 'url.startsWith("./")',
    replace: 'url.startsWith("../")',
    count: 2,
  },
  {
    file: "web/tests/vendor_test.js",
    find:
      '"./" + new URL(m[1], new URL(url, web)).href.slice(web.href.length),',
    replace:
      '"../../" + new URL(m[1], new URL(url, web)).href.slice(root.href.length),',
  },
  {
    file: "web/tests/vendor_test.js",
    find: 'await digest("SHA-384", "apps/web/" + url.slice(2))',
    replace: 'await digest("SHA-384", new URL(url, web).href)',
  },
  {
    file: "web/tests/vendor_test.js",
    find: 'const path = "apps/web/" + url.slice(2);',
    replace: "const path = new URL(url, web).href.slice(root.href.length);",
  },
  {
    file: "tests/platform/browser/intro_test.js",
    find: "/^\\.\\/static\\/vendor\\/zip\\.js-",
    replace: "/^\\.\\.\\/\\.\\.\\/vendor\\/zip\\.js-",
  },
  {
    file: "web/tests/client_build_test.js",
    find: '"../../../web/static/vendor/nipplejs-1.0.4/index.mjs",',
    replace: '"../../../vendor/nipplejs-1.0.4/index.mjs",',
  },
  // the dev server's URL for the page's entry, not its repository path
  {
    file: "tools/dev/browser_backend.js",
    find: 'fetch(origin + "/apps/web/src/main.ts")',
    replace: 'fetch(origin + "/src/main.ts")',
  },
  // the dev server builds the launcher art from the base content
  {
    file: "tools/vite/plugins.ts",
    find: 'fromRoot("./base")',
    replace: 'fromRoot("./content/base")',
    count: 2,
  },
  // Vite names a worklet's asset after its file, and two files are renamed.
  {
    file: "web/build/bundle.js",
    find: '"snd_waterfx_worklet",',
    replace: '"waterfx_worklet",',
  },
  {
    file: "web/build/bundle.js",
    find: '"snd_stream_worklet",',
    replace: '"stream_worklet",',
  },
  {
    file: "web/tests/client_build_test.js",
    find: "assets/snd_waterfx_worklet-c3.js",
    replace: "assets/waterfx_worklet-c3.js",
    count: 2,
  },
  {
    file: "web/tests/client_build_test.js",
    find: "assets/snd_stream_worklet-e5.js",
    replace: "assets/stream_worklet-e5.js",
    count: 2,
  },
  // Vite's root is apps/web/, so it serves /src/main.ts without an alias.
  {
    file: "vite.config.ts",
    find: 'clientFiles: ["../src/app/main.ts"],',
    replace: 'clientFiles: ["./src/main.ts"],',
  },
  {
    file: "vite.config.ts",
    find:
      '      {\n        find: /^\\/src\\/app\\/main\\.ts(?=$|\\?)/,\n        replacement: fromRoot("./apps/web/src/main.ts"),\n      },\n',
    replace: "",
  },
  {
    file: "vite.config.ts",
    find:
      "      // apps/web/index.html loads ../src/app/main.ts, which the browser asks for as\n      // /apps/web/src/main.ts. Everything it imports is outside Vite's root (web/),\n      // so it loads as /@fs/<checkout>/src/...; this alias is for the entry\n      // alone, so that a script importing another /src/ URL gets a 404 rather\n      // than a second copy of the module (tools/browser/lib.js devSrcUrl).\n",
    replace: "",
  },
  // Dev sessions name engine modules by their path under src/.
  {
    file: "tools/browser/lib.js",
    find: 'join(root, "web", "index.html")',
    replace: 'join(root, "apps", "web", "index.html")',
  },
  {
    file: "tools/dev/session_ops.js",
    find: 'engine("app/dev/" + module + ".ts")',
    replace: 'engine("../apps/headless/dev/" + module + ".ts")',
  },
  {
    file: "tools/dev/session_ops.js",
    find: 'engine("app/dev/guard.ts")',
    replace: 'engine("../apps/headless/dev/guard.ts")',
  },
  {
    file: "tools/dev/browser_backend.js",
    find: 'globalThis.__icaroDevSrc + "app/dev/view.ts"',
    replace: 'globalThis.__icaroDevSrc + "../apps/headless/dev/view.ts"',
  },
  // The starter game's QuakeC names Icaro's by a relative path.
  {
    file: "templates/game/qc/progs.src",
    find: "../../../base/qc/",
    replace: "../../../content/base/qc/",
    count: 4,
  },
  // The layer tool's global and Origin checks covered what is now in apps/.
  {
    file: "tools/layer_graph.js",
    find: 'if (f.startsWith("src/")) {',
    replace:
      'if (\n      f.startsWith("src/") || f.startsWith("apps/web/src/") ||\n      f.startsWith("apps/headless/")\n    ) {',
  },
  {
    file: "tools/layer_graph.js",
    find: 'if (!f.startsWith("src/")) continue;',
    replace:
      'if (\n      !f.startsWith("src/") && !f.startsWith("apps/web/src/") &&\n      !f.startsWith("apps/headless/")\n    ) continue;',
  },
  // Tests that name files or imports the rewrite cannot see.
  {
    file: "tests/deno_version_pin_test.js",
    find: '["./server"]',
    replace: '["./apps/room-server"]',
  },
  {
    file: "tests/core/progs/pr_exec_test.js",
    find: 'switchCases("pr_exec.ts",',
    replace: 'switchCases("exec.ts",',
  },
  {
    file: "tests/core/progs/pr_exec_test.js",
    find: 'switchCases("pr_exec_ext.ts",',
    replace: 'switchCases("exec_ext.ts",',
  },
  {
    file: "server/tests/dedicated_server_graph_test.js",
    find: "'import { cls } from \"../src/core/client/client.ts\";'",
    replace: "'import { cls } from \"../../src/client/session.ts\";'",
  },
  {
    file: "server/tests/dedicated_server_graph_test.js",
    find: "'const m = await import(\"../src/core/client/cl_main.ts\");'",
    replace: "'const m = await import(\"../../src/client/cl_main.ts\");'",
  },
  {
    file: "server/tests/dedicated_server_graph_test.js",
    find: "'export const v = () => import(\"../client/view.ts\");'",
    replace: "'export const v = () => import(\"../client/view/view.ts\");'",
  },
  {
    file: "server/tests/dedicated_server_graph_test.js",
    find:
      "'import { MAP_MAX_SIZE } from \"../src/core/agent/agent_limits.ts\";'",
    replace:
      "'import { MAP_MAX_SIZE } from \"../../apps/headless/agent/limits.ts\";'",
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: "/[\"'`][^\"'`\\n]*app\\/dev\\/[^\"'`\\n]*[\"'`]/",
    replace: "/[\"'`][^\"'`\\n]*headless\\/dev\\/[^\"'`\\n]*[\"'`]/",
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'file.startsWith("apps/web/src/") &&',
    replace: 'file.startsWith("apps/headless/") &&',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'write("src/app/dev/edit.ts"',
    replace: 'write("apps/headless/dev/edit.ts"',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'write("src/app/a.js"',
    replace: 'write("apps/headless/a.js"',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'write("src/app/b.js"',
    replace: 'write("apps/headless/b.js"',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: "'await import(\"./a.js\");\\n'",
    replace: "'await import(\"../../headless/a.js\");\\n'",
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: "'import \"../src/app/b.js\";\\n'",
    replace: "'import \"../headless/b.js\";\\n'",
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: '"const m = `../src/app/dev/${1}.ts`;\\n"',
    replace: '"const m = `../headless/dev/${1}.ts`;\\n"',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'write("server/other.js"',
    replace: 'write("apps/room-server/other.js"',
  },
  {
    file: "web/index.html",
    find: 'src="./src/main.ts"',
    replace: 'src="src/main.ts"',
  },
  {
    file: "web/tests/sw_test.js",
    find: '"/game/src/app/main.ts": "main",',
    replace: '"/game/src/main.ts": "main",',
  },
  {
    file: "web/tests/client_build_test.js",
    find: '"../../../src/app/main.ts",',
    replace: '"../../../apps/web/src/main.ts",',
  },
  {
    file: "base/tests/qc_test.js",
    find: '"../../../base/qc/" + f',
    replace: '"../../../content/base/qc/" + f',
  },
  {
    file: "tools/layer_graph.js",
    find:
      'if (from.startsWith("src/") === false && toLayer === "render") return true;',
    replace:
      'if (\n    !/^(src|apps\\/web\\/src|apps\\/headless\\/dev)\\//.test(from) &&\n    toLayer === "render"\n  ) return true;',
  },
  {
    file: "tools/tests/dev_run_test.js",
    find: 'await write("apps/headless/dev/edit.ts"',
    replace:
      'await write("src/empty.ts", "export {};\\n");\n    await write("apps/headless/dev/edit.ts"',
  },
  // the leak list is compared in sorted order
  {
    file: "tools/tests/dev_run_test.js",
    find:
      '      "names it: server/other.js",\n      "names it: src/app/a.js",\n      "names it: src/app/b.js",\n      "src/app/dev/edit.ts",\n      "apps/headless/dev/guard.ts",\n',
    replace:
      '      "apps/headless/dev/edit.ts",\n      "apps/headless/dev/guard.ts",\n      "names it: apps/headless/a.js",\n      "names it: apps/headless/b.js",\n      "names it: apps/room-server/other.js",\n',
  },
  // Untracked certificates and a bare folder list, which the rewrite skips.
  {
    file: "tools/room/room_bench.js",
    find: "server/cert.pem",
    replace: "apps/room-server/cert.pem",
    count: 2,
  },
  {
    file: "tools/room/room_bench.js",
    find: "server/key.pem",
    replace: "apps/room-server/key.pem",
    count: 2,
  },
  {
    file: "tools/browser/perf.js",
    find: '"--", "src", "web")',
    replace: '"--", "src", "apps", "vendor")',
  },
  // sw.js's SHELL holds site URLs, not repository paths: the page is at
  // apps/web/, so its entry is src/main.ts on the site.
  {
    file: "web/sw.js",
    find: '  "apps/web/src/main.ts",\n',
    replace: '  "src/main.ts",\n',
  },
  {
    file: "web/build/bundle.js",
    find: `'\\n  "' + CLIENT_BUNDLE + '",\\n',`,
    replace: `'\\n  "' + CLIENT_BUNDLE.slice(CLIENT_WEB.length) + '",\\n',`,
  },
  {
    file: "web/tests/sw_test.js",
    find: "apps/web/src/main.ts",
    replace: "src/main.ts",
    count: 5,
  },
  {
    file: "web/tests/client_build_test.js",
    find: `shell.includes('"' + CLIENT_BUNDLE + '"') === false,`,
    replace: `shell.includes('"src/main.ts"') === false,`,
  },
  // Tools that name the room server's folder in a glob or a regex.
  {
    file: "tools/dev/ref.ts",
    find: '"server/*.ts",',
    replace: '"apps/*.ts",',
  },
  {
    file: "tools/dev/ref.ts",
    find: '"server/*.js",',
    replace: '"apps/*.js",',
  },
  {
    file: "tools/worktree_setup.js",
    find: "/^server\\/[^/]+\\.pem$/",
    replace: "/^apps\\/room-server\\/[^/]+\\.pem$/",
  },
  {
    file: "tools/worktree_setup.js",
    find: '    "server",\n  ], mainRoot);',
    replace: '    "apps/room-server",\n  ], mainRoot);',
  },
  {
    file: "tools/worktree_setup.js",
    find: "server/*.pem",
    replace: "apps/room-server/*.pem",
    count: 2,
  },
  {
    file: "tools/worktree_setup.js",
    find: "--directory -- server`",
    replace: "--directory -- apps/room-server`",
  },
  {
    file: "tools/tests/worktree_setup_test.js",
    find: '"server/',
    replace: '"apps/room-server/',
    count: 6,
  },
  {
    file: "tools/check_container_image.sh",
    find:
      "web/static/pak0.pak web/static/id1/pak0.pak web/static/rerelease/id1/pak0.pak",
    replace:
      "apps/web/static/pak0.pak apps/web/static/id1/pak0.pak \\\n\tapps/web/static/rerelease/id1/pak0.pak",
  },
  {
    file: "web/build/build.js",
    find: '" MiB in web/dist/ (build "',
    replace: '" MiB in apps/web/dist/ (build "',
  },
  // the barrel goes (barrel.ts) and comParse takes its default with it
  {
    file: "src/core/common/common.ts",
    find:
      ` * Core common utilities facade re-exporting high-fan-in \`sizebuf.ts\`,
 * \`parse.ts\`, \`con_print.ts\`, \`msg.ts\`/\`msg_io.ts\`, and \`com_args.ts\`
 * primitives, plus \`comParse\`, \`comInit\`, and \`comCheckRegistered\`.`,
    replace:
      ` * Engine start-up: \`comInit\`'s cvars and the registered-version check.`,
  },
  {
    file: "src/core/common/parse.ts",
    find: `import type { ParseState } from "./tokenize_state.ts";`,
    replace:
      `import { type ParseState, parseState } from "./tokenize_state.ts";`,
  },
  {
    file: "src/core/common/parse.ts",
    find: ` * remaining unparsed tail, or \`null\` at EOF.
 */
export function comParse(
  data: string | null | undefined,
  state: ParseState,`,
    replace:
      ` * remaining unparsed tail, or \`null\` at EOF. \`state\` defaults to the ambient
 * \`parseState\`.
 * @see WinQuake/common.c COM_Parse
 */
export function comParse(
  data: string | null | undefined,
  state: ParseState = parseState,`,
  },
  {
    file: "src/core/common/parse_state.ts",
    find: `shared by \`comParse\` (\`common.ts\`).`,
    replace: `shared by \`comParse\` (\`tokenize.ts\`).`,
  },
];
