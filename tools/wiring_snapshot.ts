// Web-only tooling, no C source.
//
// What is wired into the engine's port records once a root has loaded its
// imports and called its compose (docs/design/stage-2-wiring.md, "Proving the
// gate"). tools/wiring_snapshot.txt is the committed baseline: a change to
// wiring must leave this output equal to it.
//
//   deno run --allow-read --allow-env --allow-run=deno tools/wiring_snapshot.ts \
//     | diff tools/wiring_snapshot.txt -
//
// Each root runs in its own process, because module state is per process:
// copy every record's defaults, import what the root imports (not the root,
// whose own body would start the program), call the root's compose, read the
// records, and only then import the rest of src/ to name the values.
//
// A member prints as `default`, as the `module#export` that is `===` its value,
// or as `inline` with a hash of the function's source. Values are compared by
// identity, so a provided primitive that equals its default prints `default`.
// State outside the records, such as the net transports and the renderer a
// compose creates, is not printed.

import { parse } from "@babel/parser";

const REPO = new URL("../", import.meta.url);

interface Root {
  /** The root's own file, whose imports are loaded. */
  path: string;
  /** Calls the root's compose as the root does; main and intro have none. */
  compose?: () => Promise<unknown>;
}

/**
 * The roots that import engine modules. apps/lobby and apps/edge do not. No
 * client game is passed: none of it goes into a record.
 */
const ROOTS: Readonly<Record<string, Root>> = {
  page: {
    path: "apps/web/src/engine_start.ts",
    compose: async () => {
      const page = await import("../apps/web/src/compose.ts");
      page.composePagePorts();
      page.composePage(null);
    },
  },
  worker: {
    path: "apps/web/src/server_worker.ts",
    compose: async () =>
      (await import("../apps/web/src/compose_worker.ts")).composeWorker(),
  },
  room: {
    path: "apps/room-server/game_server.ts",
    compose: async () => {
      const room = await import("../apps/room-server/compose.ts");
      room.composeRoomConsoleLog(".");
      room.composeRoomServer();
    },
  },
  headless: {
    path: "apps/headless/host.ts",
    compose: async () =>
      (await import("../apps/headless/compose.ts"))
        .composeHeadless(null, true, null),
  },
  // headlessInit as an entry with the join menu calls it
  netplay: {
    path: "tools/netplay/client_child.ts",
    compose: async () => {
      const { joinMenuPorts } = await import("../src/ui/menu/join.ts");
      (await import("../apps/headless/compose.ts"))
        .composeHeadless(null, true, joinMenuPorts);
    },
  },
  main: { path: "apps/web/src/main.ts" },
  intro: { path: "apps/web/src/intro.ts" },
};

type Module = Record<string, unknown>;

