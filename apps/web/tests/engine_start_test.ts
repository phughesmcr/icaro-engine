// engine_start.ts installs the page's ports as the engine chunk loads, ahead
// of engineStart, which mounts the player's paks through them. The wiring
// snapshot calls compose.ts itself, so it can't see that call.
import { assertEquals, assertStrictEquals } from "@std/assert";

const { engineParseURL, engineStartMapStep, engineStartMapWanted } =
  await import("../src/engine_start.ts");
const { cls } = await import("../../../src/client/session.ts");
const { setLocalServerLink } = await import(
  "../../../src/host/local_server.ts"
);
const { web_autosave } = await import(
  "../../../src/host/commands/save_page.ts"
);
const { AUTOSAVE_SLOT, autosaveConsume, autosaveWriteMeta } = await import(
  "../../../src/platform/browser/autosave.ts"
);
const { storageRemoveSetting, storageSetSetting } = await import(
  "../../../src/platform/ports/storage_port.ts"
);
const { saveKey } = await import(
  "../../../src/platform/save_names.ts"
);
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
    audioPort.updateLevels,
    audioOutputPorts.updateLevels,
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

Deno.test("Icaro's base starts its start map when nothing else was asked for", () => {
  const wanted = (
    search: string,
    base: string | null = "icaro",
    quakeRcPathId = 1,
  ) => engineStartMapWanted(base, search, quakeRcPathId);
  assertEquals(wanted(""), true);
  assertEquals(wanted("?base=icaro&game=mymod&skill=2"), true);
  for (
    const search of ["?map=a", "?room=ABCD", "?connect=x", "?agent=lockstep"]
  ) {
    assertEquals(wanted(search), false, search);
  }
  // other content's quake.rc runs its demo loop
  assertEquals(wanted("", "librequake"), false);
  assertEquals(wanted("", null), false);
  // a game directory with a quake.rc of its own
  assertEquals(wanted("?game=mymod", "icaro", 2), false);
});

Deno.test("the start map waits for the Continue answer, and yields to any other game", () => {
  const unexpected = (): never => {
    throw new Error("the step only reads the link");
  };
  const link = {
    spawning: false,
    lastSave: null,
    command: unexpected,
    ran: unexpected,
    spawn: unexpected,
    shutdown: unexpected,
    autosave: unexpected,
    invalidateSave: unexpected,
    viewthing: unexpected,
  };
  const view = {
    active: false,
    name: "",
    maxClients: 1,
    spawnCount: 0,
    activeClients: 0,
  };
  setLocalServerLink(view, link);
  const demonum = cls.demonum;
  const slot = saveKey(AUTOSAVE_SLOT);
  try {
    assertEquals(engineStartMapStep(), "start");

    // starting a game then would discard this save
    autosaveWriteMeta(Date.now(), "start");
    storageSetSetting(slot, "save");
    assertEquals(engineStartMapStep(), "wait");
    web_autosave.value = 0; // nothing will be offered
    assertEquals(engineStartMapStep(), "start");
    web_autosave.value = 1;
    autosaveConsume(); // "no"
    assertEquals(engineStartMapStep(), "start");

    link.spawning = true; // "yes", or the menu's New Game
    assertEquals(engineStartMapStep(), "drop");
    link.spawning = false;
    cls.demonum = -1; // a map, load or connect command
    assertEquals(engineStartMapStep(), "drop");
  } finally {
    cls.demonum = demonum;
    web_autosave.value = 1;
    autosaveConsume();
    storageRemoveSetting(slot);
    setLocalServerLink(null, null);
  }
});
