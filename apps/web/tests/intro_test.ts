/// <reference lib="dom" />

// intro.ts and launcher.ts: the launcher that gates every game-data fetch on a
// person's click. fetch is replaced with a recorder for each test, so a
// test fails if anything is fetched before the click, and the page runs
// against a minimal stand-in for the DOM.

import { BACKDROPS } from "../../../content/base/gen/launcher_art.js";
import { assert, assertExists } from "../../../tests/support/assert.ts";
import { pageImportMap } from "../../../tests/support/page_import_map.ts";
import { required } from "../../../tests/support/required.ts";
import { stubGlobal } from "../../../tests/support/stub_global.ts";
import {
  introAfterPaint,
  introDecide,
  introGate,
  introIsDevHost,
  introLocalLibreQuake,
  introLocalPaks,
  introSaveData,
  introWant,
} from "../src/intro.ts";
import {
  INTRO_PLAYED_KEY,
  type IntroEnv,
  type IntroPaks,
  introRoomCode,
} from "../src/launcher.ts";
import { uiControls } from "../src/page_ui.ts";
import { ICARO_SOURCE_URL } from "../../../src/platform/source_url.ts";
import { RTCLOBBY_ROOM_CODE } from "../../../src/platform/browser/net/rtc_lobby.ts";
import { LQError } from "../../../src/platform/browser/librequake.ts";
import {
  LQ_RELEASES,
  type LQRelease,
} from "../../../src/platform/librequake_release.ts";
import type { PadLike } from "../../../src/platform/browser/pad_nav.ts";
import type { StorageStore } from "../../../src/platform/ports/storage_port.ts";
import {
  UD_CHOICE_KEY,
  UD_LQ_MANIFEST,
} from "../../../src/platform/browser/userdata.ts";
import {
  pakForgetPrefetched,
  pakPrefetch,
} from "../../../src/platform/pak_prefetch.ts";
import { urlCfgDefaultGameSearch } from "../../../src/platform/browser/url_config.ts";
import { productsSet } from "../../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

productsSet(quakeProducts);

const GAME_VIEWPORT = "width=device-width, user-scalable=no";

type Listener = (event: object) => unknown;

class FakeElement {
  readonly doc: FakeDocument;
  readonly tagName: string;
  children: PageElement[] = [];
  parent: FakeElement | null = null;
  text = "";
  readonly listeners = new Map<string, Listener>();
  onclick?: Listener | null;
  readonly style: Record<string, string> = {};
  hidden = false;
  id = "";
  className = "";
  readonly attributes = new Map<string, string>();
  /** How far scrollBy has moved it down */
  scrolled = 0;
  // a <details>
  open = false;
  // a <button> or an <input>
  disabled = false;
  value = "";
  type?: string;
  accept?: string;
  files?: File[];
  // an <a>
  href?: string;
  target?: string;
  rel?: string;

  constructor(doc: FakeDocument, tag: string) {
    this.doc = doc;
    this.tagName = tag.toUpperCase();
  }
  get parentElement(): FakeElement | null {
    return this.parent;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(text: string) {
    this.replaceChildren();
    this.text = text;
  }
  get classList() {
    const names = this.className.split(" ").filter((n) => n !== "");
    return {
      add: (name: string) => this.className = [...names, name].join(" "),
      remove: (name: string) =>
        this.className = names.filter((n) => n !== name).join(" "),
      contains: (name: string) => names.includes(name),
    };
  }
  appendChild(child: PageElement): PageElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove(this: PageElement): void {
    if (this.parent === null) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  replaceChildren() {
    for (const c of [...this.children]) c.remove();
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, fn);
  }
  /** Runs the `type` listener, which there must be, and returns its result */
  fire(type: string, event: object = {}): unknown {
    return required(this.listeners.get(type), type + " listener")(event);
  }
  focus(this: PageElement): void {
    this.doc.focused = this;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  // tag names only, as the launcher's "a, button, input"
  querySelectorAll(this: PageElement, selector: string): PageElement[] {
    const tags = selector.split(",").map((s) => s.trim().toUpperCase());
    return [...this.walk()].filter((el) => tags.includes(el.tagName));
  }
  get clientHeight() {
    return 400;
  }
  scrollBy(_x: number, y: number): void {
    this.scrolled += y;
  }
  // a click as the page gets it: ignored while disabled, and on a <summary>
  // opening or closing its row
  click(): void {
    if (this.disabled) return;
    let prevented = false;
    const event = { preventDefault: () => prevented = true };
    this.listeners.get("click")?.(event);
    this.onclick?.(event);
    if (this.tagName === "SUMMARY" && prevented === false) {
      const row = required(this.parent, "the row of a <summary>");
      row.open = !row.open;
    }
  }
  *walk(this: PageElement): Generator<PageElement> {
    yield this;
    for (const c of this.children) yield* c.walk();
  }
}

/**
 * An element the launcher takes for a real one. It has only FakeElement's
 * members: the rest of HTMLElement's are missing at run time.
 */
type PageElement = FakeElement & HTMLElement;

// A control's name, as a screen reader has it
function nameOf(el: PageElement): string {
  const by = el.getAttribute("aria-labelledby");
  if (by !== null) return required(el.doc.getElementById(by), by).textContent;
  return el.getAttribute("aria-label") ?? el.textContent;
}

class FakeDocument {
  focused: PageElement | null = null;
  readonly head = this.createElement("head");
  readonly body = this.createElement("body");
  /** index.html's viewport, which the launcher changes while it is up */
  readonly viewport = this.createElement("meta");
  /** The page's other <meta> tags, by name: what a game's build writes */
  metas: Record<string, string> = {};

  constructor() {
    this.viewport.setAttribute("content", GAME_VIEWPORT);
  }
  get activeElement(): PageElement | null {
    return this.focused;
  }
  createElement(tag: string): PageElement {
    // the launcher uses no member that FakeElement lacks
    return new FakeElement(this, tag) as PageElement;
  }
  querySelector(
    selector: string,
  ): Pick<PageElement, "getAttribute" | "setAttribute"> | null {
    if (selector === 'meta[name="viewport"]') return this.viewport;
    const name = /^meta\[name="([^"]+)"\]$/.exec(selector)?.[1];
    if (name === undefined || !Object.hasOwn(this.metas, name)) return null;
    const meta = this.createElement("meta");
    meta.setAttribute("content", this.metas[name]);
    return meta;
  }
  getElementById(id: string): PageElement | null {
    for (const root of [this.head, this.body]) {
      for (const el of root.walk()) if (el.id === id) return el;
    }
    return null;
  }
  buttons(): PageElement[] {
    return [...this.body.walk()].filter((el) =>
      el.tagName === "BUTTON" && el.hidden === false
    );
  }
  field(className: string): PageElement | undefined {
    return [...this.body.walk()].find((el) => el.className === className);
  }
  button(pattern: RegExp): PageElement {
    const b = this.buttons().find((el) => pattern.test(nameOf(el)));
    if (b === undefined) {
      throw new Error(
        "no button " + pattern + " in " +
          this.buttons().map(nameOf).join(" | "),
      );
    }
    return b;
  }
  text(): string {
    return [...this.body.walk()].map((el) => el.textContent).join("\n");
  }
}

/** A document the launcher takes for the page's, as PageElement */
type PageDocument = FakeDocument & Document;

// A store holding the given keys (see src/platform/ports/storage_port.ts)
function fakeStore(files: Record<string, Blob> = {}): StorageStore {
  const map = new Map(Object.entries(files));
  return {
    kind: "memory",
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
    JSON.stringify({
      version: "v0.09-beta",
      variant: "full",
      sha256: "00",
      files: 60,
    }),
  ]),
};

interface FakeEnvOpts {
  storage?: Record<string, string>;
  store?: StorageStore;
  install?: IntroEnv["install"];
  saveData?: boolean;
}

interface FakeEnv extends IntroEnv {
  readonly document: PageDocument;
  localPaks?: (dir: string) => Promise<IntroPaks>;
  localLibreQuake?: () => Promise<boolean>;
  /** localStorage */
  readonly local: Map<string, string>;
  readonly installs: LQRelease[];
  /** The names of the files imported */
  readonly imports: string[];
  /** The queries gone to */
  readonly navigated: string[];
  readonly painted: (() => void)[];
  paint(): void;
  pad: PadLike | null;
  readonly frames: (() => void)[];
  active: boolean;
}

