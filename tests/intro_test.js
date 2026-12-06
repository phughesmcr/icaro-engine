// intro.ts: the launcher that gates every game-data fetch on a
// person's click. fetch is replaced with a recorder for each test, so a
// test fails if anything is fetched before the click, and the page runs
// against a minimal stand-in for the DOM.

import { BACKDROPS } from "../tools/base/launcher_art.js";
import { assert } from "./support/assert.js";
import {
  Intro_AfterPaint,
  Intro_Decide,
  Intro_Describe,
  Intro_FirstPad,
  Intro_Gate,
  Intro_IsDevHost,
  Intro_LocalLibreQuake,
  Intro_LocalPaks,
  Intro_NextFocus,
  INTRO_PAD_BACK,
  INTRO_PAD_NEXT,
  INTRO_PAD_PRESS,
  INTRO_PAD_PREV,
  INTRO_PAD_SETTLE,
  Intro_PadStep,
  INTRO_PLAYED_KEY,
  Intro_RoomCode,
  Intro_SaveData,
  Intro_Want,
} from "../src/platform/browser/intro.ts";
import { RTCLOBBY_ROOM_CODE } from "../src/platform/browser/net_rtclobby.ts";
import { LQ_Error, LQ_RELEASES } from "../src/platform/browser/librequake.ts";
import {
  UD_CHOICE_KEY,
  UD_LQ_MANIFEST,
} from "../src/platform/browser/userdata.ts";
import {
  Pak_ForgetPrefetched,
  Pak_Prefetch,
} from "../src/platform/pak_prefetch.ts";
import { URLCfg_DefaultGameSearch } from "../src/platform/browser/url_config.ts";

const GAME_VIEWPORT = "width=device-width, user-scalable=no";

