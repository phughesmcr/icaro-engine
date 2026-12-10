import {
  A11Y_ANNOUNCE_MS,
  A11y_CenterPrint,
  A11y_Frame,
  A11y_Init,
  A11Y_MENU_POLL_MS,
  A11y_Prompt,
  A11Y_QUEUE_MAX,
  A11Y_REPEAT_MS,
  A11y_RowText,
  A11y_ServerPrint,
  A11y_Shutdown,
} from "../../../src/platform/browser/a11y_mirror.ts";
import { Agent_CleanText } from "../../../src/core/agent/agent.ts";
import { assert, assertEqual, assertJson } from "../../support/assert.js";

const assertEquals = (a, b) =>
  typeof b === "object" ? assertJson(a, b) : assertEqual(a, b);

// A document with the few things the mirror uses; writes counts every change
function fakeDocument() {
  const doc = { writes: 0, elements: [], activeElement: null };

  function element(tag) {
    let text = "", hidden = false, id = "";
    const el = {
      tagName: tag.toUpperCase(),
      style: { cssText: "" },
      attributes: {},
      children: [],
      parent: null,
      history: [], // every textContent written
      get id() {
        return id;
      },
      set id(v) {
        id = v;
        doc.writes++;
      },
      get textContent() {
        return text;
      },
      set textContent(v) {
        text = v;
        el.history.push(v);
        doc.writes++;
      },
      get hidden() {
        return hidden;
      },
      set hidden(v) {
        hidden = v;
        doc.writes++;
      },
      setAttribute(name, value) {
        el.attributes[name] = value;
        doc.writes++;
      },
      removeAttribute(name) {
        delete el.attributes[name];
        doc.writes++;
      },
      appendChild(child) {
        child.parent = el;
        el.children.push(child);
        doc.writes++;
      },
      remove() {
        const at = el.parent.children.indexOf(el);
        el.parent.children.splice(at, 1);
        doc.writes++;
      },
      focus() {
        doc.activeElement = el;
      },
      blur() {
        if (doc.activeElement === el) doc.activeElement = doc.body;
      },
    };
    doc.elements.push(el);
    return el;
  }

  doc.createElement = element;
  doc.body = element("body");
  doc.activeElement = doc.body;
  doc.byId = (id) => {
    const find = (el) =>
      el.id === id ? el : el.children.map(find).find((c) => c !== undefined);
    return find(doc.body);
  };
  return doc;
}

const row = (id, label, value = null) => ({ id, label, value });

// The mirror over a fake page and a game the test changes
function setup() {
  A11y_Shutdown();
  const doc = fakeDocument();
  const state = {
    menu: null, // { menu, cursor, grab, rows } while a menu is open
    menuReads: 0,
    demo: false,
    level: null,
    title: "",
    map: "",
    health: 100,
    intermission: 0,
  };
  A11y_Init({
    menuOpen: () => state.menu !== null,
    menu: () => {
      state.menuReads++;
      return { grab: false, ...state.menu };
    },
    game: (out) => {
      out.level = state.level;
      out.title = state.title;
      out.map = state.map;
      out.health = state.health;
      out.intermission = state.intermission;
      out.kills = 3;
      out.monsters = 10;
      out.secrets = 1;
      out.totalSecrets = 2;
    },
    demo: () => state.demo,
    clean: Agent_CleanText,
  }, doc);

  return {
    doc,
    state,
    status: doc.byId("a11y-status"),
    alert: doc.byId("a11y-alert"),
    list: doc.byId("a11y-menu"),
  };
}

const options = (cursor, gamma = "50%") => ({
  menu: "options",
  cursor,
  rows: [
    row("options.keys", "Customize controls"),
    row("options.gamma", "Brightness", gamma),
  ],
});

Deno.test("the live regions are in the page, empty and polite or assertive", () => {
  const { status, alert, list, doc } = setup();
  assertEquals(status.attributes.role, "status");
  assertEquals(status.attributes["aria-live"], "polite");
  assertEquals(alert.attributes.role, "alert");
  assertEquals(list.attributes.role, "listbox");
  assertEquals(list.hidden, true);
  assertEquals(status.textContent, "");
  assertEquals(alert.textContent, "");
  assert(doc.byId("a11y-mirror").style.cssText.includes("clip-path"));
  A11y_Shutdown();
  assertEquals(doc.body.children.length, 0);
});

Deno.test("a new level is announced by its title, or its map name", () => {
  const { state, status } = setup();
  state.level = {};
  state.title = "the Slipgate Complex";
  state.map = "maps/e1m1.bsp";
  A11y_Frame(0);
  assertEquals(status.textContent, "Level: the Slipgate Complex");

  state.level = {};
  state.title = "";
  state.map = "maps/lq_e1m2.bsp";
  A11y_Frame(A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "Level: lq_e1m2");

  // The same world loaded again, after a restart
  state.level = null;
  A11y_Frame(A11Y_ANNOUNCE_MS + 1);
  state.level = {};
  A11y_Frame(A11Y_REPEAT_MS * 3);
  assertEquals(status.history.length, 3);
});