function fakeEnv(
  { storage = {}, store = fakeStore(), install, saveData = false }:
    FakeEnvOpts = {},
): FakeEnv {
  const local = new Map(Object.entries(storage));
  const env: FakeEnv = {
    // the launcher uses no member that FakeDocument lacks
    document: new FakeDocument() as PageDocument,
    local,
    get: (k) => local.get(k) ?? null,
    set: (k, v) => local.set(k, v),
    remember: (base) => local.set(UD_CHOICE_KEY, base),
    openStore: () => Promise.resolve(store),
    installs: [],
    install: install ?? ((release, opts) => {
      env.installs.push(release);
      required(opts.onProgress)("download", release.size, release.size);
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
    prefetch: pakPrefetch,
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
async function withFetchRecorder(
  fn: (calls: string[]) => Promise<void>,
): Promise<string[]> {
  const calls: string[] = [];
  using _fetch = stubGlobal("fetch", (input: RequestInfo | URL) => {
    calls.push(input instanceof Request ? input.url : String(input));
    return Promise.reject(new Error("no network in this test"));
  });
  await fn(calls);
  return calls;
}

// Lets the gate's awaits (store, manifest) run up to its page
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const params = (q: string) => new URLSearchParams(q);

type DecideArgs = Parameters<typeof introDecide>[0];
type Decision = ReturnType<typeof introDecide>;

/** The base a decision starts at once, or undefined when it asks */
const startOf = (d: Decision) => "start" in d ? d.start : undefined;

Deno.test("Intro_Want: the URL's content, else the last pick, else LibreQuake", () => {
  const want = (
    q: string,
    choice: string | null = null,
    id1 = false,
    played = false,
  ) => JSON.stringify(introWant(params(q), choice, id1, played));
  const is = (base: string | null, named: boolean, missing?: boolean) =>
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
  assert(
    want("?base=rerelease") === is("librequake", true, true),
    "rerelease, not stored",
  );
  assert(
    want("?base=rerelease", null, true) === is("rerelease", true, false),
    "rerelease, stored",
  );
  assert(want("?base=librequake") === is("librequake", true), "?base=LQ");
  assert(want("?base=nope") === is("nope", true), "unknown base passed on");
  // a room's content isn't known yet: Icaro's base, which the room moves
  assert(
    want("?room=abc", "id1", true) === is("icaro", true, false),
    "a room",
  );
  assert(
    want("?room=abc&base=librequake") === is("librequake", true),
    "a room that names LibreQuake",
  );
  // server and map links start LibreQuake, even with id's data stored
  for (
    const q of [
      "?connect=a",
      "?room=abc&connect=a",
      "?agent=lockstep&map=lq_e1m1&skill=1",
    ]
  ) {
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
  const decide = (
    q: string,
    installed: boolean,
    choice: string | null = null,
    id1 = false,
  ) => introDecide({ params: params(q), played: true, choice, installed, id1 });
  assert(startOf(decide("", true)) === "librequake", "LibreQuake installed");
  assert("ask" in decide("", false), "LibreQuake not there: ask");
  assert(startOf(decide("", false, "id1", true)) === null, "picked id's data");
  assert(
    startOf(decide("", true, "id1")) === "librequake",
    "remembered id's data, none stored: LibreQuake",
  );
  assert(
    "ask" in decide("", false, "id1"),
    "remembered id's data, none stored, no LibreQuake: ask",
  );
  assert(startOf(decide("?game=rogue", false, null, true)) === null, "pack");
  assert("ask" in decide("?base=librequake", false), "LQ link, not there");
  assert(startOf(decide("?room=abc", false)) === "icaro", "room");
  assert(
    "ask" in decide("?room=abc&base=librequake", false),
    "a room on LibreQuake, not there",
  );
  // a link to id's data with none stored always shows its page, even with
  // LibreQuake installed, and never starts id's data
  const d = decide("?base=id1", true);
  assert("ask" in d && d.ask.missing === true, "?base=id1, nothing stored");
  assert(startOf(decide("?base=id1", true, null, true)) === null, "stored");
});

// What a launch starts afterwards, one case per row: start = the game starts at once, ask = the launcher shows
Deno.test("Intro_Decide: the launch table", () => {
  const decide = (q: string, state: Partial<DecideArgs> = {}) =>
    introDecide({
      params: params(q),
      played: false,
      choice: null,
      installed: false,
      id1: false,
      ...state,
    });
  const starts = (d: Decision, base: string | null) => startOf(d) === base;
  const asks = (
    d: Decision,
    base: string | null,
    named: boolean,
    missing: boolean,
  ) =>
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
    const [choice, base] of [
      ["icaro", "icaro"],
      ["librequake", "librequake"],
      ["id1", null],
    ] as const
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
    assert(
      asks(decide(q, { id1: true }), base, true, false),
      q + " first visit",
    );
  }
  assert(starts(decide("?base=id1", back), null), "?base=id1");
  // ?game=: id1's data
  assert(
    starts(decide("?game=rogue", { ...back, choice: "icaro" }), null),
    "g",
  );
  // ?room= without ?base: Icaro's base, whatever was picked or installed
  assert(starts(decide("?room=abc", back), "icaro"), "returning, a room");
  assert(asks(decide("?room=abc"), "icaro", true, false), "room first visit");
  // ?connect= or ?map= without ?base: LibreQuake, whatever was picked
  for (const q of ["?connect=a", "?map=lq_e1m1"]) {
    for (const choice of [null, "icaro", "id1"]) {
      assert(starts(decide(q, { ...back, choice }), "librequake"), q);
    }
    assert(asks(decide(q), "librequake", true, false), q + " first visit");
  }
  // Data a link needs is not there
  for (const q of ["?base=id1", "?game=rogue", "?base=rerelease"]) {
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

const byId = (env: FakeEnv, id: string) =>
  required(env.document.getElementById(id), id);
const labels = (env: FakeEnv) => env.document.buttons().map(nameOf);
const focused = (env: FakeEnv) =>
  required(env.document.focused, "a control with the focus");
const focusedName = (env: FakeEnv) => nameOf(focused(env));
// The rows under the large button, by title
const rows = (env: FakeEnv) =>
  [...env.document.body.walk()].filter((el) => el.className === "intro-row")
    .map((el) => el.children[0].children[0].textContent);
const rowOf = (env: FakeEnv, title: string) =>
  required(
    [...env.document.body.walk()].find((el) =>
      el.className === "intro-row" &&
      el.children[0].children[0].textContent === title
    ),
    title,
  );
// What the large button says it starts
const why = (env: FakeEnv) => byId(env, "intro-why").textContent;
const mains = (env: FakeEnv) =>
  env.document.buttons().filter((b) => b.classList.contains("intro-main"));

// The gate, run up to its page
async function open(
  q: string,
  env: FakeEnv,
): Promise<{ done: Promise<string | null> }> {
  const done = introGate(params(q), env);
  await settle();
  await settle();
  return { done };
}

Deno.test("Intro_Gate: a first visit has the base's Play focused, and one press starts it", async () => {
  const env = fakeEnv();
  const loading = env.document.createElement("div");
  loading.id = "loading";
  env.document.body.appendChild(loading);
  const gate = await open("", env);
  assert(loading.getAttribute("aria-hidden") === "true", "shell hidden");
  const play = focused(env);
  assert(
    nameOf(play) === "Play" && mains(env).length === 1 &&
      mains(env)[0] === play,
    "main",
  );
  assert(
    rows(env).join("|") === "LibreQuake|Your files|Join a room",
    rows(env).join("|"),
  );
  for (const title of rows(env)) {
    assert(rowOf(env, title).open === false, title + " starts closed");
  }
  assert(
    required(env.document.viewport.getAttribute("content"))
      .includes("user-scalable") === false,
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
  const style = env.document.head.textContent;
  for (const path of Object.keys(BACKDROPS)) {
    assert(style.includes('url("' + path + '")'), "no " + path);
  }
  focused(env).click();
  await gate.done;
});

Deno.test("Intro_Gate: with LibreQuake evicted its button has the focus, in an open row", async () => {
  for (const choice of [null, "librequake"]) {
    const storage: Record<string, string> = { [INTRO_PLAYED_KEY]: "1" };
    if (choice !== null) storage[UD_CHOICE_KEY] = choice;
    const env = fakeEnv({ storage });
    await open("", env);
    assert(
      focusedName(env) === "Download and play, 116 MB",
      "focused: " + focusedName(env),
    );
    assert(rowOf(env, "LibreQuake").open, "open");
    assert(labels(env).includes("Play"), "the base is still offered");
  }
});

Deno.test("Intro_Gate: ?launcher=1 shows the launcher on the last pick", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  const gate = await open("?launcher=1", env);
  assert(focusedName(env) === "Play LibreQuake", "focus");
  env.document.button(/^Play$/).click();
  assert(await gate.done === "icaro", "the base can be picked");
  assert(env.local.get(UD_CHOICE_KEY) === "icaro", "and is remembered");
});

Deno.test("Intro_Gate: a game's page goes by its own name and words", async () => {
  const env = fakeEnv();
  env.document.metas = {
    "icaro-name": "Swarm <& friends>",
    description: "Hold out <b>together</b>",
    "icaro-game": "swarm",
  };
  await open("?base=icaro&game=swarm", env);
  // text, not markup: the fake document has no parser, so it reads back whole
  const title = byId(env, "intro-title");
  assert(title.textContent === "Swarm <& friends>", "heading");
  assert(nameOf(title) === "Swarm <& friends>", "its name");
  assert(why(env) === "Hold out <b>together</b>", "description");
  assertGameOnly(env);
});

/** A game's page has Play and Join a room, and nothing of LibreQuake or Quake. */
function assertGameOnly(env: FakeEnv): void {
  assert(labels(env).join("|") === "Play|Join", labels(env).join("|"));
  assert(rows(env).join("|") === "Join a room", rows(env).join("|"));
  assert(rowOf(env, "Join a room").open === false, "starts closed");
  assert(focusedName(env) === "Play", focusedName(env));
  assert(!env.document.text().includes("Quake"), env.document.text());
}

Deno.test("Intro_Gate: a game's page without icaro.json has only its Play too", async () => {
  const env = fakeEnv();
  env.document.metas = { "icaro-game": "swarm" };
  await open("?base=icaro&game=swarm", env);
  assertGameOnly(env);
  assert(why(env) === "This link starts swarm.", why(env));
});

Deno.test("Intro_Gate: an itch.io game's page has Join a room only with a lobby", async () => {
  let env = fakeEnv();
  env.document.metas = { "icaro-game": "swarm", "icaro-itch": "1" };
  await open("?base=icaro&game=swarm", env);
  assert(rows(env).length === 0, rows(env).join("|"));

  env = fakeEnv();
  env.document.metas = {
    "icaro-game": "swarm",
    "icaro-itch": "1",
    "icaro-lobby": "wss://swarm.example/mp",
  };
  await open("?base=icaro&game=swarm", env);
  assertGameOnly(env);
});

Deno.test("Intro_Gate: a link shows only what can start it", async () => {
  let env = fakeEnv();
  await open("?map=lq_e1m1", env);
  assert(
    labels(env).join("|") === "Download|First episode, 56 MB",
    labels(env).join("|"),
  );
  assert(rows(env).length === 0, rows(env).join("|"));

  env = fakeEnv();
  const gate = await open("?base=icaro", env);
  assert(rows(env).length === 0, rows(env).join("|"));
  assert(labels(env).join("|") === "Play", labels(env).join("|"));
  env.document.button(/^Play$/).click();
  assert(await gate.done === "icaro", "the base");
  assert(!env.local.has(UD_CHOICE_KEY), "a link's content isn't remembered");
});

Deno.test("Intro_Gate: a link without its data takes the player's paks", async () => {
  const env = fakeEnv();
  const gate = await open("?base=id1", env);
  assert(focusedName(env) === "Add files", focusedName(env));
  assert(
    why(env) ===
      "This link starts Quake. It needs pak0.pak from your copy of Quake.",
    why(env),
  );
  assert(rows(env).join("|") === "LibreQuake", rows(env).join("|"));
  const input = fields(env).file;
  assert(input.accept === undefined, "a pak input");

  input.files = [named("autoexec.cfg")];
  await input.fire("change");
  assert(env.imports.length === 0, "only paks are imported");

  input.files = [named("pak0.pak"), named("config.cfg")];
  await input.fire("change");
  assert(env.imports.join() === "pak0.pak", env.imports.join());
  assert(focusedName(env) === "Play", "Play focused");
  assert(why(env).endsWith("Everything it needs is here."), why(env));
  assert(mains(env).length === 1, "one main button");
  focused(env).click();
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
  const gate = await open("?game=hipnotic", env);
  const input = fields(env).file;
  const add = async (name: string) => {
    input.files = [named(name)];
    await input.fire("change");
  };
  await add("pak0.pak");
  assert(focusedName(env) === "Add files", "not yet");
  assert(
    why(env) === "This link starts Scourge of Armagon. It needs the files of " +
        "Scourge of Armagon.",
    why(env),
  );
  const said = () => byId(env, "intro-add-status").textContent;
  assert(
    said() ===
      "pak0.pak: added\nStill needed: the files of Scourge of Armagon.",
    said(),
  );
  await add("hipnotic/pak0.pak");
  assert(focusedName(env) === "Play", "now");
  assert(said().endsWith("\nEverything it needs is here."), said());
  focused(env).click();
  assert(await gate.done === null, "id's data");
});

Deno.test("Intro_Gate: an import and a download can't overlap", async () => {
  const adding = Promise.withResolvers<{ lines: string[]; paks: number }>();
  const downloading = Promise.withResolvers<void>();
  let imports = 0;
  const env = fakeEnv({ install: () => downloading.promise });
  env.importPaks = () => {
    imports++;
    return adding.promise;
  };
  await open("?base=id1", env);
  const input = fields(env).file;
  const download = env.document.button(/^Download and play/);

  input.files = [named("pak0.pak")];
  const importing = input.fire("change");
  assert(download.disabled && input.disabled, "waits for the import");
  adding.resolve({ lines: [], paks: 0 });
  await importing;
  assert(download.disabled === false && input.disabled === false, "free");

  const done = download.click();
  assert(input.disabled, "no import during a download");
  const page = byId(env, "intro");
  page.fire("drop", {
    preventDefault: () => {},
    dataTransfer: { files: [named("pak0.pak")] },
  });
  assert(imports === 1, "a drop during a download imports nothing");
  downloading.reject(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(input.disabled === false, "free after a pause");
});

Deno.test("Intro_Gate: focus moves to Pause during a download and back after", async () => {
  const downloading = Promise.withResolvers<void>();
  const env = fakeEnv({ install: () => downloading.promise });
  await open("", env);
  const download = env.document.button(/^Download and play/);
  const done = download.click();
  assert(focusedName(env) === "Pause download", "pause");
  assert(env.document.button(/^Play$/).disabled, "Play waits");
  downloading.reject(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(env.document.focused === download, "back on the download button");
  assert(env.document.button(/^Play$/).disabled === false, "Play again");
});

Deno.test("Intro_RoomCode takes the lobby's codes and nothing else", () => {
  assert(introRoomCode(" k7q2xmab ") === "K7Q2XMAB", "upper-cased");
  assert(RTCLOBBY_ROOM_CODE.test("K7Q2XMAB"), "as the WebRTC driver reads it");
  for (
    const bad of [
      null,
      "",
      "ABC123",
      "ABC1234",
      "ABCDEFG0", // 0 isn't in the codes' alphabet
      "ABCD-345",
      'ABCD2345";quit',
      "https://example.com/?room=ABCD2345",
    ]
  ) {
    assert(introRoomCode(bad) === null, "refused: " + bad);
  }
});

// The Join a room row's field, and Enter in it
const codeField = (env: FakeEnv) => env.document.field("intro-code");
const code = (env: FakeEnv) => required(codeField(env), "the code field");
const enter = (field: PageElement) =>
  field.fire("keydown", { key: "Enter", preventDefault: () => {} });

Deno.test("Intro_Gate: a game's page joins a room by its code, and keeps the game", async () => {
  const env = fakeEnv();
  env.document.metas = { "icaro-name": "Swarm", "icaro-game": "swarm" };
  await open("?base=icaro&game=swarm", env);
  code(env).value = "abcd2345";
  env.document.button(/^Join$/).click();
  assert(env.navigated.join() === "?room=ABCD2345", env.navigated.join());
  // the build's content needs no download, so the next page doesn't ask again
  assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played");
  // what main.ts addressApply makes of that address
  const next = required(
    urlCfgDefaultGameSearch(env.navigated[0], "swarm"),
  );
  assert(next === "?room=ABCD2345&base=icaro&game=swarm", next);

  const joining = fakeEnv();
  joining.document.metas = env.document.metas;
  await open(next, joining);
  assert(labels(joining).join("|") === "Join", labels(joining).join("|"));
  assert(codeField(joining) === undefined, "no other room is asked for");
});

Deno.test("Intro_Gate: a room code joins through ?room=, by button or Enter", async () => {
  for (const press of ["button", "enter"]) {
    const env = fakeEnv({ store: fakeStore(INSTALLED) });
    const fetched = await withFetchRecorder(async () => {
      await open("", env);
      code(env).value = " abcd2345";
      if (press === "enter") enter(code(env));
      else env.document.button(/^Join$/).click();
    });
    assert(fetched.length === 0, "fetched " + fetched.join());
    assert(env.navigated.join() === "?room=ABCD2345", env.navigated.join());
    assert(env.local.get(INTRO_PLAYED_KEY) === "1", "played");
    assert(!env.local.has(UD_CHOICE_KEY), "a room isn't remembered");
  }
});

Deno.test("Intro_Gate: joining without LibreQuake doesn't count as having played", async () => {
  const env = fakeEnv();
  await open("", env);
  code(env).value = "ABCD2345";
  env.document.button(/^Join$/).click();
  assert(env.navigated.join() === "?room=ABCD2345", env.navigated.join());
  assert(!env.local.has(INTRO_PLAYED_KEY), "not played");
  assert(env.installs.length === 0, "no download from this page");
});

Deno.test("Intro_Gate: a bad room code stays on the page", async () => {
  const env = fakeEnv();
  await open("", env);
  code(env).value = "nope";
  env.document.button(/^Join$/).click();
  assert(env.navigated.length === 0, "not joined");
  assert(env.document.focused === code(env), "back in the field");
  assert(!env.local.has(INTRO_PLAYED_KEY), "not played");
});

Deno.test("Intro_Gate: a room can't be joined during a download", async () => {
  const downloading = Promise.withResolvers<void>();
  const env = fakeEnv({ install: () => downloading.promise });
  await open("", env);
  const done = env.document.button(/^Download and play/).click();
  code(env).value = "ABCD2345";
  assert(code(env).disabled, "the field waits");
  assert(env.document.button(/^Join$/).disabled, "and Join");
  enter(code(env));
  assert(env.navigated.length === 0, "not joined");
  downloading.reject(new DOMException("paused", "AbortError"));
  await done;
  await settle();
  assert(code(env).disabled === false, "free again");
});

Deno.test("Intro_Gate: a room link on a first visit needs no download", async () => {
  const env = fakeEnv();
  const gate = await open("?room=abc123", env);
  assert(codeField(env) === undefined, "no other room is asked for");
  assert(rows(env).length === 0, rows(env).join("|"));
  env.document.button(/^Join$/).click();
  assert(await gate.done === "icaro", "Icaro's base");
  assert(env.installs.length === 0, "nothing downloaded");
});

Deno.test("Intro_Gate: a room on LibreQuake offers its download", async () => {
  const env = fakeEnv();
  const gate = await open("?room=abc123&base=librequake", env);
  assert(codeField(env) === undefined, "no other room is asked for");
  assert(env.installs.length === 0, "nothing before a press");
  env.document.button(/^Download$/).click();
  assert(await gate.done === "librequake", "LibreQuake");
});

Deno.test("Intro_Gate: a browser-hosted room's link shows its code only as the engine joins it", async () => {
  for (const [q, shown] of [["K7Q2XMAB", true], ["k7q2xmab", false]] as const) {
    const env = fakeEnv();
    await open("?room=" + q, env);
    assert(
      why(env) ===
        (shown ? "Room " + q + "." : "This link starts a multiplayer game."),
      q + ": " + why(env),
    );
  }
});

Deno.test("Intro_Gate: a room link with a bad code shows no code", async () => {
  const env = fakeEnv();
  await open("?room=%3Cb%3Ehello", env);
  assert(why(env) === "This link starts a multiplayer game.", why(env));
  assert(!env.document.text().includes("hello"), "not echoed");
});

Deno.test("a page built for a game directory starts it unless the URL names other content", () => {
  // each search, the content introWant then picks: [base, named]
  const cases: [string, string, boolean, string | null][] = [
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
    const after = urlCfgDefaultGameSearch(search, "mygame") ?? search;
    const p = params(after);
    const want = introWant(p, "librequake", false, true);
    assert(
      want.base === base && want.named === named,
      search + ": " + JSON.stringify(want),
    );
    assert(p.get("game") === (game ?? params(search).get("game")), search);
  }
});

const ENGINE = "static/icaro/engine.pak";
const BASE = "static/icaro/icaro/pak0.pak";

// What a launch of query fetches once the launcher is painted
async function fetchedAfterPaint(
  query: string,
  options: FakeEnvOpts = {},
): Promise<string> {
  const env = fakeEnv(options);
  pakForgetPrefetched();
  const calls = await withFetchRecorder(async (calls) => {
    introGate(params(query), env); // left waiting for a person
    await settle();
    await settle();
    assert(calls.length === 0, "fetched before the paint: " + calls);
    env.paint();
    await settle();
  });
  pakForgetPrefetched();
  return calls.join(" ");
}

Deno.test("Intro_Gate fetches Icaro's two paks after the paint, and nothing else", async () => {
  const both = ENGINE + " " + BASE;
  assert(await fetchedAfterPaint("") === both, "first visit");
  // LibreQuake's button focused (evicted): still only Icaro's
  const evicted = {
    storage: { [INTRO_PLAYED_KEY]: "1", [UD_CHOICE_KEY]: "librequake" },
  };
  assert(await fetchedAfterPaint("", evicted) === both, "LibreQuake evicted");
  assert(await fetchedAfterPaint("?launcher=1") === both, "?launcher=1");
  assert(await fetchedAfterPaint("?base=icaro") === both, "base link");
  // no Play for the base on the page: only the pak every game mounts
  for (const query of ["?connect=a", "?map=lq_e1m1", "?base=librequake"]) {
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
  pakForgetPrefetched();
  const calls = await withFetchRecorder(async () => {
    const gate = introGate(params(""), env);
    await settle();
    env.document.buttons()[0].click();
    await gate;
    env.paint();
  });
  assert(calls.length === 0, "fetched after the launch: " + calls);
});

Deno.test("Intro_AfterPaint waits for a frame, then a task; Intro_SaveData reads the browser", async () => {
  {
    const frames: FrameRequestCallback[] = [];
    using _frame = stubGlobal(
      "requestAnimationFrame",
      (fn: FrameRequestCallback) => frames.push(fn),
    );
    let ran = false;
    introAfterPaint(() => ran = true);
    await settle();
    assert(ran === false, "no frame, no call");
    frames[0](0);
    assert(ran === false, "not before the frame's paint");
    await settle();
    assert(ran, "after it");
  }

  assert(introSaveData() === false, "no Network Information API");
  try {
    for (const saveData of [true, false]) {
      Object.defineProperty(globalThis.navigator, "connection", {
        value: { saveData },
        configurable: true,
      });
      assert(introSaveData() === saveData, "saveData " + saveData);
    }
  } finally {
    Reflect.deleteProperty(globalThis.navigator, "connection");
  }
});

Deno.test("Intro_Gate fetches nothing else until a button is pressed", async () => {
  const env = fakeEnv();
  const calls = await withFetchRecorder(async (calls) => {
    let base: string | null | undefined;
    const gate = introGate(params(""), env).then((b) => {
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
    assert(
      !/shareware|Play Quake/.test(labels(env).join("|")),
      "no id button without id's pak0: " + labels(env).join("|"),
    );

    env.document.button(/^Download and play/).click();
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
    const gate = introGate(params(""), env);
    await settle();
    await settle();
    assert(env.installs.length === 0, "no download before the click");
    assert(env.document.text().includes("takes 249 MB."), "its size stored");
    env.document.button(/^Download and play, 116 MB$/).click();
    assert(await gate === "librequake", "LibreQuake starts");
    assert(env.installs[0] === LQ_RELEASES.full, "the full release");
    assert(calls.length === 0, "fetches go through env.install");
  });
  assert(env.local.get(UD_CHOICE_KEY) === "librequake", "choice");
});

Deno.test("Intro_Gate offers the first episode alone as the smaller download", async () => {
  const env = fakeEnv();
  const gate = introGate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^First episode, 56 MB$/).click();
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
          new LQError(
            "http",
            "the download isn't available from this site yet",
          ),
        ) :
        Promise.resolve({});
    },
  });
  let base: string | null | undefined;
  const gate = introGate(params(""), env).then((b) => {
    base = b;
  });
  await settle();
  await settle();
  const download = env.document.button(/^Download and play/);
  await download.click();
  await settle();
  assert(base === undefined, "still waiting");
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
    assert(await introGate(params(""), env) === "librequake", "LibreQuake");
  });
  assert(env.document.getElementById("intro") === null, "no page");
  assert(calls.length === 0, "nothing fetched");
});

Deno.test("Intro_Gate: a link that names its content gets one button", async () => {
  const env = fakeEnv({ store: fakeStore(INSTALLED) });
  const gate = introGate(params("?room=abc&base=librequake"), env);
  await settle();
  await settle();
  assert(labels(env).join("|") === "Join", labels(env).join("|"));
  env.document.button(/^Join$/).click();
  assert(await gate === "librequake", "LibreQuake for a lobby room");
  assert(!env.local.has(UD_CHOICE_KEY), "a link's content isn't remembered");
});

Deno.test("Intro_Gate: ?base=id1 with nothing stored offers LibreQuake", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore(INSTALLED),
  });
  const gate = introGate(params("?base=id1"), env);
  await settle();
  await settle();
  assert(env.document.getElementById("intro") !== null, "page shown");
  assert(
    labels(env).join("|") === "Add files|Play LibreQuake",
    labels(env).join("|"),
  );
  env.document.button(/^Play LibreQuake$/).click();
  assert(await gate === "librequake", "LibreQuake, never id's data");
});

Deno.test("Intro_Gate: ?base=id1 with pak0 stored plays id's data", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  assert(await introGate(params("?base=id1"), env) === null, "id's data");
  assert(env.document.getElementById("intro") === null, "no page");
});

Deno.test("Intro_Gate: remembered id's data with nothing stored falls back to LibreQuake", async () => {
  const env = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1", [UD_CHOICE_KEY]: "id1" },
    store: fakeStore(INSTALLED),
  });
  assert(await introGate(params(""), env) === "librequake", "LibreQuake");
  assert(env.document.getElementById("intro") === null, "no page");
});

