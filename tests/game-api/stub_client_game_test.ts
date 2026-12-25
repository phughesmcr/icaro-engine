// Step 10.3: the headless host runs a
// client with a stub game, both halves, and no src/games/ code. The data is
// Icaro's base (docs/wiki/base-content.md) with its own progs.dat, so the stub
// server half has Quake's progs profile. stub_game_test.ts is the dedicated
// server's test, with a progs.dat of the stub's own.

import { clParseSvcClientdataIcaro } from "../../src/client/net/parse/svc.ts";
import { svc_clientdata } from "../../src/net/protocol/protocol_defs.ts";
import { svWriteQuakeClientdata } from "../../src/server/client_data.ts";
import { QUAKE_CLIENTDATA_FIELDS } from "../../src/net/protocol/snapshot_state.ts";
import type {
  GameClient,
  GameManifest,
  RegisteredGame,
} from "../../src/game-api/game_module.ts";
import { assert } from "../support/assert.ts";
import { gameChains, reachableFrom } from "../support/import_graph.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { analyse } from "../../tools/layer_graph.js";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { frames } from "../support/worker_frames.ts";
import { localServer } from "../../src/host/local_server.ts";
import { cmdExists } from "../../src/console/cmd.ts";
import { cl, cls } from "../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../src/host/client_port.ts";
import { scrModalMessage } from "../../src/ui/screen/modal.ts";
import {
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
  scrUpdateScreen,
} from "../../src/ui/screen/screen.ts";
import {
  gameClientState,
  NO_CLIENT_ASSETS,
} from "../../src/host/game_client.ts";
import { NO_AGENT_GAME } from "../../src/game-api/agent_game.ts";
import { keyEvent } from "../../src/console/keys/keys.ts";
import { K_ESCAPE, key_game, key_menu } from "../../src/platform/key_codes.ts";
import { keyState } from "../../src/console/keys/key_state.ts";
import { pr_checkextension } from "../../src/vm/progs_init.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../src/server/builtins/server_builtins.ts";
import { PROGHEADER_CRC } from "../../src/vm/progdefs.ts";

const ROOT = decodeURIComponent(new URL("../../", import.meta.url).pathname);
const SELF = "tests/game-api/stub_client_game_test.ts";

/** How often the engine called each member of the stub's client half. */
const calls: Record<string, number> = {};
const count = (name: string) => () => {
  calls[name] = (calls[name] ?? 0) + 1;
};

/** A menu with nothing in it: escape opens and closes it. */
function toggleMenu() {
  count("toggleMenu")();
  keyState.keyDest = keyState.keyDest === key_menu ? key_game : key_menu;
}

const stubClient: GameClient = {
  initMenus: count("initMenus"),
  initScreen: count("initScreen"),
  initHud: count("initHud"),
  keydown: (key) => {
    if (key === K_ESCAPE) toggleMenu();
  },
  keyRepeats: () => false,
  toggleMenu,
  menuMain: count("menuMain"),
  menuState: () => ({ cursor: -1, grab: false, name: "", rows: null }),
  loadPics: () => Promise.resolve(),
  shouldReturnOnError: () => false,
  connectionError: count("connectionError"),
  hudLines: () => {
    count("hudLines")();
    return 0;
  },
  hudLayoutChanged: () => false,
  hudChanged: count("hudChanged"),
  drawHud: count("drawHud"),
  drawIntermission: count("drawIntermission"),
  drawFinale: count("drawFinale"),
  drawMenu: count("drawMenu"),
  powerupCshift: (_items, cshift) => {
    cshift.percent = 0;
  },
  hidesViewModel: () => false,
  hasWeapons: () => false,
  weaponImpulseUsable: () => false,
  autoFireRules: () => null,
  downOnlyDives: () => true,
  wheelCoversWeapons: () => false,
  updateScreen: scrUpdateScreen,
  beginLoadingPlaque: scrBeginLoadingPlaque,
  endLoadingPlaque: scrEndLoadingPlaque,
  modalMessage: scrModalMessage,
};

