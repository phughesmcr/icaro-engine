const { net_port } = await import("../../src/platform/net/net_framing.ts");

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
  const saved = names.map((name) => net_port[name]);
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

  net_port.connectionError = (reason) => calls.push("error: " + reason);
  net_port.openMainMenu = () => calls.push("main menu");
  net_port.setKeyDestMenu = () => calls.push("key_menu");
  net_port.quietConnect = () => quiet;
  stub("history", { replaceState: () => calls.push("url") });
  stub("window", {});
  stub("location", new URL("http://localhost/?room=ABC"));

  return {
    calls,
    restore() {
      names.forEach((name, i) => net_port[name] = saved[i]);
      for (const [name, descriptor] of globals) {
        if (descriptor === undefined) delete globalThis[name];
        else Object.defineProperty(globalThis, name, descriptor);
      }
    },
  };
}
