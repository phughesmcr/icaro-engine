// engine_start.ts installs the page's ports as the engine chunk loads, ahead
// of engineStart, which mounts the player's paks through them. The wiring
// snapshot calls compose.ts itself, so it can't see that call.
import { assertEquals, assertStrictEquals } from "@std/assert";

const { engineParseURL } = await import("../src/engine_start.ts");
const { storagePort, userdataDriverRecord } = await import(
  "../../../src/platform/ports/userdata_port.ts"
);
const { audioPort, audioDriverRecord } = await import(
  "../../../src/platform/ports/audio_port.ts"
);
const { audioOutputPorts } = await import("../../../src/audio/output.ts");
const { hostHiddenPort } = await import(
  "../../../src/platform/ports/host_hidden_port.ts"
);
const { dynresState } = await import(
  "../../../src/render/dynamic_resolution.ts"
);
const { comSetUserPaks } = await import("../../../src/fs/game_files.ts");
const { userdataDriver } = await import(
  "../../../src/platform/browser/userdata.ts"
);
const { cdAudioDriver } = await import(
  "../../../src/platform/browser/audio/cd_audio.ts"
);

Deno.test("loading the engine chunk installs the page's ports", () => {
  assertStrictEquals(storagePort.comSetUserPaks, comSetUserPaks);
  assertStrictEquals(
    userdataDriverRecord().openStore,
    userdataDriver.openStore,
  );
  assertStrictEquals(audioDriverRecord(), cdAudioDriver);
  assertStrictEquals(
    audioPort.getAudioContext,
    audioOutputPorts.getAudioContext,
  );
  assertStrictEquals(hostHiddenPort.dynresState, dynresState);
});

// main.ts parses through this export, so the menu's cvars must be in the ?cfg.
// allowlist as soon as the chunk has loaded
Deno.test("the page's URL may set a menu page's cvar, but no unknown name", () => {
  const cfg = engineParseURL(
    new URLSearchParams("?cfg.scr_showfps=1&cfg.bogus=1"),
  );
  assertEquals(cfg.cvars, [["scr_showfps", "1"]]);
  assertEquals(cfg.messages, [
    'Ignoring cfg.bogus "1" (not a setting a link may change)',
  ]);
});
