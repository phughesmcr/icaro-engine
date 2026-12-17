// @ts-nocheck: converted from JavaScript, not typed yet

const { netPort } = await import("../../src/net/framing.ts");

/**
 * Record what a failed connect does to the menus and the page URL, which is
 * given a room to clear. restore() puts everything back.
 */
export function watchConnectFailure(quiet = false) {
  const calls = [];
  const names = [
    "connectionError",
    "openMainMenu",
    "setKeyDestMenu",
    "quietConnect",
  ];
  const saved = names.map((name) => netPort[name]);
  const globals = ["history", "window", "location"].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]);
  const stub = (name, value) =>
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });

  netPort.connectionError = (reason, failure) =>
    calls.push(
      "error: " + reason +
        (failure?.step !== undefined ? " [" + failure.step + "]" : ""),
    );
  netPort.openMainMenu = () => calls.push("main menu");
  netPort.setKeyDestMenu = () => calls.push("key_menu");
  netPort.quietConnect = () => quiet;
  stub("history", { replaceState: () => calls.push("url") });
  stub("window", {});
  stub("location", new URL("http://localhost/?room=ABC"));

  return {
    calls,
    restore() {
      names.forEach((name, i) => netPort[name] = saved[i]);
      for (const [name, descriptor] of globals) {
        if (descriptor === undefined) delete globalThis[name];
        else Object.defineProperty(globalThis, name, descriptor);
      }
    },
  };
}