Deno.test("Intro_Gate offers Quake by name when id1's pak0 is stored", async () => {
  const env = fakeEnv({
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  const gate = introGate(params(""), env);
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
  const gate = introGate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^Play Quake \(registered\)$/).click();
  assert(await gate === null, "id's data");
});

const stored = (...keys: string[]) =>
  fakeStore(Object.fromEntries(keys.map((k) => [k, new Blob(["PACK"])])));

const library = (env: FakeEnv) =>
  labels(env).filter((l) => /^Play (?!LibreQuake)./.test(l));

const fields = (env: FakeEnv) => {
  const all = [...env.document.body.walk()];
  return {
    file: required(all.find((el) => el.type === "file"), "the file input"),
    mod: required(all.find((el) => el.type === "text"), "the folder name"),
  };
};
const named = (name: string) => new File([], name);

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
  assert(rowOf(env, "Your files").open, "their row is open");
  // LibreQuake has its own row, once
  assert(
    labels(env).filter((l) => l === "Play LibreQuake").length === 1,
    labels(env).join("|"),
  );
});

Deno.test("Intro_Gate: a mod or the rerelease loads the page again", async () => {
  for (
    const [label, query] of [
      [/^Play Mod: mymod$/, "?game=mymod"],
      [/^Play Quake \(2021 rerelease\)$/, "?base=rerelease"],
    ] as const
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
  const mods: (string | null)[] = [];
  env.importPaks = async (files, mod) => {
    mods.push(mod);
    await store.put(
      "static/" + required(mod).toLowerCase() + "/pak0.pak",
      new Blob(["PACK"]),
    );
    return { lines: [files[0].name + ": added"], paks: 1 };
  };
  await open("", env);
  const { file, mod } = fields(env);
  mod.value = " MyMod ";
  file.files = [named("stuff.pak")];
  await file.fire("change");
  assert(mods.join() === "MyMod", mods.join());
  assert(focusedName(env) === "Play Mod: mymod", focusedName(env));
  focused(env).click();
  assert(env.navigated.join() === "?game=mymod", env.navigated.join());
});

Deno.test("Intro_Gate: a folder name Icaro uses imports nothing", async () => {
  const env = fakeEnv();
  await open("", env);
  const { file, mod } = fields(env);
  for (const name of ["id1", "../x", "a/b", "icaro", "-x"]) {
    mod.value = name;
    file.files = [named("pak0.pak")];
    await file.fire("change");
    assert(env.imports.length === 0, name);
    assert(env.document.focused === mod, "back to the name: " + name);
  }
});

Deno.test("Intro_Gate: paks and zips dropped on the page are imported", async () => {
  const env = fakeEnv();
  await open("", env);
  const page = env.document.body.children[0];
  let prevented = 0;
  const event = {
    preventDefault: () => prevented++,
    dataTransfer: {
      // a save needs the running game
      files: [named("pak0.pak"), named("a.zip"), named("s0.sav")],
    },
  };
  page.fire("dragover", event);
  await page.fire("drop", event);
  assert(prevented === 2, "the browser never opens a dropped file");
  assert(env.imports.join() === "pak0.pak,a.zip", env.imports.join());
  assert(rowOf(env, "Your files").open, "where the import shows");
  assert(focusedName(env) === "Play Quake (shareware)", focusedName(env));
});

Deno.test("Intro_Gate: an import shows how far it is and can be cancelled", async () => {
  const env = fakeEnv();
  let aborted = false;
  env.importPaks = (_files, _mod, opts) => {
    const signal = required(opts?.signal);
    required(opts?.onProgress)("a.zip", 37, 100);
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => {
        aborted = true;
        resolve({ lines: ["a.zip: cancelled"], paks: 0 });
      })
    );
  };
  await open("", env);
  const { file } = fields(env);
  file.files = [named("a.zip")];
  const change = file.fire("change");
  const status = byId(env, "intro-add-status");
  assert(status.textContent === "Adding a.zip: 30%", status.textContent);
  const cancel = focused(env);
  assert(cancel.textContent === "Cancel", cancel.textContent);
  cancel.click();
  await change;
  assert(aborted && cancel.hidden, "cancelled, and the button goes");
  assert(status.textContent === "a.zip: cancelled", status.textContent);
  assert(focusedName(env) === "Add files", "back to the files");
});