class FakeElement {
  constructor(doc, tag) {
    this.doc = doc;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.textContent = "";
    this.listeners = new Map();
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.id = "";
    this.className = "";
    this.value = "";
    this.attributes = new Map();
  }
  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (this.parent === null) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  replaceChildren() {
    for (const c of [...this.children]) c.remove();
  }
  addEventListener(type, fn) {
    this.listeners.set(type, fn);
  }
  focus() {
    this.doc.focused = this;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  // tag names only, as the launcher's "a, button, input"
  querySelectorAll(selector) {
    const tags = selector.split(",").map((s) => s.trim().toUpperCase());
    return [...this.walk()].filter((el) => tags.includes(el.tagName));
  }
  get clientHeight() {
    return 400;
  }
  scrollBy(_x, y) {
    this.scrolled = (this.scrolled ?? 0) + y;
  }
  // a click as the page gets it: ignored while disabled
  click() {
    if (this.disabled) return undefined;
    return this.listeners.get("click")?.();
  }
  *walk() {
    yield this;
    for (const c of this.children) yield* c.walk();
  }
}

function fakeDocument() {
  const doc = {
    focused: null,
    get activeElement() {
      return this.focused;
    },
  };
  doc.createElement = (tag) => new FakeElement(doc, tag);
  doc.head = new FakeElement(doc, "head");
  doc.body = new FakeElement(doc, "body");
  // index.html's viewport, which the launcher changes while it is up
  doc.viewport = new FakeElement(doc, "meta");
  doc.viewport.setAttribute("content", GAME_VIEWPORT);
  doc.querySelector = (selector) =>
    selector === 'meta[name="viewport"]' ? doc.viewport : null;
  doc.getElementById = (id) => {
    for (const root of [doc.head, doc.body]) {
      for (const el of root.walk()) if (el.id === id) return el;
    }
    return null;
  };
  doc.buttons = () =>
    [...doc.body.walk()].filter((el) =>
      el.tagName === "BUTTON" && el.hidden === false
    );
  doc.field = (className) =>
    [...doc.body.walk()].find((el) => el.className === className);
  doc.button = (pattern) => {
    const b = doc.buttons().find((el) => pattern.test(el.textContent));
    if (b === undefined) {
      throw new Error(
        "no button " + pattern + " in " +
          doc.buttons().map((el) => el.textContent).join(" | "),
      );
    }
    return b;
  };
  doc.text = () => [...doc.body.walk()].map((el) => el.textContent).join("\n");
  return doc;
}

// A store holding the given keys (see src/userdata.ts)
function fakeStore(files = {}) {
  const map = new Map(Object.entries(files));
  return {
    list: () =>
      Promise.resolve([...map].map(([key, b]) => ({ key, size: b.size }))),
    get: (key) => Promise.resolve(map.get(key) ?? null),
    put: (key, blob) => {
      map.set(key, blob);
      return Promise.resolve();
    },
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

const INSTALLED = {
  [UD_LQ_MANIFEST]: new Blob([
    JSON.stringify({ version: "v0.09-beta", variant: "full", files: 60 }),
  ]),
};

function fakeEnv(
  { storage = {}, store = fakeStore(), install, saveData = false } = {},
) {
  const local = new Map(Object.entries(storage));
  const env = {
    document: fakeDocument(),
    local,
    get: (k) => local.get(k) ?? null,
    set: (k, v) => local.set(k, v),
    remember: (base) => local.set(UD_CHOICE_KEY, base),
    openStore: () => Promise.resolve(store),
    installs: [],
    install: install ?? ((release, opts) => {
      env.installs.push(release);
      opts.onProgress("download", release.size, release.size);
      return Promise.resolve({});
    }),
    imports: [],
    importPaks: async (files) => {
      env.imports.push(...files.map((f) => f.name));
      for (const f of files) {
        const name = f.name === "pak0.pak" ? "static/pak0.pak" : f.name;
        await store.put(name, new Blob(["PACK"]));
      }
      return { lines: files.map((f) => f.name + ": added"), paks: 1 };
    },
    persist: () => {},
    navigated: [],
    navigate: (query) => env.navigated.push(query),
    canDrop: () => true,
    // nothing is painted until a test calls paint()
    painted: [],
    afterPaint: (fn) => env.painted.push(fn),
    paint: () => env.painted.splice(0).forEach((fn) => fn()),
    saveData: () => saveData,
    prefetch: Pak_Prefetch,
    // no pad until a test plugs one in; frames run when a test calls frame()
    pad: null,
    gamepads: () => [env.pad],
    frames: [],
    frame: (fn) => env.frames.push(fn),
    active: false,
    userActive: () => env.active,
  };
  return env;
}

// Runs fn with fetch recording every call; returns the calls
async function withFetchRecorder(fn) {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = (input) => {
    calls.push(String(input?.url ?? input));
    return Promise.reject(new Error("no network in this test"));
  };
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = saved;
  }
  return calls;
}

// Lets the gate's awaits (store, manifest) run up to its page
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const params = (q) => new URLSearchParams(q);

Deno.test("Intro_Want: the URL's content, else the last pick, else LibreQuake", () => {
  const want = (q, choice = null, id1 = false, played = false) =>
    JSON.stringify(Intro_Want(params(q), choice, id1, played));
  const is = (base, named, missing) =>
    JSON.stringify(
      missing === undefined ? { base, named } : { base, named, missing },
    );
  // a fresh profile starts in Icaro's base
  assert(want("") === is("icaro", false), "first visit");
  // played before with no pick: LibreQuake, as before the launcher
  assert(
    want("", null, false, true) === is("librequake", false),
    "played, no pick",
  );
  assert(
    want("", null, true, true) === is("librequake", false),
    "played, no pick, id1 stored",
  );
  assert(want("", "icaro", false, true) === is("icaro", false), "picked Icaro");
  assert(want("", "librequake") === is("librequake", false), "picked LQ");
  // remembered id's data: only with its pak0 stored
  assert(want("", "id1") === is("librequake", false), "id1 not stored");
  assert(want("", "id1", true) === is(null, false), "id1 stored");
  // ?base=id1
  assert(
    want("?base=id1") === is("librequake", true, true),
    "?base=id1, nothing stored",
  );
  assert(want("?base=id1", null, true) === is(null, true, false), "stored");
  assert(
    want("?game=hipnotic") === is("librequake", true, true),
    "mission pack, nothing stored",
  );
  assert(
    want("?game=hipnotic", null, true) === is(null, true, false),
    "mission pack, stored",
  );
  assert(want("?base=rerelease") === is("rerelease", true), "rerelease");
  assert(want("?base=librequake") === is("librequake", true), "?base=LQ");
  assert(want("?base=nope") === is("nope", true), "unknown base passed on");
  // rooms and map links start LibreQuake, even with id's data stored
  for (const q of ["?room=abc", "?agent=lockstep&map=lq_e1m1&skill=1"]) {
    for (const id1 of [false, true]) {
      assert(
        want(q, "id1", id1) === is("librequake", true, false),
        q + " id1=" + id1,
      );
    }
  }
  assert(
    want("?base=librequake&map=lq_e1m1") === is("librequake", true),
    "LibreQuake map link",
  );
});

Deno.test("Intro_Decide lets a returning player through unless it must download", () => {
  const decide = (q, installed, choice = null, id1 = false) =>
    Intro_Decide({ params: params(q), played: true, choice, installed, id1 });
  assert(decide("", true).start === "librequake", "LibreQuake installed");
  assert("ask" in decide("", false), "LibreQuake not there: ask");
  assert(decide("", false, "id1", true).start === null, "picked id's data");
  assert(
    decide("", true, "id1").start === "librequake",
    "remembered id's data, none stored: LibreQuake",
  );
  assert(
    "ask" in decide("", false, "id1"),
    "remembered id's data, none stored, no LibreQuake: ask",
  );
  assert(decide("?game=rogue", false, null, true).start === null, "pack");
  assert("ask" in decide("?base=librequake", false), "LQ link, not there");
  assert(
    decide("?room=abc", true, "id1", true).start === "librequake",
    "room",
  );
  // a link to id's data with none stored always shows its page, even with
  // LibreQuake installed, and never starts id's data
  const d = decide("?base=id1", true);
  assert("ask" in d && d.ask.missing === true, "?base=id1, nothing stored");
  assert(decide("?base=id1", true, null, true).start === null, "stored");
});

// docs/design/intro-design-2026-12.md, "What a launch starts afterwards", one
// case per row: start = the game starts at once, ask = the launcher shows
Deno.test("Intro_Decide: the launch table", () => {
  const decide = (q, state = {}) =>
    Intro_Decide({
      params: params(q),
      played: false,
      choice: null,
      installed: false,
      id1: false,
      ...state,
    });
  const starts = (d, base) => "start" in d && d.start === base;
  const asks = (d, base, named, missing) =>
    "ask" in d && d.ask.base === base && d.ask.named === named &&
    (d.ask.missing === true) === missing;
  const back = { played: true, installed: true, id1: true };

  // First visit, bare URL: the launcher, Play is the base, whatever is stored
  for (const installed of [false, true]) {
    for (const id1 of [false, true]) {
      assert(
        asks(decide("", { installed, id1 }), "icaro", false, false),
        `first, installed=${installed} id1=${id1}`,
      );
    }
  }
  assert(
    "ask" in decide("?agent=lockstep&map=lq_e1m1", { installed: true }),
    "an agent link on a first visit",
  );
  // Returning, a remembered pick: straight to that game
  for (
    const [choice, base] of [["icaro", "icaro"], ["librequake", "librequake"], [
      "id1",
      null,
    ]]
  ) {
    assert(starts(decide("", { ...back, choice }), base), "pick " + choice);
  }
  // the base needs no download, so it starts without LibreQuake
  assert(
    starts(decide("", { played: true, choice: "icaro" }), "icaro"),
    "Icaro without LibreQuake",
  );
  // Played, no remembered pick: LibreQuake, not the base
  assert(starts(decide("", back), "librequake"), "played, no pick");
  // Returning, LibreQuake evicted: the launcher, on LibreQuake
  for (const choice of [null, "librequake"]) {
    assert(
      asks(decide("", { played: true, choice }), "librequake", false, false),
      "evicted, pick " + choice,
    );
  }
  // ?base=: that basedir
  for (const base of ["icaro", "librequake", "rerelease"]) {
    const q = "?base=" + base;
    assert(
      starts(decide(q, { ...back, choice: "id1" }), base),
      q + " returning",
    );
    assert(asks(decide(q), base, true, false), q + " first visit");
  }
  assert(starts(decide("?base=id1", back), null), "?base=id1");
  // ?game=: id1's data
  assert(
    starts(decide("?game=rogue", { ...back, choice: "icaro" }), null),
    "g",
  );
  // ?room= or ?map= without ?base: LibreQuake, whatever was picked
  for (const q of ["?room=abc", "?map=lq_e1m1"]) {
    for (const choice of [null, "icaro", "id1"]) {
      assert(starts(decide(q, { ...back, choice }), "librequake"), q);
    }
    assert(asks(decide(q), "librequake", true, false), q + " first visit");
  }
  // Data a link needs is not there
  for (const q of ["?base=id1", "?game=rogue"]) {
    assert(
      asks(
        decide(q, { played: true, installed: true }),
        "librequake",
        true,
        true,
      ),
      q + " missing",
    );
  }
  // ?launcher=1 shows the launcher where it would be skipped; no other value
  assert(
    asks(
      decide("?launcher=1", { ...back, choice: "icaro" }),
      "icaro",
      false,
      false,
    ),
    "launcher=1",
  );
  assert(
    asks(decide("?launcher=1&base=icaro", back), "icaro", true, false),
    "launcher=1 on a link",
  );
  assert(
    asks(
      decide("?launcher=1&map=lq_e1m1", { installed: true, devMap: true }),
      "librequake",
      true,
      false,
    ),
    "launcher=1 on a dev map link",
  );
  for (const value of ["0", "true", "", "2"]) {
    assert(
      starts(decide("?launcher=" + value, back), "librequake"),
      "launcher=" + value,
    );
  }
});

const labels = (env) => env.document.buttons().map((b) => b.textContent);
const headings = (env) =>
  [...env.document.body.walk()].filter((el) => el.tagName === "H2")
    .map((el) => el.textContent);

// The gate, run up to its page
async function open(q, env) {
  const gate = { base: undefined };
  gate.done = Intro_Gate(params(q), env).then((b) => gate.base = b);
  await settle();
  await settle();
  return gate;
}

Deno.test("Intro_Gate: a first visit has the base's Play focused, and one press starts it", async () => {
  const env = fakeEnv();
  const loading = env.document.createElement("div");
  loading.id = "loading";
  env.document.body.appendChild(loading);
  const gate = await open("", env);
  assert(loading.getAttribute("aria-hidden") === "true", "shell hidden");
  assert(
    headings(env).join("|") ===
      "Icaro|LibreQuake|Your Quake data|Multiplayer",
    "cards: " + headings(env).join("|"),
  );
  const play = env.document.focused;
  assert(play.textContent === "Play", "focused: " + play.textContent);
  assert(play.className === "intro-main", "main");
  assert(
    env.document.viewport.getAttribute("content").includes("user-scalable") ===
      false,
    "the launcher can be zoomed",
  );
  play.click();
  assert(loading.getAttribute("aria-hidden") === null, "shell back");
  assert(await gate.done === "icaro", "Icaro's base");
  assert(env.installs.length === 0, "no download");
  assert(env.local.get(UD_CHOICE_KEY) === "icaro", "remembered");
  assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played");
  assert(
    env.document.viewport.getAttribute("content") === GAME_VIEWPORT,
    "the game's viewport is back",
  );
});

Deno.test("Intro_Gate: the style draws both of the art's backdrops", async () => {
  const env = fakeEnv();
  const gate = await open("", env);
  const style = env.document.getElementById("intro-style").textContent;
  for (const path of Object.keys(BACKDROPS)) {
    assert(style.includes('url("' + path + '")'), "no " + path);
  }
  env.document.focused.click();
  await gate.done;
});

Deno.test("Intro_Gate: with LibreQuake evicted its button has the focus", async () => {
  for (const choice of [null, "librequake"]) {
    const storage = { [INTRO_PLAYED_KEY]: "1" };
    if (choice !== null) storage[UD_CHOICE_KEY] = choice;
    const env = fakeEnv({ storage });
    await open("", env);
    assert(
      /^Download LibreQuake/.test(env.document.focused.textContent),
      "focused: " + env.document.focused.textContent,
    );
    assert(labels(env).includes("Play"), "the base is still offered");
  }
});

Deno.test("Intro_Gate: ?launcher=1 shows the launcher on the last pick", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  const gate = await open("?launcher=1", env);
  assert(env.document.focused.textContent === "Play LibreQuake", "focus");
  env.document.button(/^Play$/).click();
  assert(await gate.done === "icaro", "the base can be picked");
  assert(env.local.get(UD_CHOICE_KEY) === "icaro", "and is remembered");
});

Deno.test("Intro_Gate: a link shows only what can start it, and why", async () => {
  let env = fakeEnv();
  await open("?map=lq_e1m1", env);
  assert(headings(env).join("|") === "LibreQuake", headings(env).join("|"));
  assert(/map by name/.test(env.document.text()), "why, for a map");

  env = fakeEnv();
  await open("?room=abc", env);
  assert(/lobby rooms use/.test(env.document.text()), "why, for a room");

  env = fakeEnv();
  const gate = await open("?base=icaro", env);
  assert(headings(env).join("|") === "Icaro", headings(env).join("|"));
  assert(labels(env).join("|") === "Play", labels(env).join("|"));
  env.document.button(/^Play$/).click();
  assert(await gate.done === "icaro", "the base");
  assert(!env.local.has(UD_CHOICE_KEY), "a link's content isn't remembered");
});

Deno.test("Intro_Gate: a link without its data takes the player's paks", async () => {
  const env = fakeEnv();
  const gate = await open("?base=id1", env);
  assert(
    headings(env).join("|") === "LibreQuake|Your Quake data",
    headings(env).join("|"),
  );
  const input = [...env.document.body.walk()].find((el) => el.type === "file");
  assert(input !== undefined && input.accept === undefined, "a pak input");

  input.files = [{ name: "autoexec.cfg" }];
  await input.listeners.get("change")();
  assert(env.imports.length === 0, "only paks are imported");

  input.files = [{ name: "pak0.pak" }, { name: "config.cfg" }];
  await input.listeners.get("change")();
  assert(env.imports.join() === "pak0.pak", env.imports.join());
  assert(env.document.focused.textContent === "Play Quake", "Play focused");
  assert(
    env.document.buttons().filter((b) => b.className === "intro-main")
      .length === 1,
    "one main button",
  );
  env.document.focused.click();
  assert(await gate.done === null, "id's data");
});

Deno.test("Intro_Gate: a mission pack link waits for the pack's pak too", async () => {
  const store = fakeStore();
  const env = fakeEnv({ store });
  env.importPaks = async (files) => {
    for (const f of files) {
      await store.put("static/" + f.name, new Blob(["PACK"]));
    }
    return { lines: files.map((f) => f.name + ": added"), paks: files.length };
  };
  await open("?game=hipnotic", env);
  const input = [...env.document.body.walk()].find((el) => el.type === "file");
  const add = async (name) => {
    input.files = [{ name }];
    await input.listeners.get("change")();
  };
  await add("pak0.pak");
  assert(!labels(env).some((l) => /^Play Quake/.test(l)), "not yet");
  assert(/Still needed/.test(env.document.text()), "says what is missing");
  await add("hipnotic/pak0.pak");
  assert(env.document.focused.textContent === "Play Quake", "now");
  await add("pak1.pak");
  assert(
    labels(env).filter((l) => /^Play Quake/.test(l)).join() ===
      "Play Quake (registered)",
    labels(env).join("|"),
  );
});

Deno.test("Intro_Gate: an import and a download can't overlap", async () => {
  let added, fail;
  const env = fakeEnv({
    install: () => new Promise((_resolve, reject) => fail = reject),
  });
  env.importPaks = () => new Promise((resolve) => added = resolve);
  await open("?base=id1", env);
  const input = [...env.document.body.walk()].find((el) => el.type === "file");
  const download = env.document.button(/^Download LibreQuake/);

  input.files = [{ name: "pak0.pak" }];
  const importing = input.listeners.get("change")();
  assert(download.disabled && input.disabled, "waits for the import");
  added({ lines: [], paks: 0 });
  await importing;
  assert(download.disabled === false && input.disabled === false, "free");

  const done = download.click();
  assert(input.disabled, "no import during a download");
  const page = env.document.getElementById("intro");
  page.listeners.get("drop")({
    preventDefault: () => {},
    dataTransfer: { files: [{ name: "pak0.pak" }] },
  });
  assert(
    /drop the paks again/.test(
      env.document.getElementById("intro-add-status").textContent,
    ),
    "a drop during a download says to wait",
  );
  fail(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(input.disabled === false, "free after a pause");
});

Deno.test("Intro_Gate: focus moves to Pause during a download and back after", async () => {
  let fail;
  const env = fakeEnv({
    install: () => new Promise((_resolve, reject) => fail = reject),
  });
  await open("", env);
  const download = env.document.button(/^Download LibreQuake/);
  const done = download.click();
  assert(env.document.focused.textContent === "Pause download", "pause");
  assert(env.document.button(/^Play$/).disabled, "Play waits");
  fail(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(env.document.focused === download, "back on the download button");
  assert(env.document.button(/^Play$/).disabled === false, "Play again");
});

Deno.test("Intro_RoomCode takes the lobby's two shapes of code and nothing else", () => {
  assert(Intro_RoomCode(" abc123 ") === "ABC123", "a lobby room, upper-cased");
  assert(Intro_RoomCode("k7q2xmab") === "K7Q2XMAB", "a browser-hosted room");
  assert(RTCLOBBY_ROOM_CODE.test("K7Q2XMAB"), "as the WebRTC driver reads it");
  for (
    const bad of [
      null,
      "",
      "ABC12",
      "ABC1234",
      "ABCDEFG0", // 0 isn't in a browser-hosted room's alphabet
      "ABC-12",
      'ABC123";quit',
      "https://example.com/?room=ABC123",
    ]
  ) {
    assert(Intro_RoomCode(bad) === null, "refused: " + bad);
  }
});

// The Multiplayer card's field, and Enter in it
const codeField = (env) => env.document.field("intro-code");
const enter = (field) =>
  field.listeners.get("keydown")({ key: "Enter", preventDefault: () => {} });

Deno.test("Intro_Gate: a room code joins through ?room=, by button or Enter", async () => {
  for (const press of ["button", "enter"]) {
    const env = fakeEnv({ store: fakeStore(INSTALLED) });
    const fetched = await withFetchRecorder(async () => {
      await open("", env);
      codeField(env).value = " abc123";
      if (press === "enter") enter(codeField(env));
      else env.document.button(/^Join room$/).click();
    });
    assert(fetched.length === 0, "fetched " + fetched.join());
    assert(env.navigated.join() === "?room=ABC123", env.navigated.join());
    assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played");
    assert(!env.local.has(UD_CHOICE_KEY), "a room isn't remembered");
  }
});

Deno.test("Intro_Gate: joining without LibreQuake doesn't count as having played", async () => {
  const env = fakeEnv();
  await open("", env);
  assert(/offers the download first/.test(env.document.text()), "says so");
  codeField(env).value = "ABC123";
  env.document.button(/^Join room$/).click();
  assert(env.navigated.join() === "?room=ABC123", env.navigated.join());
  assert(!env.local.has(INTRO_PLAYED_KEY), "not played");
  assert(env.installs.length === 0, "no download from this page");
});

Deno.test("Intro_Gate: a bad room code stays on the page and says why", async () => {
  const env = fakeEnv();
  await open("", env);
  codeField(env).value = "nope";
  env.document.button(/^Join room$/).click();
  assert(env.navigated.length === 0, "not joined");
  assert(/6 or 8 letters/.test(env.document.text()), "why");
  assert(env.document.focused === codeField(env), "back in the field");
  assert(!env.local.has(INTRO_PLAYED_KEY), "not played");
});

Deno.test("Intro_Gate: a room can't be joined during a download", async () => {
  let fail;
  const env = fakeEnv({
    install: () => new Promise((_resolve, reject) => fail = reject),
  });
  await open("", env);
  const done = env.document.button(/^Download LibreQuake/).click();
  codeField(env).value = "ABC123";
  assert(codeField(env).disabled, "the field waits");
  assert(env.document.button(/^Join room$/).disabled, "and Join");
  enter(codeField(env));
  assert(env.navigated.length === 0, "not joined");
  fail(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(codeField(env).disabled === false, "free again");
});

Deno.test("Intro_Gate: a room link on a first visit shows its code and downloads on a press", async () => {
  const env = fakeEnv();
  const gate = await open("?room=abc123", env);
  assert(
    headings(env).join("|") === "LibreQuake|Multiplayer",
    headings(env).join("|"),
  );
  assert(/Room code: ABC123\./.test(env.document.text()), "the code");
  assert(codeField(env) === undefined, "no other room is asked for");
  assert(env.installs.length === 0, "nothing before a press");
  env.document.button(/^Download LibreQuake/).click();
  assert(await gate.done === "librequake", "LibreQuake");
});

Deno.test("Intro_Gate: a browser-hosted room's link shows its code only as the engine joins it", async () => {
  for (const [q, shown] of [["K7Q2XMAB", true], ["k7q2xmab", false]]) {
    const env = fakeEnv();
    await open("?room=" + q, env);
    assert(headings(env).includes("Multiplayer") === shown, q);
  }
});

Deno.test("Intro_Gate: a room link with a bad code shows no code", async () => {
  const env = fakeEnv();
  await open("?room=%3Cb%3Ehello", env);
  assert(headings(env).join("|") === "LibreQuake", headings(env).join("|"));
  assert(!env.document.text().includes("hello"), "not echoed");
});

Deno.test("Intro_Describe names what a link starts", () => {
  assert(
    Intro_Describe(params("?game=hipnotic")) === "Scourge of Armagon",
    "h",
  );
  assert(Intro_Describe(params("?room=x")) === "a multiplayer game", "room");
  // packs as url_config.ts reads them: any case, and a refused name unnamed
  assert(
    Intro_Describe(params("?game=HIPNOTIC")) === "Scourge of Armagon",
    "mission pack in any case",
  );
  assert(Intro_Describe(params("?game=QUOTH")) === "Quoth", "quoth, any case");
  assert(
    Intro_Describe(params("?base=rerelease&game=../mg1")) ===
      "Quake (2021 rerelease)",
    "refused name not labelled",
  );
  assert(Intro_Describe(params("?game=../x")) === "Quake", "refused");
  assert(
    Intro_Describe(params("?base=rerelease&game=mg1")) ===
      "Quake (2021 rerelease): Dimension of the Machine",
    "mg1",
  );
  assert(Intro_Describe(params("?game=quoth")) === "Quoth", "quoth");
  assert(
    Intro_Describe(params("?base=rerelease&game=quoth")) ===
      "Quake (2021 rerelease): Quoth",
    "quoth over the rerelease",
  );
  assert(Intro_Describe(params("?map=lq_e1m1")) === "LibreQuake", "map");
  assert(Intro_Describe(params("?base=id1")) === "Quake", "id's data");
  assert(
    Intro_Describe(params("?base=icaro")) === "Icaro's own base content",
    "icaro",
  );
  // a game directory over Icaro's base, as a fork's build defaults to
  assert(
    Intro_Describe(params("?base=icaro&game=mygame")) === "mygame",
    "a game on icaro",
  );
  assert(
    Intro_Describe(params("?base=icaro&game=../x")) ===
      "Icaro's own base content",
    "refused name on icaro",
  );
});

Deno.test("a page built for a game directory starts it unless the URL names other content", () => {
  // each search, the content Intro_Want then picks: [base, named]
  const cases = [
    // a bare visit, also by someone whose last pick was LibreQuake
    ["", "icaro", true, "mygame"],
    // ?map= and ?room= would otherwise start LibreQuake
    ["?map=e1m1", "icaro", true, "mygame"],
    ["?room=ABCD", "icaro", true, "mygame"],
    ["?launcher=1", "icaro", true, "mygame"],
    // what names a base or a game stays as it is: the way to other content,
    // as the `game` command and the Game data panel's Play buttons use it
    ["?base=librequake", "librequake", true, null],
    ["?base=icaro", "icaro", true, null],
    ["?game=hipnotic", "librequake", true, null],
  ];
  for (const [search, base, named, game] of cases) {
    const after = URLCfg_DefaultGameSearch(search, "mygame") ?? search;
    const p = params(after);
    const want = Intro_Want(p, "librequake", false, true);
    assert(
      want.base === base && want.named === named,
      search + ": " + JSON.stringify(want),
    );
    assert(p.get("game") === (game ?? params(search).get("game")), search);
  }
});

const ENGINE = "static/icaro/engine.pak";
const BASE = "static/icaro/id1/pak0.pak";

// What a launch of query fetches once the launcher is painted
async function fetchedAfterPaint(query, options) {
  const env = fakeEnv(options);
  Pak_ForgetPrefetched();
  const calls = await withFetchRecorder(async (calls) => {
    Intro_Gate(params(query), env); // left waiting for a person
    await settle();
    await settle();
    assert(calls.length === 0, "fetched before the paint: " + calls);
    env.paint();
    await settle();
  });
  Pak_ForgetPrefetched();
  return calls.join(" ");
}

Deno.test("Intro_Gate fetches Icaro's two paks after the paint, and nothing else", async () => {
  const both = ENGINE + " " + BASE;
  assert(await fetchedAfterPaint("") === both, "first visit");
  // LibreQuake's card focused (evicted): still only Icaro's
  const evicted = {
    storage: { [INTRO_PLAYED_KEY]: "1", [UD_CHOICE_KEY]: "librequake" },
  };
  assert(await fetchedAfterPaint("", evicted) === both, "LibreQuake evicted");
  assert(await fetchedAfterPaint("?launcher=1") === both, "?launcher=1");
  assert(await fetchedAfterPaint("?base=icaro") === both, "base link");
  // no Play for the base on the page: only the pak every game mounts
  for (const query of ["?room=a", "?map=lq_e1m1", "?base=librequake"]) {
    assert(await fetchedAfterPaint(query) === ENGINE, query);
  }
});

Deno.test("Intro_Gate fetches no pak under Save-Data", async () => {
  for (const query of ["", "?base=icaro", "?room=a"]) {
    const calls = await fetchedAfterPaint(query, { saveData: true });
    assert(calls === "", query + ": " + calls);
  }
});

Deno.test("Intro_Gate: a press before the paint leaves the fetch to the engine", async () => {
  const env = fakeEnv();
  Pak_ForgetPrefetched();
  const calls = await withFetchRecorder(async () => {
    const gate = Intro_Gate(params(""), env);
    await settle();
    env.document.buttons()[0].click();
    await gate;
    env.paint();
  });
  assert(calls.length === 0, "fetched after the launch: " + calls);
});

Deno.test("Intro_AfterPaint waits for a frame, then a task; Intro_SaveData reads the browser", async () => {
  const frames = [];
  const savedFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  try {
    let ran = false;
    Intro_AfterPaint(() => ran = true);
    await settle();
    assert(ran === false, "no frame, no call");
    frames[0](0);
    assert(ran === false, "not before the frame's paint");
    await settle();
    assert(ran, "after it");
  } finally {
    globalThis.requestAnimationFrame = savedFrame;
  }

  assert(Intro_SaveData() === false, "no Network Information API");
  try {
    for (const saveData of [true, false]) {
      Object.defineProperty(globalThis.navigator, "connection", {
        value: { saveData },
        configurable: true,
      });
      assert(Intro_SaveData() === saveData, "saveData " + saveData);
    }
  } finally {
    delete globalThis.navigator.connection;
  }
});

Deno.test("Intro_Gate fetches nothing else until a button is pressed", async () => {
  const env = fakeEnv();
  const calls = await withFetchRecorder(async (calls) => {
    let base;
    const gate = Intro_Gate(params(""), env).then((b) => {
      base = b;
    });
    await settle();
    await settle();
    assert(base === undefined, "waits for a person");
    assert(env.document.getElementById("intro") !== null, "page shown");
    assert(calls.length === 0, "fetched before the click: " + calls);
    assert(
      env.document.focused === env.document.buttons()[0],
      "first button focused",
    );
    const labels = env.document.buttons().map((b) => b.textContent);
    assert(
      !/shareware|Play Quake/.test(labels.join("|")),
      "no id button without id's pak0: " + labels.join("|"),
    );
    assert(!/shareware/i.test(env.document.text()), "no shareware text");

    env.document.button(/^Download LibreQuake/).click();
    await gate;
    assert(base === "librequake", "LibreQuake");
    assert(env.document.getElementById("intro") === null, "page removed");
  });
  assert(calls.length === 0, "the gate itself fetches nothing: " + calls);
  assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played remembered");
});

Deno.test("Intro_Gate downloads LibreQuake only when its button is pressed", async () => {
  const env = fakeEnv();
  await withFetchRecorder(async (calls) => {
    const gate = Intro_Gate(params(""), env);
    await settle();
    await settle();
    assert(env.installs.length === 0, "no download before the click");
    env.document.button(/^Download LibreQuake \(116 MB, 249 MB stored\)/)
      .click();
    assert(await gate === "librequake", "LibreQuake starts");
    assert(env.installs[0] === LQ_RELEASES.full, "the full release");
    assert(calls.length === 0, "fetches go through env.install");
  });
  assert(env.local.get(UD_CHOICE_KEY) === "librequake", "choice");
});

Deno.test("Intro_Gate offers the first episode alone as the smaller download", async () => {
  const env = fakeEnv();
  const gate = Intro_Gate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^First episode only \(56 MB, 79 MB stored\)/).click();
  assert(await gate === "librequake", "starts");
  assert(env.installs[0] === LQ_RELEASES.lite, "the lite release");
});

Deno.test("Intro_Gate keeps the page up after a failed download, and can retry", async () => {
  let tries = 0;
  const env = fakeEnv({
    install: () => {
      tries++;
      return tries === 1 ?
        Promise.reject(
          new LQ_Error(
            "http",
            "the download isn't available from this site yet",
          ),
        ) :
        Promise.resolve({});
    },
  });
  let base;
  const gate = Intro_Gate(params(""), env).then((b) => {
    base = b;
  });
  await settle();
  await settle();
  const download = env.document.button(/^Download LibreQuake/);
  await download.click();
  await settle();
  assert(base === undefined, "still waiting");
  assert(/isn't available/.test(env.document.text()), "explains the failure");
  assert(download.disabled === false, "buttons back");
  await download.click();
  await gate;
  assert(base === "librequake", "second try starts");
});

Deno.test("Intro_Gate: a returning player with LibreQuake goes straight in", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  const calls = await withFetchRecorder(async () => {
    assert(await Intro_Gate(params(""), env) === "librequake", "LibreQuake");
  });
  assert(env.document.getElementById("intro") === null, "no page");
  assert(calls.length === 0, "nothing fetched");
});

Deno.test("Intro_Gate: a link that names its content gets one Play button", async () => {
  const env = fakeEnv({ store: fakeStore(INSTALLED) });
  const gate = Intro_Gate(params("?room=abc"), env);
  await settle();
  await settle();
  assert(/multiplayer game/.test(env.document.text()), "says what it starts");
  const labels = env.document.buttons().map((b) => b.textContent);
  assert(
    labels.join("|") === "Play LibreQuake",
    "buttons: " + labels.join("|"),
  );
  env.document.button(/^Play LibreQuake$/).click();
  assert(await gate === "librequake", "LibreQuake for a lobby room");
  assert(!env.local.has(UD_CHOICE_KEY), "a link's content isn't remembered");
});

Deno.test("Intro_Gate: ?base=id1 with nothing stored says so and offers LibreQuake", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  const gate = Intro_Gate(params("?base=id1"), env);
  await settle();
  await settle();
  assert(env.document.getElementById("intro") !== null, "page shown");
  assert(/aren't in this browser/.test(env.document.text()), "says so");
  assert(/Add them below/.test(env.document.text()), "takes them here");
  const labels = env.document.buttons().map((b) => b.textContent);
  assert(labels.join("|") === "Play LibreQuake", labels.join("|"));
  env.document.button(/^Play LibreQuake$/).click();
  assert(await gate === "librequake", "LibreQuake, never id's data");
});

Deno.test("Intro_Gate: ?base=id1 with pak0 stored plays id's data", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  assert(await Intro_Gate(params("?base=id1"), env) === null, "id's data");
  assert(env.document.getElementById("intro") === null, "no page");
});

Deno.test("Intro_Gate: remembered id's data with nothing stored falls back to LibreQuake", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1", [UD_CHOICE_KEY]: "id1" },
    store: fakeStore(INSTALLED),
  });
  assert(await Intro_Gate(params(""), env) === "librequake", "LibreQuake");
  assert(env.document.getElementById("intro") === null, "no page");
});

