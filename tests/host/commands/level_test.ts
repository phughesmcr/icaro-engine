// host/ and server/commands/level.ts: map and the level change, from the
// page. changelevel to a map that isn't there is the server's alone:
// tests/server/commands/level_test.ts.

import "../../support/page_hooks.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import "../../support/host_commands_client.ts";
import { output } from "../../support/host_commands.ts";
import {
  fakeGameClient,
  fakeLocalServerLink,
} from "../../support/host_fakes.ts";
import { waitFor } from "../../support/net_driver.ts";
import { stubGlobal } from "../../support/stub_global.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const cvar = await import("../../../src/console/cvar.ts");
const rules = await import("../../../src/sim/rules_cvars.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const { gameClientState } = await import("../../../src/host/game_client.ts");
const pr_edict = await import("../../../src/vm/progs_init.ts");
const server_init = await import("../../../src/server/server_init.ts");
const spawn = await import("../../../src/server/spawn.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const server = await import("../../../src/server/state.ts");
const client = await import("../../../src/client/session.ts");
const { clDisconnectF } = await import("../../../src/client/connection.ts");
const client_host = await import("../../../src/host/client_port.ts");
const { localServer, setLocalServerLink } = await import(
  "../../../src/host/local_server.ts"
);
const { comFindFile, comGetLooseFileBasePaths, comSetLooseFileBasePaths } =
  await import(
    "../../../src/fs/game_files.ts"
  );
const { saveEncode } = await import("../../../src/platform/save_store.ts");
const { saveKey } = await import(
  "../../../src/platform/save_names.ts"
);

cmd.cmdAddCommand("disconnect", clDisconnectF); // as clInit does

Deno.test("map with no argument prints usage instead of starting a server (Ironwail)", () => {
  const oldState = client.cls.state;
  try {
    client.cls.state = client_host.ca_disconnected;
    assertEqual(
      output(() => cmd.cmdExecuteString("map", cmd_state.srcCommand)),
      "map <levelname>: start a new server\n",
      "usage",
    );
  } finally {
    client.cls.state = oldState;
  }
});

Deno.test("map with no argument on a dedicated server says what runs (Ironwail)", () => {
  const oldState = client.cls.state;
  const { active, name } = server.sv;
  try {
    client.cls.state = client_host.ca_dedicated;
    const said = () =>
      output(() => cmd.cmdExecuteString("map", cmd_state.srcCommand));
    server.sv.active = false;
    assertEqual(said(), "Server not active\n", "no server");
    server.sv.active = true;
    server.sv.name = "start";
    assertEqual(said(), "Current map: start\n", "the server's map");
  } finally {
    client.cls.state = oldState;
    Object.assign(server.sv, { active, name });
  }
});

Deno.test("map and load on a client without its server Worker say there is no local server, and a missing map takes the plaque down", async () => {
  const oldState = client.cls.state;
  const oldClient = gameClientState.client;
  let plaquesDown = 0;
  try {
    client.cls.state = client_host.ca_disconnected;
    gameClientState.client = fakeGameClient({
      endLoadingPlaque: () => plaquesDown++,
    });
    if (cvar.cvarFindVar("deathmatch") === null) {
      cvar.cvarRegisterVariable(rules.deathmatch);
    }
    cvar.cvarSet("deathmatch", "1");
    const said = (line: string) =>
      output(() => cmd.cmdExecuteString(line, cmd_state.srcCommand));
    assertEqual(
      said("map start"),
      "map: no local server (its Worker isn't running)\n",
      "map",
    );
    assertEqual(
      said("load s0"),
      "load: no local server (its Worker isn't running)\n",
      "load",
    );
    assertEqual(plaquesDown, 2, "both take the plaque down");
    setLocalServerLink(localServer(), fakeLocalServerLink());
    said("map nosuchmap");
    await waitFor(() => plaquesDown > 2, 10000, "the failed fetch");
    assertEqual(plaquesDown, 3, "so does a map that can't be fetched");
    assertEqual(cvar.cvarVariableValue("deathmatch"), 1, "a refused load");
  } finally {
    setLocalServerLink(null, null);
    cvar.cvarSet("deathmatch", "0");
    gameClientState.client = oldClient;
    client.cls.state = oldState;
  }
});

Deno.test("a map or load still fetching its map doesn't start once the player leaves or starts another", async () => {
  const oldState = client.cls.state;
  const oldClient = gameClientState.client;
  const { host } = client_host.clientHostState;
  assertExists(host);
  const { onServerShutdown } = host;
  const oldBases = comGetLooseFileBasePaths();
  const dir = await Deno.makeTempDir({ prefix: "icaro-level-test-" });
  const spawned: string[] = [];
  let plaquesDown = 0;
  let roomsDropped = 0;
  let maps = 0;
  const run = (line: string) =>
    output(() => cmd.cmdExecuteString(line, cmd_state.srcCommand));
  /** Runs map or load of a map to fetch, then `then`, and waits for the map. */
  const fetching = async (command: string, then: string) => {
    const name = "far" + maps++;
    const file = "maps/" + name + ".bsp";
    await Deno.writeFile(dir + "/" + file, new Uint8Array(100));
    const parms = new Array(16).fill("0").join("\n");
    localStorage.setItem(
      saveKey("far"),
      saveEncode(["5", "comment", parms, "1", name, "0", ""].join("\n")),
    );
    spawned.length = plaquesDown = roomsDropped = 0;
    run(command === "map" ? "map " + name : "load far");
    if (then !== "") run(then);
    await waitFor(() => comFindFile(file) !== null, 10000, "the fetch");
    // the files beside the map come after it
    await new Promise((resolve) => setTimeout(resolve, 50));
    output(() => cmd.cbufExecute());
    return file;
  };
  try {
    await TD_MountBase();
    await Deno.mkdir(dir + "/maps");
    comSetLooseFileBasePaths([dir + "/"]);
    client.cls.state = client_host.ca_disconnected;
    gameClientState.client = fakeGameClient({
      beginLoadingPlaque: () => {},
      endLoadingPlaque: () => plaquesDown++,
    });
    host.onServerShutdown = (dropped) => {
      if (dropped === true) roomsDropped++;
    };
    setLocalServerLink(
      localServer(),
      fakeLocalServerLink({ spawn: (_text, map) => spawned.push(map) }),
    );
    for (const command of ["map", "load"]) {
      const file = await fetching(command, "");
      await waitFor(
        () => {
          output(() => cmd.cbufExecute());
          return spawned.length > 0;
        },
        10000,
        command,
      );
      assertEqual(spawned.join(), file, command + " runs once it is here");
      for (const leave of ["disconnect", 'connect "wts://nowhere.test/x"']) {
        await fetching(command, leave);
        assertEqual(spawned.join(), "", command + ", then " + leave);
        assertEqual(plaquesDown > 0, true, "the plaque is down");
        assertEqual(roomsDropped, 1, "a room waiting for the map ends");
      }
      await fetching(command, "map start");
      assertEqual(spawned.join(), "maps/start.bsp", command + ", then a map");
      assertEqual(roomsDropped, 0, "a room waiting for that map doesn't end");
    }
  } finally {
    setLocalServerLink(null, null);
    comSetLooseFileBasePaths(oldBases);
    localStorage.removeItem(saveKey("far"));
    host.onServerShutdown = onServerShutdown;
    gameClientState.client = oldClient;
    client.cls.state = oldState;
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a new map takes the last room or game server from the address, and leaves its own room there", async () => {
  const oldState = client.cls.state;
  const location = {
    origin: "https://example.test",
    pathname: "/",
    search: "",
  };
  const spawns: ((spawned: boolean) => void)[] = [];
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_disconnected;
    using _location = stubGlobal("location", location);
    using _history = stubGlobal("history", {
      replaceState: (_state: unknown, _title: string, url: string) =>
        location.search = new URL(url).search,
    });
    setLocalServerLink(
      localServer(),
      fakeLocalServerLink({
        spawn: (_text, _map, _save, done) => spawns.push(done),
      }),
    );
    for (const last of ["?room=AAAA2222", "?base=icaro&connect=wss://a.test"]) {
      location.search = last;
      output(() => cmd.cmdExecuteString("map start", cmd_state.srcCommand));
      assertEqual(location.search, "", "left " + last);

      // The lobby answers before the page's next frame runs connect local
      const spawned = spawns.pop();
      assertExists(spawned);
      spawned(true);
      location.search = "?room=BBBB3333";
      const said = output(() => cmd.cbufExecute());
      assertEqual(said.includes("Connecting to local"), true, "it connects");
      assertEqual(location.search, "?room=BBBB3333", "this game's room");
    }
  } finally {
    setLocalServerLink(null, null);
    client.cls.state = oldState;
  }
});

Deno.test("a level change asks for the loading plaque while still signed on (sv_main.c SV_SendReconnect)", async () => {
  const old = { state: client.cls.state, signon: client.cls.signon };
  const oldClient = gameClientState.client;
  const plaques: number[] = [];
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated;
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    client.cls.state = client_host.ca_connected;
    client.cls.signon = 4;
    gameClientState.client = fakeGameClient({
      beginLoadingPlaque: () => plaques.push(client.cls.signon),
    });
    output(() => spawn.svSpawnServer("start"));
    assertEqual(JSON.stringify(plaques), "[4]", "asked during the spawn");
  } finally {
    gameClientState.client = oldClient;
    client.cls.state = old.state;
    client.cls.signon = old.signon;
    server.sv.active = false;
  }
});