/** What every realm loads of the stub */
const stubManifest: GameManifest = {
  name: "stub",
  protocolId: "stub",
  defaultCfg: null,
  progs: {
    headerCrc: PROGHEADER_CRC,
    checkextensionCvar: pr_checkextension,
  },
  commands: ["stub_game"],
  physicsSounds: { landSound: null, splashSound: null },
};

const stub: RegisteredGame = {
  manifest: stubManifest,
  server: {
    manifest: stubManifest,
    progs: {
      headerCrc: PROGHEADER_CRC,
      initBuiltins: prInitBuiltins,
      initProgsBuiltins: prInitProgsBuiltins,
      checkextensionCvar: pr_checkextension,
    },
    assets: { playerModel: null },
    roomRules: null,
    commands: { stub_game: () => {} },
    clientdataFields: QUAKE_CLIENTDATA_FIELDS,
    writeClientdata: svWriteQuakeClientdata,
  },
  client: {
    createClient: () => stubClient,
    assets: NO_CLIENT_ASSETS,
    protocol: {
      id: "stub",
      tempEntities: {
        init: count("tempEntities.init"),
        parse: count("tempEntities.parse"),
        spawn: () => false,
        update: count("tempEntities.update"),
      },
      svcs: [],
    },
  },
  agent: NO_AGENT_GAME,
};

Deno.test("a stub game boots a headless client and runs a map", async () => {
  await TD_WithBasePak((pak: string) =>
    headlessInit({ content: null, choose: () => stub }, {
      pak,
      menuPorts: null,
      serverWorker: true,
    })
  );
  globalThis.addEventListener("unload", () => headlessServerWorker()?.stop());

  assert(gameClientState.client === stubClient, "the stub's GameClient");
  assert(gameClientState.protocolId === "stub", "the stub's protocol id");
  assert(cmdExists("stub_game"), "the stub's command");
  for (const name of ["give", "menu_main", "+showscores"]) {
    assert(!cmdExists(name), name + " is Quake's, not the engine's");
  }
  for (
    const name of ["initMenus", "initScreen", "initHud", "tempEntities.init"]
  ) {
    assert(calls[name] === 1, name + " ran " + calls[name] + " times");
  }

  // the server's Worker has no stub game: it runs the paks' Quake, which the
  // client says it plays from here
  gameClientState.protocolId = "quake";
  gameClientState.svcs = [[svc_clientdata, clParseSvcClientdataIcaro]];

  await headlessMap(GD_BASE_MAPS.hub);
  assert(cls.state === ca_connected, "cls.state " + cls.state);
  assert(cls.signon === SIGNONS, "cls.signon " + cls.signon);
  const server = localServer();
  assert(
    server.active && server.name === GD_BASE_MAPS.hub,
    "map " + server.name,
  );

  const time = cl.time;
  const hud = calls.drawHud ?? 0;
  const te = calls["tempEntities.update"] ?? 0;
  await frames(72);
  assert(cl.time - time > 0.9, "a second of frames ran " + (cl.time - time));
  assert((calls.drawHud ?? 0) > hud, "the stub's HUD is drawn");
  assert(calls["tempEntities.update"] > te, "the stub's temp entities update");

  keyEvent(K_ESCAPE, true);
  keyEvent(K_ESCAPE, false);
  headlessFrame();
  assert(keyState.keyDest === key_menu, "escape opens the stub's menu");
  assert(calls.drawMenu > 0, "the stub's menu is drawn");
  keyEvent(K_ESCAPE, true);
  keyEvent(K_ESCAPE, false);
  assert(keyState.keyDest === key_game, "escape closes it");
});

Deno.test("the stub client test's import graph has no src/games/ module", () => {
  const self = Deno.readTextFileSync(ROOT + SELF);
  const graph = analyse();
  const seen = reachableFrom(graph, SELF, self);
  for (const f of ["apps/headless/host.ts", "src/client/connection.ts"]) {
    assert(seen.has(f), "the walk from " + SELF + " misses " + f);
  }
  const bad = gameChains(seen);
  assert(bad.length === 0, "game modules loaded:\n  " + bad.join("\n  "));
});
