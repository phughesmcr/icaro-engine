// Tests for apps/headless/agent/api.ts, the web-only agent API (docs/wiki/agent.md):
// console and centerprint events, held buttons, lockstep cvars, call
// ordering, menu text and the egocentric entity list.

import {
  assert,
  assertEqual,
  assertExists,
  assertRejects,
  assertThrows,
} from "../../../../tests/support/assert.ts";
import { menuState } from "../../../../src/ui/menu/menu_state.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts";
import "../../../../src/render/world_surfaces.ts";
import * as cmd from "../../../../src/console/cmd.ts";
import * as cvar from "../../../../src/console/cvar.ts";
import { Cvar } from "../../../../src/console/cvar_registry.ts";
import * as con from "../../../../src/console/console.ts";
import { scrCenterPrint } from "../../../../src/ui/screen/center_print.ts";
import * as keyCodes from "../../../../src/platform/key_codes.ts";
import * as menu from "../../../../src/games/quake/menu.ts";
import * as menu_dispatch from "../../../../src/ui/menu/dispatch.ts";
import * as input from "../../../../src/client/input.ts";
import * as client from "../../../../src/client/session.ts";
import { Entity } from "../../../../src/sim/entity_types.ts";
import { Model } from "../../../../src/sim/model/types.ts";
import * as client_host from "../../../../src/host/client_port.ts";
import * as agent from "../../agent/api.ts";
import * as agent_clock from "../../agent/clock.ts";
import {
  type AgentFacts,
  type AgentMenu,
  agentPushEvent,
  agentStore,
  EVENT_MAX,
} from "../../agent/types.ts";
import * as local_server from "../../../../src/host/local_server.ts";
import * as page_server from "../../../../src/host/page_server.ts";
import { hostState } from "../../../../src/host/host_state.ts";
import * as prediction from "../../../../src/client/predict/prediction.ts";
import { PF_NOCLIP } from "../../../../src/net/protocol/protocol_defs.ts";
import { NetSocket } from "../../../../src/net/socket.ts";
import * as agent_text from "../../agent/text.ts";
import { gameClientState } from "../../../../src/host/game_client.ts";
import { quakeAgent } from "../../../../src/games/quake/agent_game.ts";
import {
  TC_BindClient,
  TC_RestoreState,
  TC_SetState,
} from "../../../../tests/support/client_bind.ts";
import { stubGlobal } from "../../../../tests/support/stub_global.ts";

// The entity kinds are the game's. This file binds no host, so install
// Quake's description the way CL_Host_Register would.
gameClientState.agent = quakeAgent;

stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the console from it
cmd.cbufInit();
cmd.cmdInit();
con.conInit();
input.clInitInput();
menu.mInit();

/** The open menu, which there must be */
function open_menu(): AgentMenu {
  const open = agent.agentMenu();
  assertExists(open, "no menu is open");
  return open;
}

// The view of a server in a Worker, and a link to it that runs nothing
const worker_view = (active: boolean) => ({
  active,
  name: "",
  maxClients: 1,
  spawnCount: 0,
  activeClients: 0,
});
const worker_link: local_server.LocalServerLink = {
  command() {},
  ran: () => Promise.resolve(),
  spawn() {},
  spawning: false,
  shutdown() {},
  autosave() {},
  invalidateSave() {},
  lastSave: null,
  viewthing() {},
};

/** A map with no hulls to trace: everything on it counts as visible */
function bare_world(): Model {
  const world = new Model();
  world.name = "maps/test.bsp";
  Reflect.deleteProperty(world, "hulls");
  return world;
}