Deno.test("centerprints and server lines are read as plain text", () => {
  const { status } = setup();
  // Gold characters, bar graphics and line breaks
  A11y_CenterPrint("\x1d\x1e\x1f\nThis door opens\n  \xe5lsewhere\n");
  A11y_Frame(0);
  assertEquals(status.textContent, "This door opens elsewhere");

  // QuakeC prints a pickup in pieces
  A11y_ServerPrint("You receive ");
  A11y_ServerPrint("25");
  A11y_Frame(A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "This door opens elsewhere");
  A11y_ServerPrint(" health\n");
  A11y_ServerPrint("\x01player: hello\n");
  A11y_Frame(A11Y_ANNOUNCE_MS * 2);
  assertEquals(status.textContent, "You receive 25 health. player: hello");
});

Deno.test("the server's unended version line does not join the next one", () => {
  const { state, status } = setup();
  A11y_ServerPrint("\x02\nVERSION 1.09 SERVER (62091 CRC)");
  state.level = {};
  state.title = "Start";
  A11y_Frame(0);
  A11y_ServerPrint("godmode ON\n");
  A11y_Frame(A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["Level: Start", "godmode ON"]);
});

Deno.test("nothing a demo says is announced", () => {
  const { state, status } = setup();
  state.demo = true;
  A11y_CenterPrint("the demo's message");
  A11y_ServerPrint("You got the shells\n");
  A11y_Frame(0);
  assertEquals(status.history.length, 0);
});

Deno.test("the polite region is written at most once an interval", () => {
  const { status } = setup();
  A11y_CenterPrint("one");
  A11y_Frame(0);
  A11y_CenterPrint("two");
  A11y_CenterPrint("three");
  A11y_CenterPrint("three");
  for (let t = 16; t < A11Y_ANNOUNCE_MS; t += 16) A11y_Frame(t);
  assertEquals(status.history, ["one"]);
  A11y_Frame(A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["one", "two. three"]);
});

Deno.test("a repeated message is dropped until the repeat time has passed", () => {
  const { status } = setup();
  // A door says this on every touch
  for (let t = 0; t < A11Y_REPEAT_MS; t += 500) {
    A11y_CenterPrint("This door opens elsewhere");
    A11y_Frame(t);
  }
  assertEquals(status.history.length, 1);
  A11y_CenterPrint("This door opens elsewhere");
  A11y_Frame(A11Y_REPEAT_MS);
  assertEquals(status.history.length, 2);
});

Deno.test("a flood keeps the engine's messages over server chatter", () => {
  const { status } = setup();
  A11y_CenterPrint("first");
  A11y_Frame(0);
  A11y_CenterPrint("You found a secret area!");
  for (let i = 0; i < 20; i++) A11y_ServerPrint("line " + i + "\n");
  A11y_Frame(A11Y_ANNOUNCE_MS);
  const said = status.textContent;
  assert(said.startsWith("You found a secret area! "), said);
  assert(said.includes("line 19"), said);
  assertEquals(said.split("line ").length - 1, A11Y_QUEUE_MAX - 1);
});

Deno.test("death is announced at once, assertively, and holds the rest back", () => {
  const { state, status, alert } = setup();
  state.level = {};
  state.title = "Start";
  A11y_Frame(0);

  state.health = -5;
  A11y_ServerPrint("player was ventilated by a Grunt\n");
  A11y_Frame(A11Y_ANNOUNCE_MS * 2);
  assertEquals(alert.textContent, "You died.");
  assertEquals(status.textContent, "Level: Start");
  A11y_Frame(A11Y_ANNOUNCE_MS * 3);
  assertEquals(status.textContent, "player was ventilated by a Grunt");
  assertEquals(alert.history, ["You died."]);

  // The next death is a change again
  state.health = 100;
  A11y_Frame(A11Y_ANNOUNCE_MS * 4);
  state.health = 0;
  A11y_Frame(A11Y_ANNOUNCE_MS * 5);
  assertEquals(alert.history, ["You died.", "", "You died."]);
});

Deno.test("a y/n question is said at once, in a demo too", () => {
  const { state, alert } = setup();
  state.demo = true;
  A11y_Prompt("Are you sure you want to\nstart a new game?\n");
  A11y_Prompt(""); // answered
  A11y_Prompt("Are you sure you want to\nstart a new game?\n");
  A11y_Prompt("");
  A11y_Prompt("Reset all controls. Continue? (y/n)\n");
  assertEquals(alert.history, [
    "Are you sure you want to start a new game? Press y or n.",
    "",
    "Are you sure you want to start a new game? Press y or n.",
    "",
    "Reset all controls. Continue? (y/n)",
  ]);
});

Deno.test("the intermission is announced with kills and secrets", () => {
  const { state, status } = setup();
  state.level = {};
  A11y_Frame(0);
  state.intermission = 1;
  A11y_Frame(A11Y_ANNOUNCE_MS);
  assertEquals(
    status.textContent,
    "Level complete. Kills 3 of 10, secrets 1 of 2.",
  );
});