Deno.test("Intro_Gate offers Quake by name when id1's pak0 is stored", async () => {
  const env = fakeEnv({
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  const gate = Intro_Gate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^Play Quake \(shareware\)$/).click();
  assert(await gate === null, "id's data");
  assert(env.local.get(UD_CHOICE_KEY) === "id1", "choice remembered");
});

Deno.test("Intro_Gate offers registered Quake by name when pak1 is stored too", async () => {
  const env = fakeEnv({
    store: fakeStore({
      "static/pak0.pak": new Blob(["PACK"]),
      "static/pak1.pak": new Blob(["PACK"]),
    }),
  });
  const gate = Intro_Gate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^Play Quake \(registered\)$/).click();
  assert(await gate === null, "id's data");
});

const stored = (...keys) =>
  fakeStore(Object.fromEntries(keys.map((k) => [k, new Blob(["PACK"])])));

const library = (env) =>
  labels(env).filter((l) => /^Play (?!LibreQuake)./.test(l));

const fields = (env) => {
  const all = [...env.document.body.walk()];
  return {
    file: all.find((el) => el.type === "file"),
    mod: all.find((el) => el.type === "text"),
  };
};

Deno.test("Intro_Gate: the library lists what the stored paks can start", async () => {
  const env = fakeEnv({
    store: fakeStore({
      ...INSTALLED,
      "static/pak0.pak": new Blob(["PACK"]),
      "static/pak1.pak": new Blob(["PACK"]),
      "static/mymod/pak0.pak": new Blob(["PACK"]),
      "static/rerelease/id1/pak0.pak": new Blob(["PACK"]),
    }),
  });
  await open("", env);
  assert(
    library(env).join("|") ===
      "Play Quake (registered)|Play Mod: mymod|Play Quake (2021 rerelease)",
    library(env).join("|"),
  );
  // LibreQuake has its own card, once
  assert(
    labels(env).filter((l) => l === "Play LibreQuake").length === 1,
    labels(env).join("|"),
  );
});