Deno.test("agent: console lines and centerprints become events", () => {
  agent.agentAttach("realtime");
  try {
    agent.agentObserve({ ents: 0 }); // drain
    con.conPrintf("You got the %s\n", "Shotgun");
    con.conPrintf("meshing progs/soldier.mdl...\n"); // loading chatter: dropped
    con.conPrintf("half a ");
    con.conPrintf("line\n");
    scrCenterPrint("This hall selects\nEASY skill");
    const events = agent.agentObserve({ ents: 0, format: "json" }).events;
    assert(
      JSON.stringify(events) ===
        JSON.stringify([
          "msg: You got the Shotgun",
          "msg: half a line",
          "center: This hall selects / EASY skill",
        ]),
      "events: " + JSON.stringify(events),
    );
    assert(
      agent.agentObserve({ ents: 0, format: "json" }).events.length === 0,
      "events are returned once",
    );
  } finally {
    agent.agentDetach();
  }

  con.conPrintf("after detach\n");
  agent.agentAttach("realtime");
  try {
    assert(
      agent.agentObserve({ ents: 0, format: "json" }).events.every((e) =>
        e.includes("after detach") === false
      ),
      "no events while detached",
    );
  } finally {
    agent.agentDetach();
  }
});

Deno.test("agent: observe says how many of the events since a cursor are gone", () => {
  const seen = (since: number): Partial<AgentFacts> => {
    const report: Partial<AgentFacts> = {};
    agent.agentObserve({ ents: 0, since, report });
    return report;
  };
  const next = agentStore.eventSeq;
  for (let i = 0; i < EVENT_MAX + 3; i++) agentPushEvent("event " + i);

  const all = seen(next);
  assert(all.missed === 3, "missed: " + all.missed);
  assert(all.events?.length === EVENT_MAX, "kept: " + all.events?.length);
  assert(all.events?.[0] === "event 3", "the first kept: " + all.events?.[0]);
  assert(all.next === next + EVENT_MAX + 3, "next: " + all.next);

  const kept = seen(next + 5);
  assert(kept.missed === 0, "none missed: " + kept.missed);
  assert(kept.events?.length === EVENT_MAX - 2, "kept: " + kept.events?.length);
});

Deno.test("agent: Quake text is cleaned to ASCII", () => {
  const gold = String.fromCharCode(
    "H".charCodeAt(0) | 128,
    "i".charCodeAt(0) | 128,
  );
  assert(
    agent.agentCleanText("\x01" + gold + "\tthere\n") === "Hi there\n",
    "got " + JSON.stringify(agent.agentCleanText("\x01" + gold + "\tthere\n")),
  );
});

Deno.test("agent: held buttons press and release the client buttons", async () => {
  agent.agentAttach("realtime");
  try {
    await agent.agentStep({ buttons: "forward,attack", hold: true }, 0, {
      ents: 0,
    });
    assert(
      (input.inForward.state & 1) === 1 && (input.inAttack.state & 1) === 1,
      "forward and attack down",
    );
    await agent.agentStep({ buttons: ["attack"], hold: true }, 0, { ents: 0 });
    assert((input.inForward.state & 1) === 0, "forward released");
    assert((input.inAttack.state & 1) === 1, "attack still down");
    await assertRejects(
      () => agent.agentStep({ buttons: "fly" }, 0, { ents: 0 }),
      /"fly"/,
      "unknown button rejected",
    );
    // a step that names no buttons leaves the held ones down
    await agent.agentStep({ yaw: 10 }, 0, { ents: 0 });
    assert((input.inAttack.state & 1) === 1, "a step without buttons keeps");
    await agent.agentStep({ buttons: "attack" }, 0, { ents: 0 });
    assert((input.inAttack.state & 1) === 0, "released when not held");
    await agent.agentStep({ buttons: "attack", hold: true }, 0, { ents: 0 });
    await agent.agentStep({ buttons: "" }, 0, { ents: 0 });
    assert((input.inAttack.state & 1) === 0, 'buttons "" releases');
    await agent.agentStep({ buttons: "jump", hold: true }, 0, { ents: 0 });
  } finally {
    agent.agentDetach();
  }

  assert((input.inJump.state & 1) === 0, "detach releases held buttons");
});

