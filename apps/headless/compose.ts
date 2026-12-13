// Origin: Icaro
// The headless host's wiring (docs/design/stage-2-wiring.md, "Composition
// roots"): the client with no renderer, and Deno's WebSocket when asked for.

import { wireClient } from "../../src/wire/client.ts";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import { clrGiveUp } from "../../src/client/net/reconnect.ts";
import { netSetBrowserTransports } from "../../src/net/net_main.ts";
import { wsTransport } from "../../src/platform/browser/net/websocket.ts";
import { vidInit, vidShutdown } from "../../src/platform/browser/video.ts";
import { d8to24table, vid } from "../../src/platform/vid_state.ts";
import {
  inCommands,
  inInit,
  inRequestPointerLock,
  inShutdown,
  inUpdateTouch,
} from "../../src/platform/browser/in_web.ts";
import { clientAutosave } from "../../src/platform/browser/autosave.ts";
import type { ClientGame } from "../../src/game-api/game_module.ts";
import type { ClientHost } from "../../src/host/client_port.ts";

export function composeHeadless(
  clientGame: ClientGame | null,
  websocket: boolean,
): ClientHost {
  // no join menu here: those members keep their defaults
  wireServerPorts({ ...noClientPorts, giveUpReconnect: clrGiveUp });
  const clhost = wireClient({
    vid,
    renderer: null,
    // The game's client half: its menus, HUD and temp entities
    game: clientGame,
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