Deno.test("Intro_Gate: an empty library says so", async () => {
  const env = fakeEnv();
  await open("", env);
  assert(library(env).length === 0, library(env).join("|"));
  assert(/None yet\./.test(env.document.text()), "says so");
});

Deno.test("Intro_Gate: a mod or the rerelease loads the page again", async () => {
  for (
    const [label, query] of [
      [/^Play Mod: mymod$/, "?game=mymod"],
      [/^Play Quake \(2021 rerelease\)$/, "?base=rerelease"],
    ]
  ) {
    const env = fakeEnv({
      store: stored(
        "static/pak0.pak",
        "static/pak1.pak",
        "static/mymod/pak0.pak",
        "static/rerelease/id1/pak0.pak",
      ),
    });
    await open("?launcher=1", env);
    env.document.button(label).click();
    assert(env.navigated.join() === query, env.navigated.join());
    assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played");
    assert(!env.local.has(UD_CHOICE_KEY), "no new kind of pick");
    env.paint();
  }
});

Deno.test("Intro_Gate: an added mod appears in the list, with the focus", async () => {
  const store = stored("static/pak0.pak", "static/pak1.pak");
  const env = fakeEnv({ store });
  const mods = [];
  env.importPaks = async (files, mod) => {
    mods.push(mod);
    await store.put(
      "static/" + mod.toLowerCase() + "/pak0.pak",
      new Blob(["PACK"]),
    );
    return { lines: [files[0].name + ": added"], paks: 1 };
  };
  await open("", env);
  const { file, mod } = fields(env);
  mod.value = " MyMod ";
  file.files = [{ name: "stuff.pak" }];
  await file.listeners.get("change")();
  assert(mods.join() === "MyMod", mods.join());
  assert(
    env.document.focused.textContent === "Play Mod: mymod",
    env.document.focused.textContent,
  );
  env.document.focused.click();
  assert(env.navigated.join() === "?game=mymod", env.navigated.join());
});