Deno.test("Intro_Gate: a mod link takes the mod's files, and needs pak1", async () => {
  const store = stored("static/pak0.pak");
  const env = fakeEnv({ store });
  env.importPaks = async (_files, mod) => {
    const key = mod === null ?
      "static/pak1.pak" :
      "static/" + mod + "/progs.dat";
    await store.put(key.toLowerCase(), new Blob(["PACK"]));
    return { lines: [], paks: 1 };
  };
  // no id1 stored: the missing-data page
  await store.remove("static/pak0.pak");
  await open("?game=MyMod", env);
  assert(
    why(env) === "This link starts the mod MyMod. It needs pak0.pak and " +
        "pak1.pak from your copy of Quake, and the files of the mod MyMod.",
    why(env),
  );
  const { file, mod } = fields(env);
  const add = async (name: string) => {
    mod.value = name;
    file.files = [named("x.pak")];
    await file.fire("change");
  };
  await store.put("static/pak0.pak", new Blob(["PACK"]));
  await add("mymod");
  assert(focusedName(env) === "Add files", "not yet");
  await add("");
  assert(focusedName(env) === "Play", "now");
});

Deno.test("Intro_Gate: a room link says what the room needs, and starts once it is added", async () => {
  for (
    const [query, content, first, adds, base] of [
      [
        "?room=ABCD2345&base=rerelease&game=mg1",
        "Quake (2021 rerelease): Dimension of the Machine",
        "the paks of the 2021 rerelease",
        ["static/rerelease/id1/pak0.pak", "static/rerelease/mg1/pak0.pak"],
        "rerelease",
      ],
      [
        "?room=ABCD2345&base=rerelease",
        "Quake (2021 rerelease)",
        "the paks of the 2021 rerelease",
        ["static/rerelease/id1/pak0.pak"],
        "rerelease",
      ],
      [
        "?room=ABCD2345&base=id1&game=hipnotic",
        "Scourge of Armagon",
        "pak0.pak from your copy of Quake",
        ["static/pak0.pak", "static/hipnotic/pak0.pak"],
        null,
      ],
    ] as const
  ) {
    const store = fakeStore(INSTALLED);
    const env = fakeEnv({ storage: { [INTRO_PLAYED_KEY]: "1" }, store });
    const left: string[] = [...adds];
    env.importPaks = async () => {
      await store.put(required(left.shift()), new Blob(["PACK"]));
      return { lines: [], paks: 1 };
    };
    const gate = introGate(params(query), env);
    await settle();
    await settle();
    assert(
      why(env).startsWith(
        "Room ABCD2345 runs " + content + ". It needs " + first + ", and ",
      ) || (adds.length === 1 && why(env).endsWith("It needs " + first + ".")),
      why(env),
    );
    const { file } = fields(env);
    while (left.length > 0) {
      assert(focusedName(env) === "Add files", query + ": not yet");
      file.files = [named("pak0.pak")];
      await file.fire("change");
    }
    assert(focusedName(env) === "Join", query + ": now");
    focused(env).click();
    assert(await gate === base, query);
  }
});

