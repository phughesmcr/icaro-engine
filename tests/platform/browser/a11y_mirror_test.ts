import {
  A11Y_ANNOUNCE_MS,
  A11Y_MENU_POLL_MS,
  A11Y_QUEUE_MAX,
  A11Y_REPEAT_MS,
  a11yCenterPrint,
  a11yFrame,
  type A11yGame,
  a11yInit,
  a11yPrompt,
  a11yRowText,
  a11yServerPrint,
  a11yShutdown,
} from "../../../src/platform/browser/a11y_mirror.ts";
import { agentCleanText } from "../../../apps/headless/agent/api.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../../support/assert.ts";

type Sources = Parameters<typeof a11yInit>[0];
type Row = Parameters<typeof a11yRowText>[0];
/** grab is false when absent */
type Menu = Omit<ReturnType<Sources["menu"]>, "grab"> & { grab?: boolean };

const assertEquals = (a: unknown, b: unknown) =>
  typeof b === "object" ? assertJson(a, b) : assertEqual(a, b);

interface FakeElement {
  id: string;
  textContent: string;
  hidden: boolean;
  tagName: string;
  style: { cssText: string };
  attributes: Record<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  /** every textContent written */
  history: string[];
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  appendChild(child: FakeElement): void;
  remove(): void;
  focus(): void;
  blur(): void;
}

// A document with the few things the mirror uses; writes counts every change
function fakeDocument() {
  function element(tag: string): FakeElement {
    let text = "", hidden = false, id = "";
    const el: FakeElement = {
      tagName: tag.toUpperCase(),
      style: { cssText: "" },
      attributes: {},
      children: [],
      parent: null,
      history: [],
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
        assertExists(el.parent);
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
    return el;
  }

  const body = element("body");
  const doc = {
    writes: 0,
    body,
    activeElement: body,
    createElement: element,
    byId(id: string): FakeElement {
      const find = (el: FakeElement): FakeElement | undefined =>
        el.id === id ? el : el.children.map(find).find((c) => c !== undefined);
      const found = find(body);
      assertExists(found, id);
      return found;
    },
  };
  return doc;
}

// A row as the menu port has it (game_module.ts ClientMenuRow)
const row = (
  id: string,
  label: string,
  value: string | null = null,
  kind = "button",
  extra: Partial<Row> = {},
): Row => ({
  id,
  label,
  kind,
  value,
  min: null,
  max: null,
  caret: null,
  ...extra,
});
const slider = (
  id: string,
  label: string,
  value: number,
  min: number,
  max: number,
) => row(id, label, String(value), "slider", { min, max });

interface State extends Omit<A11yGame, CountedInSetup> {
  /** the open menu */
  menu: Menu | null;
  menuReads: number;
  demo: boolean;
}
type CountedInSetup = "kills" | "monsters" | "secrets" | "totalSecrets";

// The mirror over a fake page and a game the test changes
function setup() {
  a11yShutdown();
  const doc = fakeDocument();
  const state: State = {
    menu: null,
    menuReads: 0,
    demo: false,
    level: null,
    title: "",
    map: "",
    health: 100,
    intermission: 0,
  };
  a11yInit({
    menuOpen: () => state.menu !== null,
    menu: () => {
      state.menuReads++;
      assertExists(state.menu);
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
    clean: agentCleanText,
  }, doc);

  return {
    doc,
    state,
    status: doc.byId("a11y-status"),
    alert: doc.byId("a11y-alert"),
    list: doc.byId("a11y-menu"),
  };
}

// Brightness runs from gamma 1 down to 0.5, as options.ts has it
const options = (cursor: number, gamma = 0.75): Menu => ({
  name: "options",
  cursor,
  rows: [
    row("options.keys", "Customize controls"),
    slider("options.gamma", "Brightness", gamma, 1, 0.5),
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
  a11yShutdown();
  assertEquals(doc.body.children.length, 0);
});

Deno.test("a new level is announced by its title, or its map name", () => {
  const { state, status } = setup();
  state.level = {};
  state.title = "the Slipgate Complex";
  state.map = "maps/e1m1.bsp";
  a11yFrame(0);
  assertEquals(status.textContent, "Level: the Slipgate Complex");

  state.level = {};
  state.title = "";
  state.map = "maps/lq_e1m2.bsp";
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "Level: lq_e1m2");

  // The same world loaded again, after a restart
  state.level = null;
  a11yFrame(A11Y_ANNOUNCE_MS + 1);
  state.level = {};
  a11yFrame(A11Y_REPEAT_MS * 3);
  assertEquals(status.history.length, 3);
});

Deno.test("centerprints and server lines are read as plain text", () => {
  const { status } = setup();
  // Gold characters, bar graphics and line breaks
  a11yCenterPrint("\x1d\x1e\x1f\nThis door opens\n  \xe5lsewhere\n");
  a11yFrame(0);
  assertEquals(status.textContent, "This door opens elsewhere");

  // QuakeC prints a pickup in pieces
  a11yServerPrint("You receive ");
  a11yServerPrint("25");
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "This door opens elsewhere");
  a11yServerPrint(" health\n");
  a11yServerPrint("\x01player: hello\n");
  a11yFrame(A11Y_ANNOUNCE_MS * 2);
  assertEquals(status.textContent, "You receive 25 health. player: hello");
});

Deno.test("the server's unended version line does not join the next one", () => {
  const { state, status } = setup();
  a11yServerPrint("\x02\nVERSION 1.09 SERVER (62091 CRC)");
  state.level = {};
  state.title = "Start";
  a11yFrame(0);
  a11yServerPrint("godmode ON\n");
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["Level: Start", "godmode ON"]);
});

