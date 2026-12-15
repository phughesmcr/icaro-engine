// Origin: Icaro
// The headless host's wiring (docs/design/stage-2-wiring.md, "Composition
// roots"): the client with no renderer, and Deno's WebSocket when asked for.

import { inWebDriver } from "../../src/platform/browser/web_input.ts";
import { touchDriver } from "../../src/platform/browser/touch/touch.ts";
import { webxrDriver } from "../../src/platform/browser/webxr.ts";
import { videoDriver } from "../../src/platform/browser/video.ts";
import {
  inputDriverDefaults,
  inputDriverInstall,
} from "../../src/platform/ports/input_port.ts";
import {
  vidDriverInstall,
  vidXRInstall,
} from "../../src/platform/vid_state.ts";
import { wireClient, wireInput } from "../../src/wire/client.ts";
import type { InWebMenuPort } from "../../src/platform/ports/in_web_port.ts";
import { audioOutputPorts } from "../../src/audio/output.ts";
import { type ClientPorts, noClientPorts } from "../../src/wire/host.ts";
import { wirePagePorts } from "../../src/wire/page.ts";
import { clrGiveUp } from "../../src/client/net/reconnect.ts";
import { netSetBrowserTransports } from "../../src/net/transports.ts";
import { wsTransport } from "../../src/platform/browser/net/websocket.ts";
import { vidInit, vidShutdown } from "../../src/platform/browser/video.ts";
import { d8to24table, vid } from "../../src/platform/vid_state.ts";
import {
  inCommands,
  inInit,
  inRequestPointerLock,
  inShutdown,
  inUpdateTouch,
} from "../../src/platform/browser/web_input.ts";
import { clientAutosave } from "../../src/platform/browser/autosave.ts";
import type { RegisteredGame } from "../../src/game-api/game_module.ts";
import type { ClientHost } from "../../src/host/client_port.ts";

/** The menu's members of netPort and inWebPort (ui/menu/join.ts joinMenuPorts). */
export type MenuPorts =
  & Pick<
    ClientPorts,
    "clearReturnOnError" | "connectionError" | "openMainMenu"
  >
  & InWebMenuPort;

export function composeHeadless(
  game: RegisteredGame | null,
  websocket: boolean,
  menuPorts: MenuPorts | null,
): ClientHost {
  // The menu is the caller's, as the game is: without it, the defaults
  wirePagePorts({
    ...noClientPorts,
    ...menuPorts,
    giveUpReconnect: clrGiveUp,
    audio: audioOutputPorts,
  });
  wireInput(menuPorts);
  // No turnstile, context loss or client-program drivers: there is no page
  inputDriverInstall({
    ...inputDriverDefaults,
    ...inWebDriver,
    ...touchDriver,
  });
  vidDriverInstall(videoDriver);
  vidXRInstall(webxrDriver);
  const clhost = wireClient({
    vid,
    renderer: null,
    // The game's client half: its menus, HUD and temp entities
    game: game !== null ? game.client : null,
    // What the agent harness knows of the game
    agent: game !== null ? game.agent : null,
    getPaletteTable: () => d8to24table,
    vidInit: (palette, gammaparm) =>
      vidInit(palette, gammaparm, { headless: true }),
    vidShutdown,
    inInit,
    inCommands,
    inUpdateTouch,
    inRequestPointerLock,
    inShutdown,
    autosave: clientAutosave,
  });

  if (websocket === true) netSetBrowserTransports({ ws: wsTransport() });
  return clhost;
}