Deno.test("Intro_Gate: a folder name Icaro uses imports nothing", async () => {
  const env = fakeEnv();
  await open("", env);
  const { file, mod } = fields(env);
  for (const name of ["id1", "../x", "a/b", "icaro", "-x"]) {
    mod.value = name;
    file.files = [{ name: "pak0.pak" }];
    await file.listeners.get("change")();
    assert(env.imports.length === 0, name);
    assert(env.document.focused === mod, "back to the name: " + name);
  }
});

Deno.test("Intro_Gate: paks dropped on the page are imported", async () => {
  const env = fakeEnv();
  await open("", env);
  const page = env.document.body.children[0];
  let prevented = 0;
  const event = {
    preventDefault: () => prevented++,
    dataTransfer: { files: [{ name: "pak0.pak" }, { name: "notes.txt" }] },
  };
  page.listeners.get("dragover")(event);
  await page.listeners.get("drop")(event);
  assert(prevented === 2, "the browser never opens a dropped file");
  assert(env.imports.join() === "pak0.pak", env.imports.join());
  assert(
    env.document.focused.textContent === "Play Quake (shareware)",
    env.document.focused.textContent,
  );
});

Deno.test("Intro_Gate: a mod link takes the mod's pak, and needs pak1", async () => {
  const store = stored("static/pak0.pak");
  const env = fakeEnv({ store });
  env.importPaks = async (_files, mod) => {
    const key = mod === null ?
      "static/pak1.pak" :
      "static/" + mod + "/pak0.pak";
    await store.put(key.toLowerCase(), new Blob(["PACK"]));
    return { lines: [], paks: 1 };
  };
  // no id1 stored: the missing-data page
  await store.remove("static/pak0.pak");
  await open("?game=MyMod", env);
  assert(/folder name is MyMod/.test(env.document.text()), "says the name");
  const { file, mod } = fields(env);
  const add = async (name) => {
    mod.value = name;
    file.files = [{ name: "x.pak" }];
    await file.listeners.get("change")();
  };
  await store.put("static/pak0.pak", new Blob(["PACK"]));
  await add("mymod");
  assert(/Still needed: id1's pak1/.test(env.document.text()), "pak1");
  assert(!labels(env).some((l) => /^Play Quake/.test(l)), "not yet");
  await add("");
  assert(env.document.focused.textContent === "Play Quake (registered)", "now");
  assert(!/Still needed/.test(env.document.text()), "cleared");
});

// A fetch that answers HEAD with each path's { status, type }, recording calls
function headFetch(answers) {
  const calls = [];
  const fetch = (path, init) => {
    calls.push({ path, method: init?.method });
    const a = answers[path];
    if (a === undefined) return Promise.reject(new Error("refused"));
    return Promise.resolve(
      new Response(null, {
        status: a.status,
        headers: { "content-type": a.type ?? "application/octet-stream" },
      }),
    );
  };
  return { fetch, calls };
}

Deno.test("Intro_IsDevHost: this machine only", () => {
  for (const h of ["localhost", "127.0.0.1", "[::1]"]) {
    assert(Intro_IsDevHost(h), h);
  }
  for (
    const h of [
      "quake.anglezarke.games",
      "localhost.example.com",
      "app.localhost",
      "127.0.0.2",
      "192.168.1.2",
      "::1",
      "",
    ]
  ) {
    assert(Intro_IsDevHost(h) === false, h);
  }
});

Deno.test("Intro_LocalPaks asks nothing on another host", async () => {
  const f = headFetch({ "static/pak0.pak": { status: 200 } });
  const local = await Intro_LocalPaks("quake.anglezarke.games", f.fetch);
  assert(local.pak0 === false && local.pak1 === false, "none");
  assert(f.calls.length === 0, "no request: " + JSON.stringify(f.calls));
});

Deno.test("Intro_LocalPaks: HEAD for static/'s id1 paks on a dev host", async () => {
  let f = headFetch({
    "static/pak0.pak": { status: 200 },
    "static/pak1.pak": { status: 200 },
  });
  let local = await Intro_LocalPaks("localhost", f.fetch);
  assert(local.pak0 && local.pak1, "both: " + JSON.stringify(local));
  assert(f.calls.every((c) => c.method === "HEAD"), "HEAD only");
  assert(
    f.calls.map((c) => c.path).join(" ") === "static/pak0.pak static/pak1.pak",
    "paths",
  );

  f = headFetch({ "static/pak0.pak": { status: 200 } });
  local = await Intro_LocalPaks("127.0.0.1", f.fetch);
  assert(local.pak0 && local.pak1 === false, "pak0 alone");

  // no pak0: pak1 isn't asked about
  f = headFetch({
    "static/pak0.pak": { status: 404 },
    "static/pak1.pak": { status: 200 },
  });
  local = await Intro_LocalPaks("[::1]", f.fetch);
  assert(local.pak0 === false && local.pak1 === false, "404");
  assert(f.calls.length === 1, "pak1 not asked");

  // a server's HTML fallback for a missing file
  f = headFetch({ "static/pak0.pak": { status: 200, type: "text/html" } });
  local = await Intro_LocalPaks("localhost", f.fetch);
  assert(local.pak0 === false, "HTML isn't a pak");

  // the request fails
  f = headFetch({});
  local = await Intro_LocalPaks("localhost", f.fetch);
  assert(local.pak0 === false, "network error");
});

Deno.test("Intro_Gate offers Quake from static/ on a dev host with nothing stored", async () => {
  const env = fakeEnv();
  env.localPaks = () => Promise.resolve({ pak0: true, pak1: true });
  const gate = Intro_Gate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^Play Quake \(registered\)$/).click();
  assert(await gate === null, "id's data");
});

