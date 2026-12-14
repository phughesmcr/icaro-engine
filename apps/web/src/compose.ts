// Origin: Icaro
// The page's wiring (docs/design/stage-2-wiring.md, "Composition roots"): the
// browser's transports, its three.js renderer and the client.

import { wireClient, wireInput } from "../../../src/wire/client.ts";
import { wireServerPorts } from "../../../src/wire/server.ts";
import { clrGiveUp } from "../../../src/client/net/reconnect.ts";
import { joinMenuPorts } from "../../../src/ui/menu/join.ts";
import { userdataDriver } from "../../../src/platform/browser/userdata.ts";
import { audioOutputPorts } from "../../../src/audio/output.ts";
import { dynresHiddenPorts } from "../../../src/render/dynamic_resolution.ts";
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
  cdAudioDriver,
  cdAudioInit,
  cdAudioShutdown,
  cdAudioUpdate,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import { isXRActive } from "../../../src/platform/browser/webxr.ts";
import { rtcLobbyServerShutdown } from "../../../src/platform/browser/net/rtc_lobby.ts";
import { clientAutosave } from "../../../src/platform/browser/autosave.ts";
import type { ClientGame } from "../../../src/game-api/game_module.ts";

/**
 * The ports, which need no game. engine_start.ts calls it as the engine chunk
 * loads: udMountPaks and the launcher's Game data panel read them before a
 * game is chosen.
 */
export function composePagePorts(): void {
  wireServerPorts({
    ...joinMenuPorts,
    giveUpReconnect: clrGiveUp,
    userdata: userdataDriver,
    hostHidden: dynresHiddenPorts,
    audio: audioOutputPorts,
    music: cdAudioDriver,
  });
  wireInput(joinMenuPorts);
}

/** Call before hostInit, which takes the ClientHost. */
export function composePage(clientGame: ClientGame | null) {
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