// A fetch that answers HEAD with each path's { status, type }, recording calls
function headFetch(
  answers: Record<string, { status: number; type?: string } | undefined>,
) {
  const calls: { path: string; method: string | undefined }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = String(input);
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
    assert(introIsDevHost(h), h);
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
    assert(introIsDevHost(h) === false, h);
  }
});

Deno.test("Intro_LocalPaks asks nothing on another host", async () => {
  const f = headFetch({ "static/pak0.pak": { status: 200 } });
  const local = await introLocalPaks("quake.anglezarke.games", f.fetch);
  assert(local.pak0 === false && local.pak1 === false, "none");
  assert(f.calls.length === 0, "no request: " + JSON.stringify(f.calls));
});

Deno.test("Intro_LocalPaks: HEAD for static/'s id1 paks on a dev host", async () => {
  let f = headFetch({
    "static/pak0.pak": { status: 200 },
    "static/pak1.pak": { status: 200 },
  });
  let local = await introLocalPaks("localhost", f.fetch);
  assert(local.pak0 && local.pak1, "both: " + JSON.stringify(local));
  assert(f.calls.every((c) => c.method === "HEAD"), "HEAD only");
  assert(
    f.calls.map((c) => c.path).join(" ") === "static/pak0.pak static/pak1.pak",
    "paths",
  );

  f = headFetch({ "static/pak0.pak": { status: 200 } });
  local = await introLocalPaks("127.0.0.1", f.fetch);
  assert(local.pak0 && local.pak1 === false, "pak0 alone");

  // no pak0: pak1 isn't asked about
  f = headFetch({
    "static/pak0.pak": { status: 404 },
    "static/pak1.pak": { status: 200 },
  });
  local = await introLocalPaks("[::1]", f.fetch);
  assert(local.pak0 === false && local.pak1 === false, "404");
  assert(f.calls.length === 1, "pak1 not asked");

  // a server's HTML fallback for a missing file
  f = headFetch({ "static/pak0.pak": { status: 200, type: "text/html" } });
  local = await introLocalPaks("localhost", f.fetch);
  assert(local.pak0 === false, "HTML isn't a pak");

  // the rerelease's one pak, for ?base=rerelease
  f = headFetch({ "static/rerelease/id1/pak0.pak": { status: 200 } });
  local = await introLocalPaks("localhost", f.fetch, "rerelease/id1");
  assert(local.pak0 && local.pak1 === false, "rerelease");
  assert(f.calls.length === 1, "id1's paks not asked for");

  // the request fails
  f = headFetch({});
  local = await introLocalPaks("localhost", f.fetch);
  assert(local.pak0 === false, "network error");
});