Deno.test("Intro_Gate: ?base=id1 plays static/'s paks on a dev host", async () => {
  const env = fakeEnv({ storage: { [INTRO_PLAYED_KEY]: "1" } });
  env.localPaks = () => Promise.resolve({ pak0: true, pak1: false });
  assert(await Intro_Gate(params("?base=id1"), env) === null, "id's data");
  assert(env.document.getElementById("intro") === null, "no page");
});

Deno.test("Intro_Gate doesn't ask static/ when id1's pak0 is stored", async () => {
  let asked = false;
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  env.localPaks = () => {
    asked = true;
    return Promise.resolve({ pak0: false, pak1: false });
  };
  assert(await Intro_Gate(params("?base=id1"), env) === null, "id's data");
  assert(asked === false, "not asked");
});

Deno.test("Intro_Gate doesn't ask static/ when the URL names another base", async () => {
  let asked = false;
  const env = fakeEnv({ storage: { [INTRO_PLAYED_KEY]: "1" } });
  env.localPaks = () => {
    asked = true;
    return Promise.resolve({ pak0: true, pak1: true });
  };
  // the gate waits on LibreQuake's page; the probe would have run by now
  Intro_Gate(params("?base=librequake"), env);
  await settle();
  await settle();
  assert(asked === false, "not asked");
});

// The page loads the vendored copy, Deno (tests, tools/fetch_data.js) the CDN
// URL that deno.lock pins: both must be the same bytes
Deno.test("index.html and deno.json load the same pinned zip.js", async () => {
  const html = await Deno.readTextFile(
    new URL("../web/index.html", import.meta.url),
  );
  const map = JSON.parse(
    /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1],
  );
  const local = map.imports["@zip.js/zip.js"];
  const vendored = /^\.\/static\/vendor\/zip\.js-(\d+\.\d+\.\d+)\/([^/]+\.js)$/
    .exec(
      local,
    );
  assert(vendored !== null, "vendored: " + local);
  assert(/^sha384-/.test(map.integrity[local]), "integrity for " + local);

  const url = "https://cdn.jsdelivr.net/npm/@zip.js/zip.js@" + vendored[1] +
    "/dist/" + vendored[2];
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await Deno.readFile(new URL("../web/" + local, import.meta.url)),
  );
  const sha256 = Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const lock = JSON.parse(
    await Deno.readTextFile(new URL("../deno.lock", import.meta.url)),
  );
  assert(lock.remote[url] === sha256, "deno.lock's bytes for " + url);

  for (const path of ["../deno.json", "../server/deno.json"]) {
    const json = JSON.parse(
      await Deno.readTextFile(new URL(path, import.meta.url)),
    );
    assert(json.imports["@zip.js/zip.js"] === url, path + " matches");
  }
});

Deno.test("Intro_LocalLibreQuake: HEAD for static/'s LibreQuake on a dev host only", async () => {
  const path = "static/librequake/id1/pak0.pak";
  let f = headFetch({ [path]: { status: 200 } });
  assert(
    await Intro_LocalLibreQuake("quake.anglezarke.games", f.fetch) === false,
    "another host",
  );
  assert(f.calls.length === 0, "no request: " + JSON.stringify(f.calls));

  assert(await Intro_LocalLibreQuake("127.0.0.1", f.fetch), "served");
  assert(
    f.calls.length === 1 && f.calls[0].path === path &&
      f.calls[0].method === "HEAD",
    "one HEAD: " + JSON.stringify(f.calls),
  );

  f = headFetch({ [path]: { status: 404 } });
  assert(await Intro_LocalLibreQuake("localhost", f.fetch) === false, "404");
  f = headFetch({ [path]: { status: 200, type: "text/html" } });
  assert(await Intro_LocalLibreQuake("localhost", f.fetch) === false, "HTML");
  f = headFetch({});
  assert(await Intro_LocalLibreQuake("[::1]", f.fetch) === false, "error");
});

Deno.test("Intro_Decide: a devMap link to LibreQuake skips a first visit's page", () => {
  const decide = (q, devMap, installed = true) =>
    Intro_Decide({
      params: params(q),
      played: false,
      choice: null,
      installed,
      devMap,
    });
  assert(decide("?map=lq_e1m1", true).start === "librequake", "map link");
  assert("ask" in decide("?map=lq_e1m1", false), "not a dev map link");
  assert("ask" in decide("?map=lq_e1m1", true, false), "would download");
  assert("ask" in decide("?base=id1&map=e1m1", true), "id's data missing");
});

Deno.test("Intro_Gate plays static/'s LibreQuake on a dev host without a download", async () => {
  const env = fakeEnv();
  env.localLibreQuake = () => Promise.resolve(true);
  const gate = Intro_Gate(params(""), env);
  await settle();
  await settle();
  assert(env.document.getElementById("intro") !== null, "first visit: page");
  assert(
    !/^Download/.test(env.document.buttons().map((b) => b.textContent).join()),
    "no download offered",
  );
  env.document.button(/^Play LibreQuake$/).click();
  assert(await gate === "librequake", "LibreQuake");
  assert(env.installs.length === 0, "nothing installed");
});

Deno.test("Intro_Gate: a ?map= link on a dev host serving LibreQuake skips the page", async () => {
  const env = fakeEnv();
  env.localLibreQuake = () => Promise.resolve(true);
  const q = "?map=lq_e1m1&renderer=webgl";
  assert(await Intro_Gate(params(q), env) === "librequake", "LibreQuake");
  assert(env.document.getElementById("intro") === null, "no page");
  assert(env.installs.length === 0, "nothing installed");
  assert(!env.local.has(INTRO_PLAYED_KEY), "no played state written");

  // not served: the first visit still asks
  const env2 = fakeEnv();
  env2.localLibreQuake = () => Promise.resolve(false);
  Intro_Gate(params(q), env2);
  await settle();
  await settle();
  assert(env2.document.getElementById("intro") !== null, "page shown");
});

Deno.test("Intro_Gate doesn't ask static/ for LibreQuake when it's stored or not wanted", async () => {
  let asked = 0;
  const probe = () => {
    asked++;
    return Promise.resolve(true);
  };
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  env.localLibreQuake = probe;
  assert(await Intro_Gate(params(""), env) === "librequake", "stored");
  const env2 = fakeEnv({ storage: { [INTRO_PLAYED_KEY]: "1" } });
  env2.localLibreQuake = probe;
  assert(
    await Intro_Gate(params("?base=rerelease"), env2) === "rerelease",
    "rerelease",
  );
  assert(asked === 0, "asked " + asked + " times");
});

// ?game= through url_config.ts (URLCfg_Game), as src/app/main.ts reads it: a name
// url_config.ts ignores asks the intro page for nothing, so the page neither
// says the link needs id's data nor names a pack.

// ?game= values url_config.ts refuses: paths, reserved and base names,
// empty, too long, bad characters
const REFUSED = [
  "?game=../x",
  "?game=..%2Fx",
  "?game=a/b",
  "?game=",
  "?game=id1",
  "?game=ID1",
  "?game=librequake",
  "?game=rerelease",
  "?game=-x",
  "?game=" + "a".repeat(33),
  "?game=%3Cscript%3E",
];