/** [name, module, read]: one record, list or slot that wiring writes. */
// deno-lint-ignore no-explicit-any -- each reads its own module's exports
const RECORDS: readonly [string, string, (m: any) => unknown][] = [
  ["inWebPort", "platform/ports/in_web_port", (m) => m.inWebPort],
  ["touchPort", "platform/ports/touch_port", (m) => m.touchPort],
  ["inputDriver", "platform/ports/input_port", (m) => m.inputDriverRecord()],
  ["netPort", "net/framing", (m) => m.netPort],
  ["progsDeps", "vm/progs", (m) => m.progsDeps],
  ["edictDeps", "vm/edict", (m) => m.edictDeps],
  ["svMainDeps", "server/server_init", (m) => m.svMainDeps],
  ["hostCmdDeps", "host/commands/deps", (m) => m.hostCmdDeps],
  ["hostServerCmds", "host/commands/deps", (m) => m.hostServerCmds],
  ["serverCmdDeps", "server/commands/deps", (m) => m.serverCmdDeps],
  ["playerDeps", "server/player", (m) => m.playerDeps],
  ["serverFrameDeps", "server/server_frame", (m) => m.serverFrameDeps],
  ["autosaveDeps", "server/autosave", (m) => m.autosaveDeps],
  ["monsterMoveDeps", "server/monster_move", (m) => m.monsterMoveDeps],
  ["worldDeps", "server/world", (m) => m.worldDeps],
  ["localServerDeps", "host/local_server", (m) => m.localServerDeps],
  ["bspExternalDeps", "sim/model/bsp_external", (m) => m.bspExternalDeps],
  ["aliasDeps", "sim/model/alias", (m) => m.aliasDeps],
  ["svGame", "server/server_init", (m) => m.svGame],
  ["clientHostCalls", "client/host_calls", (m) => m.clientHostCalls],
  ["csqcWorldCalls", "client/csqc/world_calls", (m) => m.csqcWorldCalls],
  ["csqcDraw", "client/csqc/draw_calls", (m) => m.csqcDraw],
  ["clientEffects", "client/effect_calls", (m) => m.clientEffects],
  ["clientScreen", "client/screen_calls", (m) => m.clientScreen],
  ["serverSkill", "vm/progs_state", (m) => m.serverSkill],
  [
    "hostHiddenPort",
    "platform/ports/host_hidden_port",
    (m) => m.hostHiddenPort,
  ],
  ["conDebugPort", "platform/ports/condebug_port", (m) => m.conDebugPort],
  [
    "csprogsCachePort",
    "platform/ports/csprogs_cache_port",
    (m) => m.csprogsCachePort,
  ],
  ["storagePort", "platform/ports/userdata_port", (m) => m.storagePort],
  [
    "userdataDriver",
    "platform/ports/userdata_port",
    (m) => m.userdataDriverRecord(),
  ],
  ["uriPort", "platform/ports/uri_port", (m) => m.uriPort],
  ["shellPort", "platform/ports/shell_port", (m) => m.shellPort],
  ["audioPort", "platform/ports/audio_port", (m) => m.audioPort],
  ["audioDriver", "platform/ports/audio_port", (m) => m.audioDriverRecord()],
  ["vidDriver", "platform/vid_state", (m) => m.vidDriverRecords().video],
  [
    "vidContextLoss",
    "platform/vid_state",
    (m) => m.vidDriverRecords().contextLoss,
  ],
  [
    "vidContextRestoredHooks",
    "platform/vid_state",
    (m) => m.vidDriverRecords().contextRestored,
  ],
  ["vidXR", "platform/vid_state", (m) => m.vidDriverRecords().xr],
  ["vidXRHudGetter", "platform/vid_state", (m) => m.vidDriverRecords().xrHud],
  ["rBound", "render/bound", (m) => m.rBound],
  ["modelLoaders", "sim/model/known", (m) => m.defaultModelCache.loaders],
  ["sysErrorDisplay", "platform/sys", (m) => m.sysErrorDisplayHook()],
  ["comHostError", "net/sizebuf", (m) => m.comHostErrorHook()],
  [
    "urlMenuPages",
    "platform/ports/url_config_port",
    (m) => m.urlCfgMenuPageState().pages,
  ],
  [
    "urlMenuPageListeners",
    "platform/ports/url_config_port",
    (m) => m.urlCfgMenuPageState().listeners,
  ],
];

function load(path: string): Promise<Module> {
  return import(new URL(path, REPO).href);
}

/** A shallow copy, so that later writes to the record don't show in it. */
function copy(value: unknown): unknown {
  if (Array.isArray(value)) return [...value];
  if (value !== null && typeof value === "object") return { ...value };
  return value;
}