Deno.test("Intro_Gate offers Quake from static/ on a dev host with nothing stored", async () => {
  const env = fakeEnv();
  env.localPaks = () => Promise.resolve({ pak0: true, pak1: true });
  const gate = introGate(params(""), env);
  await settle();
  await settle();
  env.document.button(/^Play Quake \(registered\)$/).click();
  assert(await gate === null, "id's data");
});

Deno.test("Intro_Gate: ?base=id1 and ?base=rerelease play static/'s paks on a dev host", async () => {
  for (
    const [name, dir, base] of [
      ["id1", "id1/pak0", null],
      ["rerelease", "rerelease/id1", "rerelease"],
    ] as const
  ) {
    const env = fakeEnv({ storage: { [INTRO_PLAYED_KEY]: "1" } });
    env.localPaks = (asked) =>
      Promise.resolve({ pak0: asked === dir, pak1: false });
    assert(await introGate(params("?base=" + name), env) === base, name);
    assert(env.document.getElementById("intro") === null, "no page");
  }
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
  assert(await introGate(params("?base=id1"), env) === null, "id's data");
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
  introGate(params("?base=librequake"), env);
  await settle();
  await settle();
  assert(asked === false, "not asked");
});

// The page loads the vendored copy, Deno (tests, tools/fetch_data.ts) the CDN
// URL that deno.lock pins: both must be the same bytes
Deno.test("index.html and deno.json load the same pinned zip.js", async () => {
  const map = await pageImportMap();
  const local = map.imports["@zip.js/zip.js"];
  const vendored = /^\.\.\/\.\.\/vendor\/zip\.js-(\d+\.\d+\.\d+)\/([^/]+\.js)$/
    .exec(
      local,
    );
  assertExists(vendored, "vendored: " + local);
  assert(/^sha384-/.test(map.integrity[local]), "integrity for " + local);

  const url = "https://cdn.jsdelivr.net/npm/@zip.js/zip.js@" + vendored[1] +
    "/dist/" + vendored[2];
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await Deno.readFile(new URL("../" + local, import.meta.url)),
  );
  const sha256 = Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const lock: { remote: Record<string, string> } = JSON.parse(
    await Deno.readTextFile(new URL("../../../deno.lock", import.meta.url)),
  );
  assert(lock.remote[url] === sha256, "deno.lock's bytes for " + url);

  const rootMap: { imports: Record<string, string> } = JSON.parse(
    await Deno.readTextFile(new URL("../../../deno.json", import.meta.url)),
  );
  assert(rootMap.imports["@zip.js/zip.js"] === url, "deno.json matches");
  const serverMap: { imports?: Record<string, string> } = JSON.parse(
    await Deno.readTextFile(
      new URL("../../room-server/deno.json", import.meta.url),
    ),
  );
  assert(
    serverMap.imports === undefined,
    "the server workspace member uses the root import map",
  );
});

Deno.test("Intro_LocalLibreQuake: HEAD for static/'s LibreQuake on a dev host or a plain http page", async () => {
  const path = "static/librequake/id1/pak0.pak";
  let f = headFetch({ [path]: { status: 200 } });
  assert(
    await introLocalLibreQuake("quake.anglezarke.games", f.fetch) === false,
    "another host",
  );
  assert(f.calls.length === 0, "no request: " + JSON.stringify(f.calls));

  assert(await introLocalLibreQuake("127.0.0.1", f.fetch), "served");
  assert(
    f.calls.length === 1 && f.calls[0].path === path &&
      f.calls[0].method === "HEAD",
    "one HEAD: " + JSON.stringify(f.calls),
  );

  f = headFetch({ [path]: { status: 404 } });
  assert(await introLocalLibreQuake("localhost", f.fetch) === false, "404");
  f = headFetch({ [path]: { status: 200, type: "text/html" } });
  assert(await introLocalLibreQuake("localhost", f.fetch) === false, "HTML");
  f = headFetch({});
  assert(await introLocalLibreQuake("[::1]", f.fetch) === false, "error");

  f = headFetch({ [path]: { status: 200 } });
  assert(
    await introLocalLibreQuake("192.168.1.5", f.fetch, true) === false,
    "a network address over https",
  );
  assert(
    await introLocalLibreQuake("192.168.1.5", f.fetch, false),
    "deno task lan's page",
  );
});

Deno.test("Intro_LocalLibreQuake: waits for a slow server, but not for good", async () => {
  // a dev server that is compiling the page's modules answers after seconds
  const served = async (seconds: number) => {
    let limit = Infinity;
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      limit = ms / 1000;
      return new AbortController().signal;
    };
    const f = headFetch({ "static/librequake/id1/pak0.pak": { status: 200 } });
    const fetch: typeof globalThis.fetch = (path, init) =>
      seconds < limit ?
        f.fetch(path, init) :
        Promise.reject(new DOMException("timed out", "TimeoutError"));
    try {
      return await introLocalLibreQuake("localhost", fetch);
    } finally {
      AbortSignal.timeout = timeout;
    }
  };
  assert(await served(10), "served after 10 s");
  assert(await served(3600) === false, "never answers");
});

Deno.test("Intro_Decide: a devMap link to LibreQuake skips a first visit's page", () => {
  const decide = (q: string, devMap: boolean, installed = true) =>
    introDecide({
      params: params(q),
      played: false,
      choice: null,
      installed,
      devMap,
    });
  assert(startOf(decide("?map=lq_e1m1", true)) === "librequake", "map link");
  assert("ask" in decide("?map=lq_e1m1", false), "not a dev map link");
  assert("ask" in decide("?map=lq_e1m1", true, false), "would download");
  assert("ask" in decide("?base=id1&map=e1m1", true), "id's data missing");
});