Deno.test("Intro_Want: a refused ?game= asks for nothing", () => {
  for (const q of REFUSED) {
    for (const id1 of [false, true]) {
      const want = Intro_Want(params(q), null, id1);
      assert(
        want.base === "icaro" && want.named === false &&
          want.missing !== true,
        q + " id1=" + id1 + ": " + JSON.stringify(want),
      );
    }
    // the last pick still counts, as with no ?game= at all
    const picked = Intro_Want(params(q), "id1", true);
    assert(picked.base === null && picked.named === false, q + " picked id1");
  }
});

Deno.test("Intro_Want: an accepted ?game= still asks for id's data", () => {
  for (const q of ["?game=hipnotic", "?game=ROGUE", "?game=nosuchdir"]) {
    const missing = Intro_Want(params(q), null, false);
    assert(
      missing.base === "librequake" && missing.named === true &&
        missing.missing === true,
      q + " without id1: " + JSON.stringify(missing),
    );
    const present = Intro_Want(params(q), null, true);
    assert(
      present.base === null && present.missing === false,
      q + " with id1: " + JSON.stringify(present),
    );
  }
});

Deno.test("Intro_Decide: a returning player isn't stopped by a refused ?game=", () => {
  for (const q of REFUSED) {
    const d = Intro_Decide({
      params: params(q),
      played: true,
      choice: null,
      installed: true,
      id1: false,
    });
    assert(d.start === "librequake", q + ": " + JSON.stringify(d));
  }
  const pack = Intro_Decide({
    params: params("?game=hipnotic"),
    played: true,
    choice: null,
    installed: true,
    id1: false,
  });
  assert("ask" in pack && pack.ask.missing === true, "a pack still asks");
});

Deno.test("Intro_Gate: a refused ?game= goes straight in for a returning player, with nothing fetched", async () => {
  const store = {
    list: () => Promise.resolve([{ key: UD_LQ_MANIFEST, size: 1 }]),
    get: (key) =>
      Promise.resolve(
        key === UD_LQ_MANIFEST ?
          new Blob([
            JSON.stringify({
              version: "v0.09-beta",
              variant: "full",
              files: 1,
            }),
          ]) :
          null,
      ),
  };
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = (input) => {
    calls.push(String(input?.url ?? input));
    return Promise.reject(new Error("no network in this test"));
  };
  try {
    const env = {
      // no page may be built: any DOM use throws
      document: null,
      get: (k) => k === INTRO_PLAYED_KEY ? "1" : null,
      set: () => {},
      remember: () => {},
      openStore: () => Promise.resolve(store),
      install: () => Promise.reject(new Error("no install")),
      persist: () => {},
    };
    assert(
      await Intro_Gate(params("?game=../x"), env) === "librequake",
      "LibreQuake",
    );
  } finally {
    globalThis.fetch = saved;
  }
  assert(calls.length === 0, "nothing fetched: " + calls.join(" "));
});

// A standard-mapping pad with the given buttons down and left stick
const padWith = (down = [], axes = [0, 0]) => ({
  connected: true,
  buttons: Array.from({ length: 17 }, (_, i) => ({
    pressed: down.includes(i),
  })),
  axes,
});
const [PAD_A, PAD_B, PAD_START, PAD_UP, PAD_DOWN] = [0, 1, 9, 12, 13];

// One launcher poll with the pad as given
function poll(env, pad) {
  env.pad = pad;
  env.frames.splice(0).forEach((fn) => fn());
}

// Presses a button on a pad the launcher already knows, and lets go
function tap(env, button) {
  poll(env, padWith());
  poll(env, padWith([button]));
  poll(env, padWith());
}

const key = (env, name, target, extra = {}) => {
  let prevented = false;
  env.document.body.children[0].listeners.get("keydown")({
    key: name,
    target,
    preventDefault: () => prevented = true,
    ...extra,
  });
  return prevented;
};

Deno.test("Intro_PadStep: a direction acts going down, a press when let go", () => {
  const state = { down: null, armed: 0, polls: 0 };
  const step = (pad) => Intro_PadStep(state, pad);
  assert(step(padWith()) === 0, "first poll");
  assert(step(padWith([PAD_DOWN])) === INTRO_PAD_NEXT, "down");
  assert(step(padWith([PAD_DOWN])) === 0, "held: once");
  assert(step(padWith([PAD_UP])) === INTRO_PAD_PREV, "up");
  assert(step(padWith()) === 0, "let go of a direction");
  for (const button of [PAD_A, PAD_START]) {
    assert(step(padWith([button])) === 0, "nothing while held");
    assert(step(padWith([button])) === 0, "still held");
    assert(step(padWith()) === INTRO_PAD_PRESS, "let go: " + button);
  }
  step(padWith([PAD_B]));
  assert(step(padWith()) === INTRO_PAD_BACK, "B");
});

Deno.test("Intro_PadStep: the left stick counts past 0.6 until back under 0.3", () => {
  const state = { down: 0, armed: 0, polls: 0 };
  const stick = (x, y) => Intro_PadStep(state, padWith([], [x, y]));
  assert(stick(0, 0.5) === 0, "not far enough");
  assert(stick(0, 0.7) === INTRO_PAD_NEXT, "down");
  assert(stick(0, 0.4) === 0, "still down");
  assert(stick(0, 0.7) === 0, "not again");
  assert(stick(0, 0) === 0, "centred");
  assert(stick(-0.9, 0) === INTRO_PAD_PREV, "left");
  assert(stick(0.7, -0.7) === 0, "rolled to a diagonal: still left");
  assert(stick(0, 0) === 0, "centred again");
  assert(stick(0.7, -0.8) === INTRO_PAD_PREV, "from rest, the larger axis");
});

Deno.test("Intro_PadStep: a button held before the launcher, or a pad that goes, presses nothing", () => {
  const fresh = () => ({ down: null, armed: 0, polls: 0 });
  // held since before, as after the menu's Launcher row: listed at the first
  // poll, or a few polls on
  for (const empty of [0, 3]) {
    const state = fresh();
    for (let i = 0; i < empty; i++) Intro_PadStep(state, null);
    assert(Intro_PadStep(state, padWith([PAD_A])) === 0, "turns up");
    assert(Intro_PadStep(state, padWith()) === 0, "let go: not ours");
    Intro_PadStep(state, padWith([PAD_A]));
    assert(Intro_PadStep(state, padWith()) === INTRO_PAD_PRESS, "the next");
  }

  // much later, a pad turns up because it was pressed
  let state = fresh();
  for (let i = 0; i < INTRO_PAD_SETTLE; i++) Intro_PadStep(state, null);
  Intro_PadStep(state, padWith([PAD_A]));
  assert(Intro_PadStep(state, padWith()) === INTRO_PAD_PRESS, "its press");

  // unplugged while held
  state = { down: 0, armed: 0, polls: 0 };
  Intro_PadStep(state, padWith([PAD_A]));
  assert(Intro_PadStep(state, null) === 0, "gone");
  assert(Intro_PadStep(state, padWith()) === 0, "back, nothing let go");

  // A and Start both down: one press, once both are up
  state = { down: 0, armed: 0, polls: 0 };
  Intro_PadStep(state, padWith([PAD_A, PAD_START]));
  assert(Intro_PadStep(state, padWith([PAD_START])) === 0, "one still held");
  assert(Intro_PadStep(state, padWith()) === INTRO_PAD_PRESS, "both up");
});

Deno.test("Intro_FirstPad skips empty slots and unplugged pads", () => {
  const pad = padWith();
  assert(Intro_FirstPad([null, { connected: false }, pad]) === pad, "third");
  assert(Intro_FirstPad([null]) === null, "none");
});

Deno.test("Intro_NextFocus stops at the ends and starts from either", () => {
  const list = ["a", "b", "c"];
  assert(Intro_NextFocus(list, "a", 1) === "b", "on");
  assert(Intro_NextFocus(list, "c", 1) === null, "end");
  assert(Intro_NextFocus(list, "a", -1) === null, "start");
  assert(Intro_NextFocus(list, null, 1) === "a", "from nowhere, forward");
  assert(Intro_NextFocus(list, "x", -1) === "c", "from nowhere, back");
  assert(Intro_NextFocus([], null, 1) === null, "empty");
});

Deno.test("Intro_Gate: a gamepad reaches every control and Play, then is left alone", async () => {
  const env = fakeEnv();
  const gate = await open("", env);
  const page = env.document.body.children[0];
  const controls = page.querySelectorAll("a, button, input")
    .filter((el) => !el.hidden);
  const play = env.document.focused;
  const seen = new Set([play]);
  for (let i = 0; i < controls.length; i++) {
    tap(env, PAD_DOWN);
    seen.add(env.document.focused);
  }
  assert(seen.size === controls.length, seen.size + "/" + controls.length);
  tap(env, PAD_DOWN);
  assert(page.scrolled > 0, "past the last control the page scrolls");
  for (let i = 0; i < controls.length; i++) tap(env, PAD_UP);
  assert(env.document.focused === play, "back to Play");
  assert(page.className === "intro-nav", "the ring shows");

  poll(env, padWith([PAD_A]));
  assert(page.parent !== null, "not while A is held");
  poll(env, padWith());
  assert(await gate.done === "icaro", "started");
  assert(env.frames.length === 0, "no more polling");
});