/** The files `path` imports at run time, in source order. */
function importsOf(path: string): string[] {
  const ast = parse(Deno.readTextFileSync(new URL(path, REPO)), {
    sourceType: "module",
    plugins: ["typescript"],
  });
  const out: string[] = [];
  for (const node of ast.program.body) {
    let specifier: string;
    if (node.type === "ImportDeclaration") {
      if (node.importKind === "type") continue;
      const specifiers = node.specifiers;
      if (
        specifiers.length > 0 &&
        specifiers.every((s) =>
          s.type === "ImportSpecifier" && s.importKind === "type"
        )
      ) continue;
      specifier = node.source.value;
    } else if (
      (node.type === "ExportAllDeclaration" ||
        node.type === "ExportNamedDeclaration") &&
      node.exportKind !== "type" && node.source
    ) {
      specifier = node.source.value;
    } else {
      continue;
    }
    if (specifier.startsWith(".")) {
      out.push(
        new URL(specifier, new URL(path, REPO)).href.slice(REPO.href.length),
      );
    }
  }
  return out;
}

/** Every module under src/ that Deno can evaluate, sorted. */
function sourceFiles(dir = "src/"): string[] {
  const out: string[] = [];
  for (const entry of Deno.readDirSync(new URL(dir, REPO))) {
    const path = dir + entry.name;
    if (entry.isDirectory) out.push(...sourceFiles(path + "/"));
    else if (
      path.endsWith(".ts") && !path.endsWith(".d.ts")
    ) out.push(path);
  }
  return out.sort();
}

function sourceHash(fn: unknown): string {
  let hash = 0x811c9dc5;
  for (const c of String(fn)) {
    hash = Math.imul(hash ^ c.charCodeAt(0), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function describe(
  value: unknown,
  initial: unknown,
  names: ReadonlyMap<unknown, string>,
): string {
  if (value === initial) return "default";
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object" && typeof value !== "function") {
    return JSON.stringify(value);
  }
  const name = names.get(value);
  if (name !== undefined) return name;
  return typeof value === "function" ? "inline " + sourceHash(value) : "inline";
}

/** One line per member; an unnamed object or list prints its own members. */
function print(
  label: string,
  value: unknown,
  initial: unknown,
  names: ReadonlyMap<unknown, string>,
  depth: number,
): void {
  if (
    value !== null && typeof value === "object" && depth < 2 &&
    (depth === 0 || (value !== initial && !names.has(value))) &&
    (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
  ) {
    const before = (initial ?? {}) as Module;
    const keys = Object.keys(value);
    if (keys.length === 0) console.log(`${label}: empty`);
    for (const key of keys) {
      print(
        `${label}.${key}`,
        (value as Module)[key],
        before[key],
        names,
        depth + 1,
      );
    }
    return;
  }
  console.log(`${label}: ${describe(value, initial, names)}`);
}

async function snapshot(root: string): Promise<void> {
  const defaults: unknown[] = [];
  for (const [, module, read] of RECORDS) {
    defaults.push(copy(read(await load(`src/${module}.ts`))));
  }

  const { path: rootPath, compose } = ROOTS[root];
  for (const path of importsOf(rootPath)) await load(path);
  await compose?.();

  const values: unknown[] = [];
  for (const [, module, read] of RECORDS) {
    values.push(copy(read(await load(`src/${module}.ts`))));
  }

  const names = new Map<unknown, string>();
  for (const path of sourceFiles()) {
    const module = await load(path);
    for (const [key, value] of Object.entries(module)) {
      if (
        value !== null &&
        (typeof value === "object" || typeof value === "function") &&
        !names.has(value)
      ) names.set(value, `${path.slice(4, -3)}#${key}`);
    }
  }

  console.log(`## ${root} (${rootPath})`);
  for (let i = 0; i < RECORDS.length; i++) {
    print(RECORDS[i][0], values[i], defaults[i], names, 0);
  }
}

if (Deno.args.length === 1) {
  await snapshot(Deno.args[0]);
  Deno.exit(0); // a module's timers or ports would keep the process alive
} else {
  for (const root of Object.keys(ROOTS)) {
    const { success, stdout } = await new Deno.Command("deno", {
      args: [
        "run",
        "--quiet",
        "--allow-read",
        "--allow-env",
        import.meta.filename!,
        root,
      ],
      stderr: "inherit",
    }).output();
    if (!success) throw new Error("wiring_snapshot: " + root + " failed");
    await Deno.stdout.write(stdout);
  }
}