Deno.test("nothing a demo says is announced", () => {
  const { state, status } = setup();
  state.demo = true;
  a11yCenterPrint("the demo's message");
  a11yServerPrint("You got the shells\n");
  a11yFrame(0);
  assertEquals(status.history.length, 0);
});

Deno.test("the polite region is written at most once an interval", () => {
  const { status } = setup();
  a11yCenterPrint("one");
  a11yFrame(0);
  a11yCenterPrint("two");
  a11yCenterPrint("three");
  a11yCenterPrint("three");
  for (let t = 16; t < A11Y_ANNOUNCE_MS; t += 16) a11yFrame(t);
  assertEquals(status.history, ["one"]);
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["one", "two. three"]);
});

Deno.test("a repeated message is dropped until the repeat time has passed", () => {
  const { status } = setup();
  // A door says this on every touch
  for (let t = 0; t < A11Y_REPEAT_MS; t += 500) {
    a11yCenterPrint("This door opens elsewhere");
    a11yFrame(t);
  }
  assertEquals(status.history.length, 1);
  a11yCenterPrint("This door opens elsewhere");
  a11yFrame(A11Y_REPEAT_MS);
  assertEquals(status.history.length, 2);
});

Deno.test("a flood keeps the engine's messages over server chatter", () => {
  const { status } = setup();
  a11yCenterPrint("first");
  a11yFrame(0);
  a11yCenterPrint("You found a secret area!");
  for (let i = 0; i < 20; i++) a11yServerPrint("line " + i + "\n");
  a11yFrame(A11Y_ANNOUNCE_MS);
  const said = status.textContent;
  assert(said.startsWith("You found a secret area! "), said);
  assert(said.includes("line 19"), said);
  assertEquals(said.split("line ").length - 1, A11Y_QUEUE_MAX - 1);
});