Deno.test("the menu is a listbox whose active option follows the cursor", () => {
  const { state, list, doc } = setup();
  state.menu = options(0);
  A11y_Frame(0);
  assertEquals(list.hidden, false);
  assertEquals(list.attributes["aria-label"], "Options menu");
  assertEquals(list.children.map((c) => c.textContent), [
    "Customize controls",
    "Brightness: 50%",
  ]);
  assertEquals(
    list.attributes["aria-activedescendant"],
    "a11y-row-options.keys",
  );
  assertEquals(list.children[0].attributes["aria-selected"], "true");
  assert(doc.activeElement === list);

  state.menu = options(1);
  A11y_Frame(A11Y_MENU_POLL_MS);
  assertEquals(
    list.attributes["aria-activedescendant"],
    "a11y-row-options.gamma",
  );
  assertEquals(list.children[0].attributes["aria-selected"], "false");
  assertEquals(list.children[1].attributes["aria-selected"], "true");

  state.menu = null;
  A11y_Frame(A11Y_MENU_POLL_MS * 2);
  assertEquals(list.hidden, true);
  assertEquals(list.children.length, 0);
  assertEquals(list.attributes["aria-label"], undefined);
  assert(doc.activeElement === doc.body);
});

Deno.test("an open menu is read on a throttle and written only when it changes", () => {
  const { state, doc } = setup();
  state.menu = options(0);
  for (let t = 0; t < 1000; t += 10) A11y_Frame(t);
  assertEquals(state.menuReads, 1000 / A11Y_MENU_POLL_MS);
  const writes = doc.writes;
  for (let t = 1000; t < 3000; t += 10) A11y_Frame(t);
  assertEquals(doc.writes, writes);

  state.menu = null;
  A11y_Frame(3000);
  const closed = doc.writes;
  const reads = state.menuReads;
  for (let t = 3010; t < 4000; t += 10) A11y_Frame(t);
  assertEquals(doc.writes, closed);
  assertEquals(state.menuReads, reads);
});

Deno.test("a submenu replaces the options and drops the spare ones", () => {
  const { state, list } = setup();
  state.menu = options(1);
  A11y_Frame(0);
  state.menu = {
    menu: "singleplayer",
    cursor: 0,
    rows: [row("singleplayer.new_game", "New Game")],
  };
  A11y_Frame(A11Y_MENU_POLL_MS);
  assertEquals(list.attributes["aria-label"], "Single player menu");
  assertEquals(list.children.map((c) => c.id), [
    "a11y-row-singleplayer.new_game",
  ]);
  assertEquals(
    list.attributes["aria-activedescendant"],
    "a11y-row-singleplayer.new_game",
  );
});

Deno.test("a value changed under the cursor is announced, the latest only", () => {
  const { state, status, list } = setup();
  state.menu = options(1);
  A11y_Frame(0);
  assertEquals(status.history.length, 0);

  state.menu = options(1, "60%");
  A11y_Frame(100);
  assertEquals(list.children[1].textContent, "Brightness: 60%");
  assertEquals(status.history, ["Brightness: 60%"]);

  // A held key: only where it got to
  state.menu = options(1, "70%");
  A11y_Frame(200);
  state.menu = options(1, "80%");
  A11y_Frame(300);
  A11y_Frame(100 + A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["Brightness: 60%", "Brightness: 80%"]);
});

Deno.test("waiting for a key binding is announced", () => {
  const { state, status } = setup();
  const keys = (grab, value) => ({
    menu: "keys",
    cursor: 0,
    grab,
    rows: [row("keys.attack", "attack", value)],
  });
  state.menu = keys(false, "CTRL");
  A11y_Frame(0);
  state.menu = keys(true, "CTRL");
  A11y_Frame(100);
  assertEquals(status.textContent, "Press a key for attack");
  state.menu = keys(false, "MOUSE1");
  A11y_Frame(100 + A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "attack: MOUSE1");
});

Deno.test("the quit menu has no active row; a menu without rows says so", () => {
  const { state, status, list } = setup();
  state.menu = {
    menu: "quit",
    cursor: -1,
    rows: [row("quit.yes", "y = quit"), row("quit.no", "n = stay")],
  };
  A11y_Frame(0);
  assertEquals(
    list.attributes["aria-label"],
    "Quit? Press y to quit, n to stay",
  );
  assertEquals(list.attributes["aria-activedescendant"], undefined);

  state.menu = { menu: "load", cursor: 0, rows: null };
  A11y_Frame(100);
  assertEquals(list.hidden, true);
  assertEquals(
    status.textContent,
    "Load menu. Its contents are not read out.",
  );
});

Deno.test("the menu does not take the focus from a text field", () => {
  const { state, doc, list } = setup();
  const input = doc.createElement("input");
  doc.activeElement = input;
  state.menu = options(0);
  A11y_Frame(0);
  assert(doc.activeElement === input);
  assertEquals(list.hidden, false);

  doc.activeElement = doc.body;
  state.menu = options(1);
  A11y_Frame(100);
  assert(doc.activeElement === list);
});

Deno.test("a row's text is its label, and its value if it has one", () => {
  assertEquals(A11y_RowText(row("a", "Load")), "Load");
  assertEquals(A11y_RowText(row("a", "Crosshair", "off")), "Crosshair: off");
});