Deno.test("agent: lockstep pins the frame cvars without saving them, detach restores them", () => {
  let writes = 0;
  using _storage = stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {
      writes++;
    },
  });
  const values = [["host_framerate", "0"], ["host_timescale", "0.5"], [
    "host_maxfps",
    "250",
  ]];
  const vars = values.map(([name, value]) => {
    let v = cvar.cvarFindVar(name);
    if (v === null) {
      v = new Cvar(name, value, name === "host_maxfps");
      cvar.cvarRegisterVariable(v);
    }

    const old = v.string;
    v.string = value;
    v.value = Number.parseFloat(value);
    return { v, old };
  });

  try {
    agent.agentAttach("lockstep");
    assert(agent.agentLockstep() === true, "lockstep on");
    assert(
      Math.abs(vars[0].v.value - 1 / 72) < 1e-9,
      "host_framerate pinned to one tic: " + vars[0].v.value,
    );
    assert(vars[1].v.value === 0, "host_timescale pinned off");
    assert(
      vars[2].v.value === 72 && vars[2].v.string === "72",
      "host_maxfps pinned to 72",
    );
    agent.agentAttach("realtime");
    assert(agent.agentLockstep() === false, "lockstep off");
    for (let i = 0; i < values.length; i++) {
      assert(
        vars[i].v.string === values[i][1],
        values[i][0] + " restored: " + vars[i].v.string,
      );
    }
    assert(vars[2].v.value === 250, "host_maxfps value restored");
    assert(writes === 0, "archived cvars not written to storage: " + writes);
  } finally {
    agent.agentDetach();
    for (const { v, old } of vars) {
      v.string = old;
      v.value = Number.parseFloat(old) || 0;
    }
  }
});

Deno.test("agent: a lockstep tic with the server's Worker unlinked says to open the page with ?agent", async () => {
  // a page without ?agent: the Worker link is the page's, not the agent's
  const view = worker_view(true);
  local_server.setLocalServerLink(view, worker_link);
  const tics = agentStore.tics;
  try {
    let message = "";
    await agent_clock.agentTic().catch((e: unknown) => {
      message = e instanceof Error ? e.message : String(e);
    });
    assertEqual(message, agent_clock.AGENT_UNLINKED_WORKER, "the error");
    assert(message.includes("?agent=lockstep"), "names the fix");
    assertEqual(agentStore.tics, tics, "no tic ran");
    // no game on the Worker yet: nothing stands still
    view.active = false;
    await agent_clock.agentTic();
    assertEqual(agentStore.tics, tics + 1, "a tic ran");
  } finally {
    local_server.setLocalServerLink(null, null);
  }
  // no link, and no connection: no Worker to wait for
  await agent_clock.agentTic();
  assertEqual(agentStore.tics, tics + 2, "the path with no Worker ran");
});

Deno.test("agent: lockstep refuses a server joined over the network", async () => {
  // any socket but loopback's: the connection is to another machine
  TC_SetState({
    cls: { state: client_host.ca_connected, netcon: new NetSocket() },
  });
  const mode = agentStore.mode;
  const tics = agentStore.tics;
  try {
    agentStore.mode = "off";
    assertThrows(() => agent.agentAttach("lockstep"), /realtime/);
    assertEqual(agentStore.mode, "off", "the mode is as it was");
    // joined while already in lockstep
    agentStore.mode = "lockstep";
    const refused = [
      () => agent.agentStep({ buttons: "forward" }, 1),
      () => agent.agentGoto([0, 0, 0]),
      () => agent.agentUse(1),
      () => agent.agentAttack(1),
      () => agent.agentCommand("echo no"),
      () => agent_clock.agentTic(),
    ];
    for (const call of refused) {
      await assertRejects(call, /realtime/);
    }
    assertEqual(agentStore.tics, tics, "no tic ran");
    assert(agent_clock.heldButtons.size === 0, "no button left down");
    // not attached: attach("lockstep") would refuse, so they don't say to
    for (const before of ["off", "realtime"] as const) {
      agentStore.mode = before;
      for (const call of refused.slice(1, 4)) {
        await assertRejects(call, /^lockstep needs a local game/, before);
      }
    }
    // a demo has no server to wait for
    TC_SetState({ cls: { demoplayback: true } });
    agent_clock.agentCheckRemote();
  } finally {
    agentStore.mode = mode;
    TC_RestoreState();
  }
});

