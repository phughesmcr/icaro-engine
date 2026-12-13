// Origin: Icaro
// The page's wiring (docs/design/stage-2-wiring.md, "Composition roots"): the
// browser's transports, its three.js renderer and the client.

import { wireClient } from "../../../src/wire/client.ts";
import { wireServerPorts } from "../../../src/wire/server.ts";
import { clrGiveUp } from "../../../src/client/net/reconnect.ts";
import {
  mClearReturnOnError,
  mConnectionError,
  mOpenMainMenu,
} from "../../../src/ui/menu/join.ts";
import { netRegisterBrowserTransports } from "./net_browser.ts";
import { rCreateBrowserRenderer } from "./render_browser.ts";
import { d8to24table, vid } from "../../../src/platform/vid_state.ts";
import { vidInit, vidShutdown } from "../../../src/platform/browser/video.ts";
import {
  inCommands,
  inInit,
  inRequestPointerLock,
  inShutdown,
  inUpdateTouch,
} from "../../../src/platform/browser/in_web.ts";
import {
  cdAudioInit,
  cdAudioShutdown,
  cdAudioUpdate,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import { isXRActive } from "../../../src/platform/browser/webxr.ts";
import { rtcLobbyServerShutdown } from "../../../src/platform/browser/net/rtc_lobby.ts";
import { clientAutosave } from "../../../src/platform/browser/autosave.ts";
import type { ClientGame } from "../../../src/game-api/game_module.ts";

/** Call before hostInit, which takes the ClientHost. */
export function composePage(clientGame: ClientGame | null) {
  wireServerPorts({
    clearReturnOnError: mClearReturnOnError,
    connectionError: mConnectionError,
    openMainMenu: mOpenMainMenu,
    giveUpReconnect: clrGiveUp,
  });
  netRegisterBrowserTransports();
  // The Renderer port (docs/design/engine-interfaces.md 2.5), plus the three.js
  // camera and scene for WebXR. Not `renderer`: that is video.ts's device.
  const browserRenderer = rCreateBrowserRenderer();
  const clhost = wireClient({
    vid,
    renderer: browserRenderer.renderer,
    // The game's client half: its menus, HUD and temp entities
    game: clientGame,
    getPaletteTable: () => d8to24table,
    vidInit,
    vidShutdown,
    inInit,
    inCommands,
    inUpdateTouch,
    inRequestPointerLock,
    inShutdown,
    cdAudioInit,
    cdAudioUpdate,
    cdAudioShutdown,
    isXRActive,
    rtcLobbyServerShutdown,
    autosave: clientAutosave,
  });
  return { browserRenderer, clhost };
}