Deno.test("Intro_Gate plays static/'s LibreQuake on a dev host without a download", async () => {
  const env = fakeEnv();
  env.localLibreQuake = () => Promise.resolve(true);
  const gate = introGate(params(""), env);
  await settle();
  await settle();
  assert(env.document.getElementById("intro") !== null, "first visit: page");
  assert(
    !labels(env).some((l) => /^Download/.test(l)),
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
  assert(await introGate(params(q), env) === "librequake", "LibreQuake");
  assert(env.document.getElementById("intro") === null, "no page");
  assert(env.installs.length === 0, "nothing installed");
  assert(!env.local.has(INTRO_PLAYED_KEY), "no played state written");

  // not served: the first visit still asks
  const env2 = fakeEnv();
  env2.localLibreQuake = () => Promise.resolve(false);
  introGate(params(q), env2);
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
  assert(await introGate(params(""), env) === "librequake", "stored");
  const env2 = fakeEnv({
    storage: { [INTRO_PLAYED_KEY]: "1" },
    store: stored("static/rerelease/id1/pak0.pak"),
  });
  env2.localLibreQuake = probe;
  assert(
    await introGate(params("?base=rerelease"), env2) === "rerelease",
    "rerelease",
  );
  assert(asked === 0, "asked " + asked + " times");
});

// ?game= through url_config.ts (urlCfgGame), as apps/web/src/main.ts reads it: a name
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
      const want = introWant(params(q), null, id1);
      assert(
        want.base === "icaro" && want.named === false &&
          want.missing !== true,
        q + " id1=" + id1 + ": " + JSON.stringify(want),
      );
    }
    // the last pick still counts, as with no ?game= at all
    const picked = introWant(params(q), "id1", true);
    assert(picked.base === null && picked.named === false, q + " picked id1");
  }
});

Deno.test("Intro_Want: an accepted ?game= still asks for id's data", () => {
  for (const q of ["?game=hipnotic", "?game=ROGUE", "?game=nosuchdir"]) {
    const missing = introWant(params(q), null, false);
    assert(
      missing.base === "librequake" && missing.named === true &&
        missing.missing === true,
      q + " without id1: " + JSON.stringify(missing),
    );
    const present = introWant(params(q), null, true);
    assert(
      present.base === null && present.missing === false,
      q + " with id1: " + JSON.stringify(present),
    );
  }
});

Deno.test("Intro_Decide: a returning player isn't stopped by a refused ?game=", () => {
  for (const q of REFUSED) {
    const d = introDecide({
      params: params(q),
      played: true,
      choice: null,
      installed: true,
      id1: false,
    });
    assert(startOf(d) === "librequake", q + ": " + JSON.stringify(d));
  }
  const pack = introDecide({
    params: params("?game=hipnotic"),
    played: true,
    choice: null,
    installed: true,
    id1: false,
  });
  assert("ask" in pack && pack.ask.missing === true, "a pack still asks");
});

Deno.test("Intro_Gate: a refused ?game= goes straight in for a returning player, with nothing fetched", async () => {
  const store: StorageStore = {
    kind: "memory",
    put: () => Promise.reject(new Error("no write")),
    remove: () => Promise.reject(new Error("no removal")),
    list: () => Promise.resolve([{ key: UD_LQ_MANIFEST, size: 1 }]),
    get: (key) =>
      Promise.resolve(
        key === UD_LQ_MANIFEST ?
          new Blob([
            JSON.stringify({
              version: "v0.09-beta",
              variant: "full",
              sha256: "00",
              files: 1,
            }),
          ]) :
          null,
      ),
  };
  const env: IntroEnv = {
    ...fakeEnv({
      storage: { [INTRO_PLAYED_KEY]: "1" },
      store,
      install: () => Promise.reject(new Error("no install")),
    }),
    get document(): Document {
      throw new Error("a page was built");
    },
  };
  const calls = await withFetchRecorder(async () => {
    assert(
      await introGate(params("?game=../x"), env) === "librequake",
      "LibreQuake",
    );
  });
  assert(calls.length === 0, "nothing fetched: " + calls.join(" "));
});

// A standard-mapping pad with the given buttons down and left stick
const padWith = (down: number[] = [], axes = [0, 0]): PadLike => ({
  connected: true,
  buttons: Array.from({ length: 17 }, (_, i) => ({
    pressed: down.includes(i),
  })),
  axes,
});
const [PAD_A, PAD_B, PAD_UP, PAD_DOWN] = [0, 1, 12, 13];

// One launcher poll with the pad as given
function poll(env: FakeEnv, pad: PadLike): void {
  env.pad = pad;
  env.frames.splice(0).forEach((fn) => fn());
}

// Presses a button on a pad the launcher already knows, and lets go
function tap(env: FakeEnv, button: number): void {
  poll(env, padWith());
  poll(env, padWith([button]));
  poll(env, padWith());
}

const key = (
  env: FakeEnv,
  name: string,
  target: HTMLElement,
  extra: Partial<Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey">> = {},
): boolean => {
  let prevented = false;
  env.document.body.children[0].fire("keydown", {
    key: name,
    target,
    preventDefault: () => prevented = true,
    ...extra,
  });
  return prevented;
};

Deno.test("Intro_Gate: a gamepad reaches every control and Play, then is left alone", async () => {
  const env = fakeEnv();
  const gate = await open("", env);
  const page = env.document.body.children[0];
  const controls = uiControls(page);
  const play = focused(env);
  const seen = new Set([play]);
  for (let i = 0; i < controls.length; i++) {
    tap(env, PAD_DOWN);
    seen.add(focused(env));
  }
  assert(seen.size === controls.length, seen.size + "/" + controls.length);
  tap(env, PAD_DOWN);
  assert(page.scrolled > 0, "past the last control the page scrolls");
  for (let i = 0; i < controls.length; i++) tap(env, PAD_UP);
  assert(env.document.focused === play, "back to Play");
  assert(page.getAttribute("data-nav") !== null, "the ring shows");

  tap(env, PAD_DOWN);
  tap(env, PAD_A);
  assert(rowOf(env, "LibreQuake").open, "A opens a row");
  assert(uiControls(page).length > controls.length, "with more to reach");
  tap(env, PAD_DOWN);
  assert(focusedName(env) === "Download and play, 116 MB", focusedName(env));
  play.focus();

  poll(env, padWith([PAD_A]));
  assert(page.parent !== null, "not while A is held");
  poll(env, padWith());
  assert(await gate.done === "icaro", "started");
  assert(env.frames.length === 0, "no more polling");
});

Deno.test("Intro_Gate: B pauses a download, and A starts one", async () => {
  const signals: AbortSignal[] = [];
  const env = fakeEnv({
    install: (_release, opts) => {
      const signal = required(opts.signal);
      signals.push(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("paused", "AbortError")),
        )
      );
    },
  });
  await open("", env);
  const download = env.document.button(/^Download and play/);
  rowOf(env, "LibreQuake").open = true;
  download.focus();
  tap(env, PAD_A);
  assert(signals.length === 1, "started by A");
  tap(env, PAD_B);
  assert(signals[0].aborted, "paused by B");
  await settle();
  assert(env.document.focused === download, "back on the button");
});

Deno.test("Intro_Gate: a gamepad opens a link or the file picker only when the browser allows it", async () => {
  const env = fakeEnv();
  await open("", env);
  const { file } = fields(env);
  let clicks = 0;
  file.click = () => clicks++;
  const link = required(
    [...env.document.body.walk()].find((el) => el.tagName === "A"),
  );
  let opened = 0;
  link.click = () => opened++;
  rowOf(env, "LibreQuake").open = true;
  link.focus();
  tap(env, PAD_A);
  assert(opened === 0, "a gamepad does not open the link");
  rowOf(env, "Your files").open = true;
  env.document.button(/^Add files$/).focus();
  tap(env, PAD_A);
  assert(clicks === 0, "no picker without the person's press");
  env.active = true;
  tap(env, PAD_A);
  assert(clicks === 1, "opened where the browser allows it");
});