Deno.test("agent: in a local game, goto, use and attack say to attach lockstep", async () => {
  const mode = agentStore.mode;
  try {
    agentStore.mode = "realtime";
    for (
      const call of [
        () => agent.agentGoto([0, 0, 0]),
        () => agent.agentUse(1),
        () => agent.agentAttack(1),
      ]
    ) {
      await assertRejects(call, /attach\("lockstep"\) first/);
    }
  } finally {
    agentStore.mode = mode;
  }
});

Deno.test("agent: cmd says which commands need a local server", async () => {
  cmd.cmdAddCommand("probe_here", local_server.localServerCommand(() => {}));
  cmd.cmdAddCommand(
    "probe_page",
    local_server.localServerCommand(page_server.forwardF),
  );
  const view = worker_view(false);
  try {
    agent.agentAttach("realtime");
    // the server in this thread, and none active
    let out = await agent.agentCommand("probe_here; echo done");
    assert(out.includes("probe_here: needs a local server"), out);
    out = await agent.agentCommand("echo next");
    assert(!out.includes("needs a local server"), "not repeated: " + out);
    // a page with no Worker prints that itself (page_server.ts forwardF)
    out = await agent.agentCommand("probe_page");
    assert(!out.includes("needs a local server"), "said once: " + out);
    // forwarded to a Worker with no server
    local_server.setLocalServerLink(view, worker_link);
    out = await agent.agentCommand("probe_page");
    assert(out.includes("probe_page: needs a local server"), out);
    view.active = true;
    out = await agent.agentCommand("probe_page");
    assert(!out.includes("needs a local server"), out);
    // run while a server was up, then dropped by the same line
    cmd.cmdAddCommand("probe_quit", () => {
      view.active = false;
    });
    out = await agent.agentCommand("probe_page; probe_quit");
    assert(!out.includes("needs a local server"), out);
  } finally {
    local_server.setLocalServerLink(null, null);
    cmd.cmdRemoveCommand("probe_here");
    cmd.cmdRemoveCommand("probe_page");
    cmd.cmdRemoveCommand("probe_quit");
    agent.agentDetach();
  }
});

Deno.test("agent: noclip claims no ground", () => {
  // the client keeps onground through noclip
  TC_SetState({
    cls: {
      state: client_host.ca_connected,
      signon: client_host.SIGNONS,
      demoplayback: false,
    },
    cl: {
      worldmodel: bare_world(),
      playerentity: 1,
      onground: true,
    },
  });
  const ent = client.clEntities[1];
  client.clEntities[1] = new Entity();
  const hack = hostState.noclipAnglehack;
  const flags = (value: number) =>
    prediction.clSetPlayerInfo(
      0,
      new Float32Array(3),
      new Float32Array(3),
      0,
      value,
      0,
      0,
      0,
      0,
      null,
      null,
      0,
    );
  const check = (noclip: boolean, message: string) => {
    const status = agent_text.agentStatusText();
    assert(
      status.endsWith(noclip ? " air noclip" : " ground"),
      message + ": " + status,
    );
    assertEqual(agent_text.agentPlayer()?.ground, !noclip, message);
  };
  try {
    hostState.noclipAnglehack = false;
    check(false, "walking");
    // this process runs the server
    hostState.noclipAnglehack = true;
    check(true, "noclip_anglehack");
    // a server joined over the network says it in svc_playerinfo
    hostState.noclipAnglehack = false;
    flags(PF_NOCLIP);
    check(true, "PF_NOCLIP");
    flags(0);
    check(false, "noclip off");
  } finally {
    hostState.noclipAnglehack = hack;
    prediction.clResetPrediction();
    client.clEntities[1] = ent;
    TC_RestoreState();
  }
});