Deno.test("death is announced at once, assertively, and holds the rest back", () => {
  const { state, status, alert } = setup();
  state.level = {};
  state.title = "Start";
  a11yFrame(0);

  state.health = -5;
  a11yServerPrint("player was ventilated by a Grunt\n");
  a11yFrame(A11Y_ANNOUNCE_MS * 2);
  assertEquals(alert.textContent, "You died.");
  assertEquals(status.textContent, "Level: Start");
  a11yFrame(A11Y_ANNOUNCE_MS * 3);
  assertEquals(status.textContent, "player was ventilated by a Grunt");
  assertEquals(alert.history, ["You died."]);

  // The next death is a change again
  state.health = 100;
  a11yFrame(A11Y_ANNOUNCE_MS * 4);
  state.health = 0;
  a11yFrame(A11Y_ANNOUNCE_MS * 5);
  assertEquals(alert.history, ["You died.", "", "You died."]);
});

Deno.test("a y/n question is said at once, in a demo too", () => {
  const { state, alert } = setup();
  state.demo = true;
  a11yPrompt("Are you sure you want to\nstart a new game?\n");
  a11yPrompt(""); // answered
  a11yPrompt("Are you sure you want to\nstart a new game?\n");
  a11yPrompt("");
  a11yPrompt("Reset all controls. Continue? (y/n)\n");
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
  a11yFrame(0);
  state.intermission = 1;
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(
    status.textContent,
    "Level complete. Kills 3 of 10, secrets 1 of 2.",
  );
});

Deno.test("the menu is a listbox whose active option follows the cursor", () => {
  const { state, list, doc } = setup();
  state.menu = options(0);
  a11yFrame(0);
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
  a11yFrame(A11Y_MENU_POLL_MS);
  assertEquals(
    list.attributes["aria-activedescendant"],
    "a11y-row-options.gamma",
  );
  assertEquals(list.children[0].attributes["aria-selected"], "false");
  assertEquals(list.children[1].attributes["aria-selected"], "true");

  state.menu = null;
  a11yFrame(A11Y_MENU_POLL_MS * 2);
  assertEquals(list.hidden, true);
  assertEquals(list.children.length, 0);
  assertEquals(list.attributes["aria-label"], undefined);
  assert(doc.activeElement === doc.body);
});

Deno.test("an open menu is read on a throttle and written only when it changes", () => {
  const { state, doc } = setup();
  state.menu = options(0);
  for (let t = 0; t < 1000; t += 10) a11yFrame(t);
  assertEquals(state.menuReads, 1000 / A11Y_MENU_POLL_MS);
  const writes = doc.writes;
  for (let t = 1000; t < 3000; t += 10) a11yFrame(t);
  assertEquals(doc.writes, writes);

  state.menu = null;
  a11yFrame(3000);
  const closed = doc.writes;
  const reads = state.menuReads;
  for (let t = 3010; t < 4000; t += 10) a11yFrame(t);
  assertEquals(doc.writes, closed);
  assertEquals(state.menuReads, reads);
});

Deno.test("a submenu replaces the options and drops the spare ones", () => {
  const { state, list } = setup();
  state.menu = options(1);
  a11yFrame(0);
  state.menu = {
    name: "singleplayer",
    cursor: 0,
    rows: [row("singleplayer.new_game", "New Game")],
  };
  a11yFrame(A11Y_MENU_POLL_MS);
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
  a11yFrame(0);
  assertEquals(status.history.length, 0);

  state.menu = options(1, 0.7);
  a11yFrame(100);
  assertEquals(list.children[1].textContent, "Brightness: 60%");
  assertEquals(status.history, ["Brightness: 60%"]);

  // A held key: only where it got to
  state.menu = options(1, 0.65);
  a11yFrame(200);
  state.menu = options(1, 0.6);
  a11yFrame(300);
  a11yFrame(100 + A11Y_ANNOUNCE_MS);
  assertEquals(status.history, ["Brightness: 60%", "Brightness: 80%"]);
});

