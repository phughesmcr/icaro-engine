import { stubGlobal } from "./stub_global.ts";

const { netPort } = await import("../../src/net/framing.ts");

/**
 * Record what a failed connect does to the menus and the page URL, which is
 * given a room to clear. restore() puts everything back.
 */
export function watchConnectFailure(quiet = false) {
  const calls: string[] = [];
  const { connectionError, openMainMenu, setKeyDestMenu, quietConnect } =
    netPort;

  netPort.connectionError = (reason, failure) =>
    calls.push(
      "error: " + reason +
        (failure?.step !== undefined ? " [" + failure.step + "]" : ""),
    );
  netPort.openMainMenu = () => calls.push("main menu");
  netPort.setKeyDestMenu = () => calls.push("key_menu");
  netPort.quietConnect = () => quiet;
  const globals = new DisposableStack();
  globals.use(
    stubGlobal("history", { replaceState: () => calls.push("url") }),
  );
  globals.use(stubGlobal("window", {}));
  globals.use(stubGlobal("location", new URL("http://localhost/?room=ABC")));

  return {
    calls,
    restore() {
      Object.assign(netPort, {
        connectionError,
        openMainMenu,
        setKeyDestMenu,
        quietConnect,
      });
      globals.dispose();
    },
  };
}