Deno.test("agent: commands that load a map are recognised", () => {
  for (
    const text of [
      "map lq_e1m1",
      "restart",
      "reconnect",
      "god; changelevel lq_e1m2",
      "skill 1\nmap start",
      "load s0",
      "MAP lq_e1m1", // command names match in any case
    ]
  ) {
    assert(
      agent.agentStartsLoad(text) === true,
      "loads: " + JSON.stringify(text),
    );
  }
  for (
    const text of ["god", "mapname", "give s 100", "impulse 9", "restarted"]
  ) {
    assert(
      agent.agentStartsLoad(text) === false,
      "does not load: " + JSON.stringify(text),
    );
  }
});

Deno.test("agent: async calls run one at a time in call order", async () => {
  const order: string[] = [];
  const a = agent.agentSerial(async () => {
    await new Promise((r) => setTimeout(r, 20));
    order.push("a");
  });
  const b = agent.agentSerial(() => {
    order.push("b");
    throw new Error("b failed");
  });
  const c = agent.agentSerial(() => {
    order.push("c");
    return "c";
  });

  await a;
  await assertRejects(
    () => b,
    /^b failed$/,
    "a failed call rejects its own promise",
  );
  assert(await c === "c", "later calls still run after a failure");
  assert(order.join("") === "abc", "order " + order.join(""));
});

Deno.test("agent: menus are described as text", () => {
  TC_BindClient();
  TC_SetState({ sv: { active: false } });
  try {
    menu.mMenuMainF();
    assert(
      agent.agentUIText().startsWith(
        "ui=menu:main items=[>Single Player|Multiplayer|",
      ),
      agent.agentUIText(),
    );
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    assert(
      agent.agentUIText().includes("[Single Player|>Multiplayer|"),
      agent.agentUIText(),
    );
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assert(
      agent.agentUIText().startsWith(
        "ui=menu:singleplayer items=[>New Game|Load|Save|Maps]",
      ),
      agent.agentUIText(),
    );
    const ui = agent.agentUI();
    assert(
      ui.focus === "menu" && ui.menu?.menu === "singleplayer" &&
        ui.menu.rows[0].label === "New Game",
      "json ui: " + JSON.stringify(ui),
    );
  } finally {
    keyState.keyDest = keyCodes.key_game;
    TC_RestoreState();
  }

  assert(agent.agentUIText() === "ui=game", "back in game");
});

Deno.test("agent: menu rows are read and selected by id or label", () => {
  TC_BindClient();
  TC_SetState({ sv: { active: false } });
  try {
    menu.mMenuMainF();
    agent.agentMenuSelect("main.options");
    const open = open_menu();
    assert(
      open.menu === "options" && open.cursor === 0 &&
        open.rows[0].id === "options.controls",
      JSON.stringify(open).slice(0, 120),
    );
    assert(
      agent.agentUIText().includes("|Screen size: "),
      agent.agentUIText(),
    );
    agent.agentMenuSelect("Customize controls");
    assert(open_menu().menu === "keys", agent.agentUIText());
    // enter on a binding row waits for a key: menu() must not feed it arrows
    agent.agentMenuSelect("keys.attack");
    assertThrows(
      () => agent.agentMenuSelect("keys.jump"),
      /waiting for a key/,
      "selecting while a key is awaited",
    );
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);

    // A row the cursor can't reach is refused, not swapped for its neighbour
    cmd.cmdExecuteString("menu_gameoptions");
    menuState.mReturnReason = "Room not created";
    const players = () =>
      open_menu().rows.find((r) => r.id === "gameoptions.maxplayers")
        ?.value;
    const before = players();
    assertExists(before, "no max players row");
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    const cursor = open_menu().cursor;
    assertThrows(
      () => agent.agentMenuSelect("gameoptions.status"),
      /can't reach "Room not created"/,
      "a status line",
    );
    assert(players() === before, "no other row was pressed");
    assert(
      open_menu().cursor === cursor,
      "the cursor is put back: " + open_menu().cursor + " vs " + cursor,
    );
    menuState.mReturnReason = "";
    cmd.cmdExecuteString("menu_credits");
    assertThrows(
      () => agent.agentMenuSelect("credits.y12"),
      /can't reach/,
      "a menu with no cursor row",
    );
    assert(open_menu().menu === "credits", "the credits stay open");
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mReturnReason = "";
    TC_RestoreState();
  }

  assert(agent.agentMenu() === null, "no menu in game");
});