Deno.test("Intro_Gate: the footer's links open in a new tab, also from a gamepad", async () => {
  const env = fakeEnv();
  await open("", env);
  const [foot] = [...env.document.body.walk()].filter((el) =>
    el.tagName === "FOOTER"
  );
  const links = [...foot.walk()].filter((el) => el.tagName === "A");
  assert(
    links.map((a) => a.href).join() ===
      "privacy/index.html,static/licences.txt," + ICARO_SOURCE_URL,
    links.map((a) => a.href).join(),
  );
  for (const a of links) {
    assert(a.target === "_blank" && a.rel === "noopener noreferrer", a.href);
    assert(nameOf(a).endsWith("(opens in a new tab)"), nameOf(a));
  }
  let opened = 0;
  links[0].click = () => opened++;
  links[0].focus();
  tap(env, PAD_A);
  assert(opened === 0, "no tab without the person's press");
  const said = byId(env, "intro-foot-status").textContent;
  assert(said.startsWith("To open that page"), said);
  env.active = true;
  tap(env, PAD_A);
  assert(opened === 1, "opened where the browser allows it");
});

Deno.test("Intro_Gate: A on the room code joins only when one is entered", async () => {
  const env = fakeEnv();
  await open("", env);
  rowOf(env, "Join a room").open = true;
  code(env).focus();
  tap(env, PAD_A);
  assert(env.navigated.length === 0, "not joined");
  code(env).value = "abcd2345";
  tap(env, PAD_A);
  assert(env.navigated.join() === "?room=ABCD2345", env.navigated.join());
});

Deno.test("Intro_Gate: A on a bad room code marks it invalid", async () => {
  const env = fakeEnv();
  await open("", env);
  const field = code(env);
  field.value = "abc1";
  rowOf(env, "Join a room").open = true;
  field.focus();
  tap(env, PAD_A);
  assert(field.getAttribute("aria-invalid") === "true", "marked");
});

Deno.test("Intro_Gate: A with the focus nowhere shows Play without pressing it", async () => {
  const env = fakeEnv();
  await open("", env);
  const play = focused(env);
  env.document.focused = null;
  tap(env, PAD_A);
  assert(env.document.focused === play, "shown");
  assert(env.document.body.children.length === 1, "not started");
});

Deno.test("Intro_Gate: arrow keys move through the controls, and Tab stays inside", async () => {
  const env = fakeEnv();
  await open("", env);
  const controls = uiControls(env.document.body.children[0]);
  const first = controls[0];
  const last = controls[controls.length - 1];
  assert(key(env, "ArrowDown", first), "taken");
  assert(env.document.focused === controls[1], "down");
  assert(key(env, "ArrowUp", controls[1]), "taken");
  assert(env.document.focused === first, "up");
  assert(key(env, "ArrowUp", first) === false, "the page scrolls at the top");
  assert(key(env, "ArrowDown", last) === false, "and at the end");
  const field = code(env);
  assert(key(env, "ArrowLeft", field) === false, "the caret's");
  assert(key(env, "ArrowDown", first, { ctrlKey: true }) === false, "chord");

  assert(key(env, "Tab", last), "round the end");
  assert(env.document.focused === first, "to the first");
  assert(key(env, "Tab", first, { shiftKey: true }), "round the start");
  assert(env.document.focused === last, "to the last");
  assert(key(env, "Tab", controls[1]) === false, "the browser's otherwise");
  assert(key(env, "Tab", last, { altKey: true }), "Safari's Option+Tab too");
  const bar = required(env.document.field("intro-bar"));
  assert(key(env, "Tab", bar), "not out of the page from the progress bar");
  assert(env.document.focused === first, "round to the first");
});

Deno.test("Intro_Gate: a row can't be closed over a download", async () => {
  const downloading = Promise.withResolvers<void>();
  const env = fakeEnv({ install: () => downloading.promise });
  await open("", env);
  const row = rowOf(env, "LibreQuake");
  row.children[0].click();
  assert(row.open, "open");
  env.document.button(/^Download and play/).click();
  row.children[0].click();
  assert(row.open, "its progress stays in view");
  env.document.body.children[0].fire("drop", {
    preventDefault: () => {},
    dataTransfer: { files: [named("pak0.pak")] },
  });
  const other = rowOf(env, "Your files");
  assert(other.open === false, "a dropped file opens no other row");
  const aside = byId(env, "intro-aside");
  assert(aside.textContent.startsWith("Wait for this"), aside.textContent);
  downloading.reject(new DOMException("paused", "AbortError"));
  await settle();
  assert(aside.textContent === "", "and no longer once it has stopped");
  row.children[0].click();
  assert(row.open === false, "closes again");
});

Deno.test("Intro_Gate: the page, its rows and its fields are named for screen readers", async () => {
  // a stored pak, so the library has an item to check
  const env = fakeEnv({
    store: fakeStore({ "static/pak0.pak": new Blob(["PACK"]) }),
  });
  await open("", env);
  const all = [...env.document.body.walk()];
  // the element whose id an attribute holds; null when either is missing
  const target = (id: string | null) =>
    id === null ? null : env.document.getElementById(id);
  const attr = (el: PageElement, name: string) => el.getAttribute(name);
  const page = env.document.body.children[0];
  assert(attr(page, "role") === "dialog", "role");
  assert(target(attr(page, "aria-labelledby")) !== null, "name");
  assert(
    nameOf(byId(env, "intro-title")) === "Icaro",
    "not a letter at a time",
  );
  const play = env.document.button(/^Play$/);
  assert(target(attr(play, "aria-describedby")) !== null, "what Play plays");
  const bar = required(env.document.field("intro-bar"));
  assert(attr(bar, "role") === "progressbar", "progress");
  const link = required(all.find((el) => el.tagName === "A"));
  assert(attr(link, "aria-label") !== null, "link");
  const list = required(all.find((el) => el.tagName === "UL"));
  assert(attr(list, "role") === "list", "library");
  assert(attr(list, "aria-label") !== null, "library name");
  assert(list.children.length > 0, "the library has an item");
  assert(list.children.every((c) => c.tagName === "LI"), "items");
  const inputs = all.filter((el) => el.tagName === "INPUT");
  assert(inputs.length > 0, "the page has fields");
  for (const input of inputs) {
    assert(
      input.hidden || input.parent?.tagName === "LABEL",
      "each field has a label",
    );
  }
  for (const el of all.filter((e) => attr(e, "aria-describedby") !== null)) {
    for (const part of required(attr(el, "aria-describedby")).split(" ")) {
      assert(target(part) !== null, part);
    }
  }
  for (const el of all.filter((e) => attr(e, "role") === "status")) {
    assert(attr(el, "aria-live") === "polite", "live");
  }

  const field = code(env);
  field.value = "nope";
  env.document.button(/^Join$/).click();
  assert(attr(field, "aria-invalid") === "true", "invalid code");
  field.fire("input");
  assert(attr(field, "aria-invalid") === null, "cleared while typing");
  field.value = "ABCD2345";
  env.document.button(/^Join$/).click();
  assert(attr(field, "aria-invalid") === "false", "fixed");

  const { file, mod } = fields(env);
  mod.value = "id1";
  file.files = [named("pak0.pak")];
  await file.fire("change");
  assert(attr(mod, "aria-invalid") === "true", "invalid mod name");
  assert(attr(mod, "aria-errormessage") === "intro-add-status", "the rule");
  mod.fire("input");
  assert(attr(mod, "aria-invalid") === null, "cleared while typing");
  assert(attr(mod, "aria-errormessage") === null, "not the import log");
});

Deno.test("Intro_Gate: a download is read out in quarters, not every tick", async () => {
  const said: string[] = [];
  const env = fakeEnv();
  env.install = (_release, opts) => {
    const progress = required(opts.onProgress);
    const bar = required(env.document.field("intro-bar"));
    const spoken = required(env.document.field("intro-sr"));
    const note = () => {
      if (said.at(-1) !== spoken.textContent) said.push(spoken.textContent);
    };
    note();
    const now = Date.now;
    let t = 0;
    Date.now = () => t += 1000; // every tick is shown
    try {
      for (let done = 0; done <= 100; done += 5) {
        progress("download", done, 100);
        note();
      }
      assert(bar.getAttribute("aria-valuenow") === "100", "value");
      env.document.button(/^Pause download$/).focus();
      progress("verify", 1, 1);
      note();
      assert(env.document.focused === bar, "focus stays when Pause goes");
    } finally {
      Date.now = now;
    }
    return Promise.resolve({});
  };
  const gate = await open("", env);
  env.document.button(/^Download and play/).click();
  await gate.done;
  const percents: number[] = [];
  for (const line of said) {
    const found = /(\d+)%/.exec(line);
    if (found !== null) percents.push(Number(found[1]));
  }
  assert(percents.join() === "0,25,50,75,100", percents.join());
  assert(
    said.length === percents.length + 2,
    "one line before the percent and one after",
  );
});
