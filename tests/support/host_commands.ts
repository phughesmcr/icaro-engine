// The boot the tests of src/host/commands/ share: Quake's commands registered
// on a new command system, and one print capture. Each test file evaluates this
// once. A test file imports it statically, then loads engine modules with
// `await import`, so that the module order here is kept.
// @ts-nocheck: converted from JavaScript, not typed yet

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const print = await import("../../src/console/print.ts");
await import("../../src/console/args.ts");
const cmd = await import("../../src/console/cmd.ts");
const zone = await import("../../src/console/flush_command.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
await import("../../src/host/startup.ts");
await import("./model_bind.ts");
await import("./server_calls.ts");

/** What conPrintf printed, formatted the way console.ts does. */
export const printed = [];

print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.cbufInit();
cmd.cmdInit();
zone.memoryInit();
hostInitCommands(quakeGame);

/** What fn prints. */
export function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

/** What running `text` through the command buffer prints. */
export function exec(text) {
  printed.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
  return printed.join("");
}