Deno.test("Intro_Gate: B pauses a download, and A starts one", async () => {
  let signal;
  const env = fakeEnv({
    install: (_release, opts) => {
      signal = opts.signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("paused", "AbortError")),
        )
      );
    },
  });
  await open("", env);
  const download = env.document.button(/^Download LibreQuake/);
  download.focus();
  tap(env, PAD_A);
  assert(signal !== undefined, "started by A");
  tap(env, PAD_B);
  assert(signal.aborted, "paused by B");
  await settle();
  assert(env.document.focused === download, "back on the button");
});

Deno.test("Intro_Gate: what a gamepad can't open says how to", async () => {
  const env = fakeEnv();
  await open("", env);
  const { file, mod } = fields(env);
  let clicks = 0;
  file.click = () => clicks++;
  const link = [...env.document.body.walk()].find((el) => el.tagName === "A");
  link.focus();
  tap(env, PAD_A);
  const said = [...env.document.body.walk()].find((el) =>
    /To open that page/.test(el.textContent) && el.getAttribute("role")
  );
  assert(said?.getAttribute("role") === "status", "read out");
  assert(said.className !== "intro-sr", "apart from the progress lines");
  file.focus();
  tap(env, PAD_A);
  assert(clicks === 0, "no picker without the person's press");
  assert(/To choose files, press Enter/.test(env.document.text()), "says so");
  env.active = true;
  tap(env, PAD_A);
  assert(clicks === 1, "opened where the browser allows it");

  mod.focus();
  tap(env, PAD_A);
  assert(/Type the folder name/.test(env.document.text()), "mod name");
});

Deno.test("Intro_Gate: A on the room code joins, or says to type one", async () => {
  const env = fakeEnv();
  await open("", env);
  codeField(env).focus();
  tap(env, PAD_A);
  assert(/Type the room code/.test(env.document.text()), "says so");
  assert(env.navigated.length === 0, "not joined");
  codeField(env).value = "abc123";
  tap(env, PAD_A);
  assert(env.navigated.join() === "?room=ABC123", env.navigated.join());
});

Deno.test("Intro_Gate: A on a bad room code gives the rule", async () => {
  const env = fakeEnv();
  await open("", env);
  const field = codeField(env);
  field.value = "abc1";
  field.focus();
  tap(env, PAD_A);
  assert(field.getAttribute("aria-invalid") === "true", "marked");
  assert(/6 or 8/.test(env.document.text()), "why");
});

Deno.test("Intro_Gate: A with the focus nowhere shows Play without pressing it", async () => {
  const env = fakeEnv();
  await open("", env);
  const play = env.document.focused;
  env.document.focused = null;
  tap(env, PAD_A);
  assert(env.document.focused === play, "shown");
  assert(env.document.body.children.length === 1, "not started");
});

Deno.test("Intro_Gate: arrow keys move through the controls, and Tab stays inside", async () => {
  const env = fakeEnv();
  await open("", env);
  const controls = env.document.body.children[0]
    .querySelectorAll("a, button, input").filter((el) => !el.hidden);
  const first = controls[0];
  const last = controls[controls.length - 1];
  assert(key(env, "ArrowDown", first), "taken");
  assert(env.document.focused === controls[1], "down");
  assert(key(env, "ArrowUp", controls[1]), "taken");
  assert(env.document.focused === first, "up");
  assert(key(env, "ArrowUp", first) === false, "the page scrolls at the top");
  assert(key(env, "ArrowDown", last) === false, "and at the end");
  const field = codeField(env);
  assert(key(env, "ArrowLeft", field) === false, "the caret's");
  assert(key(env, "ArrowDown", first, { ctrlKey: true }) === false, "chord");

  assert(key(env, "Tab", last), "round the end");
  assert(env.document.focused === first, "to the first");
  assert(key(env, "Tab", first, { shiftKey: true }), "round the start");
  assert(env.document.focused === last, "to the last");
  assert(key(env, "Tab", controls[1]) === false, "the browser's otherwise");
  assert(key(env, "Tab", last, { altKey: true }), "Safari's Option+Tab too");
  const bar = [...env.document.body.walk()]
    .find((el) => el.className === "intro-bar");
  assert(key(env, "Tab", bar), "not out of the page from the progress bar");
  assert(env.document.focused === first, "round to the first");
});

Deno.test("Intro_Gate: the page, its cards and its fields are named for screen readers", async () => {
  const env = fakeEnv();
  await open("", env);
  const all = [...env.document.body.walk()];
  const byId = (id) => env.document.getElementById(id);
  const attr = (el, name) => el.getAttribute(name);
  const page = env.document.body.children[0];
  assert(attr(page, "role") === "dialog", "role");
  assert(
    byId(attr(page, "aria-labelledby")).textContent === "Icaro",
    "name",
  );
  assert(byId(attr(page, "aria-describedby")) !== null, "description");
  for (const section of all.filter((el) => el.tagName === "SECTION")) {
    const heading = byId(attr(section, "aria-labelledby"));
    assert(heading?.tagName === "H2", "each card is named by its heading");
  }
  const play = env.document.button(/^Play$/);
  assert(
    byId(attr(play, "aria-describedby")).textContent === "Icaro",
    "what Play plays",
  );
  const bar = all.find((el) => el.className === "intro-bar");
  assert(attr(bar, "role") === "progressbar", "progress");
  assert(attr(bar, "aria-label") === "LibreQuake download", "of what");
  const link = all.find((el) => el.tagName === "A");
  assert(/new tab/.test(attr(link, "aria-label")), "link");
  const list = all.find((el) => el.tagName === "UL");
  assert(attr(list, "role") === "list", "library");
  assert(byId(attr(list, "aria-labelledby")).textContent === "Your games", "");
  assert(list.children.every((c) => c.tagName === "LI"), "items");
  for (const input of all.filter((el) => el.tagName === "INPUT")) {
    assert(input.parent.tagName === "LABEL", "each field has a label");
  }
  for (const el of all.filter((e) => attr(e, "aria-describedby") !== null)) {
    for (const part of attr(el, "aria-describedby").split(" ")) {
      assert(byId(part) !== null, part);
    }
  }
  for (const el of all.filter((e) => attr(e, "role") === "status")) {
    assert(attr(el, "aria-live") === "polite", "live");
  }

  const code = codeField(env);
  code.value = "nope";
  env.document.button(/^Join room$/).click();
  assert(attr(code, "aria-invalid") === "true", "invalid code");
  assert(
    /6 or 8/.test(byId(attr(code, "aria-describedby")).textContent),
    "why",
  );
  code.listeners.get("input")();
  assert(attr(code, "aria-invalid") === null, "cleared while typing");
  code.value = "ABC123";
  env.document.button(/^Join room$/).click();
  assert(attr(code, "aria-invalid") === "false", "fixed");

  const { file, mod } = fields(env);
  mod.value = "id1";
  file.files = [{ name: "pak0.pak" }];
  await file.listeners.get("change")();
  assert(attr(mod, "aria-invalid") === "true", "invalid mod name");
  assert(attr(mod, "aria-errormessage") === "intro-add-status", "the rule");
  mod.listeners.get("input")();
  assert(attr(mod, "aria-invalid") === null, "cleared while typing");
  assert(attr(mod, "aria-errormessage") === null, "not the import log");
});

Deno.test("Intro_Gate: a download is read out in quarters, not every tick", async () => {
  const said = [];
  const env = fakeEnv();
  env.install = (_release, opts) => {
    const all = [...env.document.body.walk()];
    const bar = all.find((el) => el.className === "intro-bar");
    const spoken = all.find((el) => el.className === "intro-sr");
    const note = () => {
      if (said.at(-1) !== spoken.textContent) said.push(spoken.textContent);
    };
    note();
    const now = Date.now;
    let t = 0;
    Date.now = () => t += 1000; // every tick is shown
    try {
      for (let done = 0; done <= 100; done += 5) {
        opts.onProgress("download", done, 100);
        note();
      }
      assert(bar.getAttribute("aria-valuenow") === "100", "value");
      env.document.button(/^Pause download$/).focus();
      opts.onProgress("verify", 1, 1);
      note();
      assert(env.document.focused === bar, "focus stays when Pause goes");
    } finally {
      Date.now = now;
    }
    return Promise.resolve({});
  };
  const gate = await open("", env);
  env.document.button(/^Download LibreQuake/).click();
  await gate.done;
  assert(
    said.join("|") === "Starting the download…|" +
        [0, 25, 50, 75, 100].map((p) => "Downloading LibreQuake: " + p + "%")
          .join("|") +
        "|Checking the download…",
    said.join("|"),
  );
});
