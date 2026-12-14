// The nomonsters save guards (Ironwail host_cmd.c): save is refused while the
// current map was spawned with nomonsters, and load turns the cvar off so the
// loaded game keeps its monsters.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
await import("../../src/render/world_surfaces.ts");
const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const zone = await import("../../src/console/memory_init.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const pr_edict = await import("../../src/vm/edict.ts");
const server = await import("../../src/server/state.ts");
const rules = await import("../../src/sim/rules_cvars.ts");
const client = await import("../../src/client/session.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");

const printed = [];

function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.memoryInit();
cmd.cbufInit();
cmd.cmdInit();
hostInitCommands(quakeGame);
common.conSetPrintFunctions(() => {}, () => {});
if (cvar.cvarFindVar("nomonsters") === null) {
  cvar.cvarRegisterVariable(pr_edict.nomonsters);
}

common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

Deno.test("save is refused while the map was spawned with nomonsters", () => {
  const oldActive = server.sv.active;
  const oldNomonsters = server.sv.nomonsters;
  try {
    server.sv.active = true;
    server.sv.nomonsters = true;
    assertEqual(
      output(() => cmd.cmdExecuteString("save t1", cmd_state.srcCommand)),
      'Can\'t save when using "nomonsters".\n',
      "refused",
    );
  } finally {
    server.sv.active = oldActive;
    server.sv.nomonsters = oldNomonsters;
  }
});

Deno.test("load turns nomonsters off before loading", () => {
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const oldDemonum = client.cls.demonum;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem() {
        return null;
      },
    },
  });
  try {
    cvar.cvarSetValue("nomonsters", 1);
    const text = output(() =>
      cmd.cmdExecuteString("load missing", cmd_state.srcCommand)
    );
    assertEqual(
      text.startsWith(
        '\x02Warning: "nomonsters" disabled automatically.\n',
      ),
      true,
      "warning: " + text,
    );
    assertEqual(pr_edict.nomonsters.value, 0, "cvar reset");

    // no warning when it is already off
    const again = output(() =>
      cmd.cmdExecuteString("load missing", cmd_state.srcCommand)
    );
    assertEqual(again.includes("nomonsters"), false, "no warning: " + again);
  } finally {
    cvar.cvarSetValue("nomonsters", 0);
    client.cls.demonum = oldDemonum;
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

Deno.test("load resets deathmatch, coop and teamplay, as a single-player game", () => {
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const oldDemonum = client.cls.demonum;
  const registered = [];
  for (const v of [rules.deathmatch, rules.coop, rules.teamplay]) {
    if (cvar.cvarFindVar(v.name) === null) {
      cvar.cvarRegisterVariable(v);
      registered.push(v);
    }
  }
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null },
  });
  try {
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      cvar.cvarSetValue(name, 1);
    }
    output(() => cmd.cmdExecuteString("load missing", cmd_state.srcCommand));
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      assertEqual(cvar.cvarVariableValue(name), 0, name + " reset");
    }
  } finally {
    for (const name of ["deathmatch", "coop", "teamplay"]) {
      cvar.cvarSetValue(name, 0);
    }
    client.cls.demonum = oldDemonum;
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});