Deno.test("waiting for a key binding is announced", () => {
  const { state, status } = setup();
  const keys = (grab: boolean, value: string): Menu => ({
    name: "keys",
    cursor: 0,
    grab,
    rows: [row("keys.attack", "attack", value)],
  });
  state.menu = keys(false, "CTRL");
  a11yFrame(0);
  state.menu = keys(true, "CTRL");
  a11yFrame(100);
  assertEquals(status.textContent, "Press a key for attack");
  state.menu = keys(false, "MOUSE1");
  a11yFrame(100 + A11Y_ANNOUNCE_MS);
  assertEquals(status.textContent, "attack: MOUSE1");
});

Deno.test("the quit menu has no active row; a menu without rows says so", () => {
  const { state, status, list } = setup();
  state.menu = {
    name: "quit",
    cursor: -1,
    rows: [row("quit.yes", "y = quit"), row("quit.no", "n = stay")],
  };
  a11yFrame(0);
  assertEquals(
    list.attributes["aria-label"],
    "Quit? Press y to quit, n to stay",
  );
  assertEquals(list.attributes["aria-activedescendant"], undefined);
  assertEqual(
    status.textContent,
    "Quit? Press y to quit, n to stay. y = quit. n = stay.",
    "no row to focus: the menu is read out whole",
  );

  state.menu = { name: "load", cursor: 0, rows: null };
  a11yFrame(A11Y_ANNOUNCE_MS);
  assertEquals(list.hidden, true);
  assertEquals(
    status.textContent,
    "Load menu. Its contents are not read out.",
  );
});

Deno.test("a menu with no cursor row is read out as it opens and changes", () => {
  const { state, status } = setup();
  const credits = (version: string): Menu => ({
    name: "credits",
    cursor: -1,
    rows: [
      row("credits.y12", version),
      row("credits.y28", "Programming Art"),
      row("credits.y36", "  "),
    ],
  });
  state.menu = credits("Quake version 1.09 by id Software.");
  a11yFrame(0);
  assertEqual(
    status.textContent,
    "Credits. Quake version 1.09 by id Software. Programming Art.",
    "title, then each line once, blank ones left out",
  );

  a11yFrame(A11Y_ANNOUNCE_MS); // unchanged: not said again
  assertEqual(status.history.length, 1, "said once");

  state.menu = credits("Icaro");
  a11yFrame(2 * A11Y_ANNOUNCE_MS);
  assertEqual(
    status.textContent,
    "Credits. Icaro. Programming Art.",
    "a changed line",
  );
});

Deno.test("the menu does not take the focus from a text field", () => {
  const { state, doc, list } = setup();
  const input = doc.createElement("input");
  doc.activeElement = input;
  state.menu = options(0);
  a11yFrame(0);
  assert(doc.activeElement === input);
  assertEquals(list.hidden, false);

  doc.activeElement = doc.body;
  state.menu = options(1);
  a11yFrame(100);
  assert(doc.activeElement === list);
});

Deno.test("a row's text is its label, and its value if it has one", () => {
  assertEquals(a11yRowText(row("a", "Load")), "Load");
  assertEquals(a11yRowText(row("a", "Crosshair", "off")), "Crosshair: off");
});

Deno.test("a row is read by its kind: slider, picture and text", () => {
  assertEquals(
    a11yRowText(slider("a", "Screen size", 75, 30, 120)),
    "Screen size: 50%",
  );
  // max below min: the setting falls as the slider rises
  assertEquals(
    a11yRowText(slider("a", "Brightness", 0.5, 1, 0.5)),
    "Brightness: 100%",
  );
  // off the track: where the slider is drawn, at an end
  assertEquals(a11yRowText(slider("a", "Volume", 2, 0, 1)), "Volume: 100%");
  assertEquals(
    a11yRowText(row("a", "Help page 1 of 6", "gfx/help0.lmp", "pic")),
    "Help page 1 of 6",
  );
  assertEquals(
    a11yRowText(row("a", "Your name", "player", "text", { caret: 6 })),
    "Your name: player",
  );
  assertEquals(
    a11yRowText(row("a", "Room code", "", "text", { caret: 0 })),
    "Room code: blank",
  );
});