Deno.test("agent: entities are listed nearest first with the yaw that faces them", () => {
  const { cl, cls, clEntities } = client;
  const saved = {
    state: cls.state,
    signon: cls.signon,
    demo: cls.demoplayback,
    world: cl.worldmodel,
    view: cl.viewentity,
    player: cl.playerentity,
    num: cl.numEntities,
    mtime: cl.mtime[0],
    yaw: cl.viewangles[1],
    pitch: cl.viewangles[0],
  };
  const ents = clEntities.slice(0, 4);
  const model = (name: string) => {
    const m = new Model();
    m.name = name;
    m.mins.set([-16, -16, -24]);
    m.maxs.set([16, 16, 40]);
    return m;
  };
  const ent = (mdl: string, x: number, y: number, z: number) => {
    const e = new Entity();
    e.model = model(mdl);
    e.origin.set([x, y, z]);
    e.msgtime = 5;
    return e;
  };

  try {
    cls.state = client_host.ca_connected;
    cls.signon = client_host.SIGNONS;
    cls.demoplayback = false;
    cl.worldmodel = bare_world();
    cl.viewentity = 1;
    cl.playerentity = 1;
    cl.numEntities = 4;
    cl.mtime[0] = 5;
    cl.viewangles[1] = 90; // facing +y
    cl.viewangles[0] = 0;
    clEntities[1] = ent("progs/player.mdl", 0, 0, 0);
    clEntities[2] = ent("progs/soldier.mdl", 300, 0, 0); // to the right: turn -90
    clEntities[3] = ent("maps/b_shell0.bsp", 0, 100, 0); // straight ahead

    const list = agent.agentEntities(10, false);
    assert(list.length === 2, "two entities, got " + list.length);
    assert(
      list[0].kind === "shells" && list[0].yaw === 0,
      "shells ahead: " + JSON.stringify(list[0]),
    );
    assert(
      list[1].kind === "grunt" && list[1].yaw === -90,
      "grunt to the right: " + JSON.stringify(list[1]),
    );

    clEntities[3].msgtime = 4; // not in the latest update
    assert(
      agent.agentEntities(10, false).length === 1,
      "stale entity dropped",
    );

    const text = agent.agentObserve({ events: false });
    assert(text.includes("#2 grunt 300u yaw-90"), text);

    // json: the same facts as fields, the player's unrounded
    clEntities[1].origin.set([0.25, -0.5, 24.125]);
    clEntities[2].angles[1] = -90;
    const obs = agent.agentObserve({ events: false, format: "json" });
    assert(obs.state === "game" && obs.ui.focus === "game", "in game");
    assert(obs.level?.map === "test", "level: " + JSON.stringify(obs.level));
    assertExists(obs.player, "no player");
    assert(
      obs.player.x === 0.25 && obs.player.y === -0.5 &&
        obs.player.z === 24.125 && obs.player.yaw === 90,
      "player: " + JSON.stringify(obs.player),
    );
    assert(
      Array.isArray(obs.player.keys) && Array.isArray(obs.player.powerups),
      "keys and powerups are lists",
    );
    assert(obs.moved === null, "observe has no moved");
    assert(
      obs.entities[0].kind === "grunt" && obs.entities[0].facing === 270,
      "the grunt faces 270: " + JSON.stringify(obs.entities[0]),
    );
    assert(!("status" in obs), "no text left in json");
  } finally {
    cls.state = saved.state;
    cls.signon = saved.signon;
    cls.demoplayback = saved.demo;
    cl.worldmodel = saved.world;
    cl.viewentity = saved.view;
    cl.playerentity = saved.player;
    cl.numEntities = saved.num;
    cl.mtime[0] = saved.mtime;
    cl.viewangles[1] = saved.yaw;
    cl.viewangles[0] = saved.pitch;
    for (let i = 0; i < 4; i++) clEntities[i] = ents[i];
  }
});
