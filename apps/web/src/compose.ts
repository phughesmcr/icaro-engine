// Origin: Icaro
// The page's wiring (docs/design/stage-2-wiring.md, "Composition roots"): the
// browser's transports, its three.js renderer and the client.

import {
  vidRegisterContextRestoredHook,
  vidSetXRHudGetter,
} from "../../../src/platform/vid_state.ts";
import { rScenePolyContextRestored } from "../../../src/render/scene_poly_draw.ts";
import { rPostprocessContextRestored } from "../../../src/render/post_process.ts";
import { rLightmapsContextRestored } from "../../../src/render/lightmap.ts";
import { rGammaContextRestored } from "../../../src/render/gamma.ts";
import {
  rDraw2DContextRestored,
  rDraw2DXRHud,
} from "../../../src/render/draw2d_pass.ts";
import { advancedPages } from "../../../src/ui/menu/cvars.ts";
import {
  urlCfgOnMenuPages,
  urlCfgRegisterMenuPages,
} from "../../../src/platform/ports/url_config_port.ts";
import { urlCfgAddMenuCvars } from "../../../src/platform/browser/url_config.ts";
import { contextLossDriver } from "../../../src/platform/browser/context_loss.ts";
import { csprogsCacheDriver } from "../../../src/platform/browser/csprogs_cache.ts";
import { inWebDriver } from "../../../src/platform/browser/web_input.ts";
import { shellWebDriver } from "../../../src/platform/browser/shell_web.ts";
import { touchDriver } from "../../../src/platform/browser/touch/touch.ts";
import { turnstileDriver } from "../../../src/platform/browser/turnstile.ts";
import { uriFetchDriver } from "../../../src/platform/browser/uri_fetch.ts";
import { videoDriver } from "../../../src/platform/browser/video.ts";
import { webxrDriver } from "../../../src/platform/browser/webxr.ts";
import { csprogsCacheInstall } from "../../../src/platform/ports/csprogs_cache_port.ts";
import { inputDriverInstall } from "../../../src/platform/ports/input_port.ts";
import { shellInstall } from "../../../src/platform/ports/shell_port.ts";
import { uriInstall } from "../../../src/platform/ports/uri_port.ts";
import {
  vidContextLossInstall,
  vidDriverInstall,
  vidXRInstall,
} from "../../../src/platform/vid_state.ts";
import { wireClient, wireInput } from "../../../src/wire/client.ts";
import { svDebugServerView } from "../../../src/server/server_init.ts";
import { wireServerPorts } from "../../../src/wire/server.ts";
import { clrGiveUp } from "../../../src/client/net/reconnect.ts";
import { joinMenuPorts } from "../../../src/ui/menu/join.ts";
import { userdataDriver } from "../../../src/platform/browser/userdata.ts";
import { audioOutputPorts } from "../../../src/audio/output.ts";
import { dynresHiddenPorts } from "../../../src/render/dynamic_resolution.ts";
import { netRegisterBrowserTransports } from "./net_browser.ts";
import { rCreateBrowserRenderer } from "./render_browser.ts";
import { fxParticleSink } from "../../../src/fx/particles.ts";
import { d8to24table, vid } from "../../../src/platform/vid_state.ts";
import { vidInit, vidShutdown } from "../../../src/platform/browser/video.ts";
import {
  inCommands,
  inInit,
  inRequestPointerLock,
  inShutdown,
  inUpdateTouch,
} from "../../../src/platform/browser/web_input.ts";
import {
  cdAudioDriver,
  cdAudioInit,
  cdAudioShutdown,
  cdAudioUpdate,
} from "../../../src/platform/browser/audio/cd_audio.ts";
import { webAudioOutput } from "../../../src/platform/browser/audio/web_audio_device.ts";
import { isXRActive } from "../../../src/platform/browser/webxr.ts";
import { rtcLobbyServerShutdown } from "../../../src/platform/browser/net/rtc_lobby.ts";
import { clientAutosave } from "../../../src/platform/browser/autosave.ts";
import type { RegisteredGame } from "../../../src/game-api/game_module.ts";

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
  inputDriverInstall({ ...inWebDriver, ...touchDriver, ...turnstileDriver });
  vidDriverInstall(videoDriver);
  vidContextLossInstall(contextLossDriver);
  vidXRInstall(webxrDriver);
  csprogsCacheInstall(csprogsCacheDriver);
  uriInstall(uriFetchDriver);
  shellInstall(shellWebDriver);
  // The ?cfg. allowlist takes its menu cvars from the menu's own rows
  urlCfgOnMenuPages(urlCfgAddMenuCvars);
  urlCfgRegisterMenuPages(advancedPages);
}

/** Call before hostInit, which takes the ClientHost. */
export function composePage(game: RegisteredGame | null) {
  netRegisterBrowserTransports();
  // The Renderer port (docs/design/engine-interfaces.md 2.5), plus the three.js
  // camera and scene for WebXR. Not `renderer`: that is video.ts's device.
  const browserRenderer = rCreateBrowserRenderer();
  const clhost = wireClient({
    vid,
    renderer: browserRenderer.renderer,
    // The client's particle effects (ParticleSink), off the renderer
    particles: fxParticleSink,
    // The sound device (AudioDevice) and decoder: Web Audio
    audio: webAudioOutput,
    // The game's client half: its menus, HUD and temp entities
    game: game !== null ? game.client : null,
    // What the agent harness knows of the game
    agent: game !== null ? game.agent : null,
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
  // The local server for r_showbboxes
  browserRenderer.renderer.session.setDebugServer(svDebugServerView);
  // After wireClient's, in the order they run when a lost context comes back
  vidRegisterContextRestoredHook(rPostprocessContextRestored);
  vidRegisterContextRestoredHook(rGammaContextRestored);
  vidRegisterContextRestoredHook(rLightmapsContextRestored);
  vidRegisterContextRestoredHook(rDraw2DContextRestored);
  vidRegisterContextRestoredHook(rScenePolyContextRestored);
  vidSetXRHudGetter(rDraw2DXRHud);
  return { browserRenderer, clhost };
}
