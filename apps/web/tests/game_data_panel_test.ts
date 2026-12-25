// The Game data panel (apps/web/src/game_data_panel.ts) over a fake page, with
// what it asks of the engine faked too.

import { assertEqual } from "../../../tests/support/assert.ts";
import {
  makeElement,
  withFakeGlobals,
} from "../../../tests/support/fake_input_dom.ts";
import { udInit } from "../src/game_data_panel.ts";
import { udImport } from "../../../src/platform/browser/userdata.ts";
import { padNav } from "../../../src/platform/browser/pad_nav.ts";
import {
  storageGetSetting,
  storageGetStoreOpener,
  storageRegisterSettings,
  storageRegisterStoreOpener,
  storageRemoveSetting,
  storageSetSetting,
} from "../../../src/platform/ports/storage_port.ts";
import { saveDecode } from "../../../src/platform/save_store.ts";
import {
  autosaveEncodeMeta,
  autosaveMetaKey,
} from "../../../src/platform/browser/autosave.ts";
import { productsSet } from "../../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

productsSet(quakeProducts);

// The Game data panel over a page of fakes and a store whose operations
// named in `broken` reject. press() clicks a button by its name, then lets
// what the click started run. `calls` stands in for engine callbacks.
async function withPanel(files, fn, calls = {}) {
  const map = new Map(Object.entries(files));
  const broken = {};
  const run = (op, key, result) =>
    broken[op]?.(key) ?
      Promise.reject(new Error(op + " refused")) :
      Promise.resolve(result());
  const element = (tag) => {
    const e = Object.assign(makeElement(tag.toUpperCase()), {
      replaceChildren() {
        this.children.length = 0;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      querySelectorAll(name) {
        const tags = name.toUpperCase().split(/, ?/);
        return all(this).filter((e) => tags.includes(e.tagName));
      },
      focus() {
        document.activeElement = this;
      },
      click() {
        this.fire("click");
      },
    });
    Object.defineProperty(e, "parentElement", { get: () => e.parent });
    return e;
  };
  const all = (e) => e.children.flatMap((c) => [c, ...all(c)]);
  const document = element("document");
  Object.assign(document, {
    createElement: element,
    getElementById: () => null,
    head: element("head"),
    body: element("body"),
    activeElement: null,
  });
  // what nothing handles would end the whole file, not fail one assert
  const leaked = [];
  const unhandled = (e) => {
    e.preventDefault();
    leaked.push(e.reason.message);
  };
  addEventListener("unhandledrejection", unhandled);
  const saved = storageGetStoreOpener();
  const hadElement = Object.hasOwn(globalThis, "HTMLElement");
  if (!hadElement) globalThis.HTMLElement = class {};
  storageRegisterStoreOpener(() =>
    Promise.resolve({
      kind: "memory",
      list: () =>
        run(
          "list",
          "",
          () => [...map].map(([key, b]) => ({ key, size: b.size })),
        ),
      get: (key) => run("get", key, () => map.get(key) ?? null),
      put: (key, blob) => run("put", key, () => void map.set(key, blob)),
      remove: (key) => run("remove", key, () => void map.delete(key)),
    })
  );
  const commands = new Map();
  const engine = {
    addCommand: (name, f) => commands.set(name, f),
    conPrintf: () => {},
    addText: () => {},
    menuOpen: () => false,
    saveConfig: () => "",
    invalidateSave: () => {},
    ...calls,
  };
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  try {
    await withFakeGlobals(
      { document, window: element("window") },
      async () => {
        udInit(engine);
        const find = (test) => all(document.body).find(test);
        const press = async (name) => {
          find((e) =>
            e.tagName === "BUTTON" &&
            (e.attributes["aria-label"] ?? e.textContent) === name
          ).fire("click");
          await settle();
        };
        try {
          await fn({
            broken,
            left: () => [...map.keys()],
            press,
            settle,
            find,
            focused: () => document.activeElement,
            open: async () => {
              commands.get("menu_gamedata")();
              await settle();
            },
            status: () => find((e) => e.id === "ud-status").textContent,
            text: () => all(document.body).map((e) => e.textContent).join("|"),
          });
        } finally {
          if (padNav.take !== null) await press("Close");
        }
        assertEqual(leaked.join(), "", "every rejection was handled");
      },
    );
  } finally {
    removeEventListener("unhandledrejection", unhandled);
    storageRegisterStoreOpener(saved);
    if (!hadElement) delete globalThis.HTMLElement;
  }
}

Deno.test("the Game data panel says what storage refused, and lists what is left", async () => {
  const files = {
    "demos/a.dem": new Blob(["demo"]),
    "librequake/manifest.json": new Blob(["{}"]),
    "static/librequake/id1/maps/a.bsp": new Blob(["map"]),
    "static/pak0.pak": new Blob(["PACK"]),
  };
  await withPanel(files, async ({ broken, open, press, status, text }) => {
    await open();

    // cut short after the manifest
    broken.remove = (key) => key !== "librequake/manifest.json";
    await press("Remove LibreQuake");
    assertEqual(status(), "Could not remove LibreQuake.", "LibreQuake");
    assertEqual(text().includes("Part downloaded"), true, "what is left");

    // a mod's removal begins with a write
    broken.put = () => true;
    await press("Remove Quake (shareware)");
    assertEqual(status(), "Could not remove Quake (shareware).", "a game");
    assertEqual(text().includes("|pak0.pak, 1 KB"), true, "still listed");

    broken.get = () => true;
    await press("Export a.dem");
    assertEqual(status(), "Could not export a.dem.", "export");

    await press("Remove a.dem");
    assertEqual(status(), "Could not remove a.dem.", "a demo");
    delete broken.remove;
    await press("Remove a.dem");
    assertEqual(status(), "Removed a.dem.", "no stale failure");
  });
});

Deno.test("the Game data panel has one row for a game, and Remove takes all its files", async () => {
  const pak = new Blob(["PACK"]);
  const files = {
    "static/pak0.pak": pak,
    "static/pak1.pak": pak,
    "static/ad/pak0.pak": pak,
    "static/ad/pak1.pak": pak,
    "static/ad/progs.dat": pak,
    "static/cut/pak1.pak": pak,
    "static/maps/hall.bsp": pak,
  };
  await withPanel(files, async (panel) => {
    const { find, left, open, press, status, text } = panel;
    await open();
    const has = (name) =>
      find((e) => e.attributes["aria-label"] === name) !== undefined;
    assertEqual(text().includes("|pak0.pak, pak1.pak, 1 KB"), true, "two");
    assertEqual(text().includes("|3 files, 1 KB"), true, "more than two");
    assertEqual(has("Play Mod: ad"), true, "can start");
    assertEqual(has("Remove cut") && !has("Play cut"), true, "can't start");
    assertEqual(text().includes("Needs more files"), true, "and says so");

    await press("Remove Mod: ad");
    assertEqual(status().startsWith("Removed Mod: ad."), true, status());
    assertEqual(has("Remove Mod: ad"), false, "the whole of it");
    assertEqual(
      left().join(),
      Object.keys(files).filter((k) => !k.startsWith("static/ad/")).join(),
      "and nothing else",
    );

    await press("Remove maps/hall.bsp");
    assertEqual(text().includes("hall.bsp|"), false, "a map by itself");
  });
});

Deno.test("adding files points to Play only when a game can start", async () => {
  const hint = "Press Play beside a game to start it.";
  const addMap = async ({ find, open, settle }) => {
    await open();
    find((e) => e.type === "text").value = "";
    const input = find((e) => e.type === "file");
    input.files = [new File(["map"], "hall.bsp")];
    input.fire("change");
    await settle();
  };
  const cases = [
    [{}, false, "no game"],
    [{ "static/ad/pak0.pak": new Blob(["PACK"]) }, false, "a mod alone"],
    [{ "static/pak0.pak": new Blob(["PACK"]) }, true, "Quake"],
  ];
  for (const [files, want, what] of cases) {
    await withPanel(files, async (panel) => {
      await addMap(panel);
      assertEqual(panel.left().includes("static/maps/hall.bsp"), true, what);
      assertEqual(panel.status().includes(hint), want, what);
    });
  }
});

Deno.test("a gamepad moves through the Game data panel, presses and closes it", async () => {
  const [A, B, UP, DOWN] = [0, 1, 12, 13];
  const files = { "demos/a.dem": new Blob(["demo"]) };
  await withPanel(files, async ({ find, focused, open, status, text }) => {
    const poll = (...down) =>
      padNav.take?.({
        connected: true,
        buttons: Array.from({ length: 17 }, (_, i) => ({
          pressed: down.includes(i),
        })),
        axes: [0, 0],
      });
    const tap = async (button) => {
      poll(button);
      poll();
      await new Promise((r) => setTimeout(r, 20));
    };
    const byLabel = (name) =>
      find((e) => (e.attributes["aria-label"] ?? e.textContent) === name);
    const picker = () => find((e) => e.type === "file");

    await open();
    const add = byLabel("Add files");
    let picked = 0;
    picker().click = () => picked++;
    assertEqual(focused() === add, true, "opens on Add files");

    // the A that opened it, still held
    poll(A);
    poll();
    assertEqual(status(), "", "not pressed by the press that opened it");

    await tap(A);
    assertEqual(picked, 0, "a pad can't open a file picker");
    assertEqual(
      status().includes("press Enter on a keyboard"),
      true,
      "says so",
    );

    await tap(UP);
    assertEqual(focused().textContent, "Close", "the head's button");
    await tap(DOWN);
    await tap(DOWN);
    assertEqual(focused().tagName, "SUMMARY", "past the hidden Cancel");
    find((e) => e.className === "ui-help").open = true; // as a click does
    await tap(DOWN);
    assertEqual(focused().type, "text", "the folder name");
    await tap(A);
    assertEqual(status().includes("with a keyboard"), true, "to be typed");

    byLabel("Remove a.dem").focus();
    await tap(A);
    assertEqual(status(), "Removed a.dem.", "A presses");
    assertEqual(text().includes("|a.dem|"), false, "gone");
    assertEqual(focused().id, "ud-demos", "on the heading");
    await tap(DOWN);
    assertEqual(
      focused().attributes["aria-label"],
      "Export config.cfg",
      "on from the heading, not from the top",
    );

    poll(B);
    assertEqual(padNav.take !== null, true, "not while B is held");
    poll();
    assertEqual(padNav.take, null, "B closes it, and the game has the pad");
    assertEqual(text().includes("Game data"), false, "off the page");
  });
});

Deno.test("the browser closes the Game data panel, but a dismissed file picker doesn't", async () => {
  await withPanel({}, async ({ find, open }) => {
    await open();
    const panel = find((e) => e.className === "ui ud-panel");
    const cancel = (target) =>
      panel.fire("cancel", { target, preventDefault() {} });
    cancel(find((e) => e.type === "file"));
    assertEqual(panel.parent !== null, true, "the picker's cancel, bubbling");
    cancel(panel);
    assertEqual(panel.parent, null, "its own, as Android's Back sends");
  });
});

Deno.test("the Game data panel says when it can't read what is stored", async () => {
  const unread = "Could not read the stored files.";
  const files = { "demos/a.dem": new Blob(["demo"]) };
  await withPanel(files, async ({ broken, open, status, text }) => {
    broken.list = () => true;
    await open();
    assertEqual(status(), unread, "on opening");
    assertEqual(text().includes("None yet. Record"), false, "not empty");
  });
  await withPanel(files, async ({ broken, open, press, status }) => {
    await open();
    broken.remove = () => true;
    broken.list = () => true;
    await press("Remove a.dem");
    assertEqual(
      status(),
      "Could not remove a.dem.\n" + unread,
      "both are said",
    );
  });
});

Deno.test("a .sav file is stored compressed in a slot, and Export gives it back", async () => {
  const text = "5\nkills\n100\n" + "{\n}\n".repeat(100);
  const createObjectURL = URL.createObjectURL;
  let exported = new Blob([]);
  URL.createObjectURL = (blob) => {
    exported = blob;
    return "blob:test";
  };
  try {
    await udImport([new File([text], "s3.sav")]);
    const stored = storageGetSetting("quake_save_s3");
    assertEqual(saveDecode(stored), text, "the slot");
    assertEqual(stored.length < text.length, true, "compressed");
    await withPanel({}, async ({ open, press, status }) => {
      await open();
      await press("Export s3@id1.sav");
      assertEqual(status(), "s3@id1.sav downloaded", "the export");
      storageSetSetting("quake_save_s3", "5\nkills\n100\n");
      await press("Export s3@id1.sav");
      assertEqual(status(), "s3@id1.sav couldn't be read", "a damaged slot");
    });
    assertEqual(await exported.text(), text, "the exported file");
  } finally {
    URL.createObjectURL = createObjectURL;
    storageRemoveSetting("quake_save_s3");
  }
});

Deno.test("Remove deletes a save and what would load it again", async () => {
  const keys = ["quake_save_s0", "quake_save:hipnotic:s0"];
  const metas = [autosaveMetaKey("id1"), autosaveMetaKey("hipnotic")];
  const record = autosaveEncodeMeta(Date.now(), "start", "s0");
  for (const key of keys) storageSetSetting(key, "5\nkills\n100\n");
  for (const key of metas) storageSetSetting(key, record);
  // only the running game's (id1's) may be the last save, which autoload loads
  const forgotten = [];
  try {
    await withPanel({}, async ({ open, press, status, text }) => {
      await open();
      await press("Remove s0@hipnotic.sav");
      assertEqual(status(), "Removed s0@hipnotic.sav.", "removed");
      assertEqual(storageGetSetting(keys[1]), null, "its slot");
      assertEqual(storageGetSetting(metas[1]), null, "its record");
      assertEqual(text().includes("s0@hipnotic.sav|"), false, "not listed");
      assertEqual(storageGetSetting(metas[0]), record, "id1's record");
      assertEqual(forgotten.join(), "", "another game's slot of that name");

      // storage that keeps what it is told to remove
      storageRegisterSettings({
        get: (key) => localStorage.getItem(key),
        set: (key, value) => localStorage.setItem(key, value),
        remove: () => {},
        keys: () =>
          Array.from(
            { length: localStorage.length },
            (_, i) => localStorage.key(i),
          ),
      });
      await press("Remove s0@id1.sav");
      assertEqual(status(), "Could not remove s0@id1.sav.", "refused");
      assertEqual(storageGetSetting(metas[0]), record, "still offered");
      assertEqual(forgotten.join(), "", "still the last save");
      storageRegisterSettings(null);

      await press("Remove s0@id1.sav");
      assertEqual(storageGetSetting(keys[0]), null, "the slot");
      assertEqual(storageGetSetting(metas[0]), null, "the record");
      assertEqual(forgotten.join(), "s0", "no last save");
    }, { invalidateSave: (slot) => forgotten.push(slot) });
  } finally {
    storageRegisterSettings(null);
    for (const key of [...keys, ...metas]) storageRemoveSetting(key);
  }
});

Deno.test("Export and import keep a save's game directory", async () => {
  const text = "5\nkills\n100\n";
  const createObjectURL = URL.createObjectURL;
  let exported = new Blob([]);
  URL.createObjectURL = (blob) => {
    exported = blob;
    return "blob:test";
  };
  try {
    // a mod's folder name says where a plain .sav goes
    const { lines } = await udImport(
      [new File([text], "s3.sav")],
      "Hipnotic",
    );
    assertEqual(lines[0], "s3.sav: saved to slot s3 of hipnotic", "the line");
    assertEqual(storageGetSetting("quake_save_s3"), null, "id1's slot");
    await withPanel({}, async ({ open, press }) => {
      await open();
      await press("Export s3@hipnotic.sav");
    });
    storageRemoveSetting("quake_save:hipnotic:s3");
    // the exported file goes back there from any game
    await udImport([new File([exported], "s3@hipnotic.sav")]);
    assertEqual(
      saveDecode(storageGetSetting("quake_save:hipnotic:s3")),
      text,
      "the slot",
    );
    assertEqual(storageGetSetting("quake_save_s3"), null, "id1's slot");
  } finally {
    URL.createObjectURL = createObjectURL;
    storageRemoveSetting("quake_save:hipnotic:s3");
  }
});

Deno.test("Play closes the panel and an open menu; Export config.cfg gives the saved config", async () => {
  const createObjectURL = URL.createObjectURL;
  let exported = new Blob([]);
  URL.createObjectURL = (blob) => {
    exported = blob;
    return "blob:test";
  };
  const files = { "demos/a.dem": new Blob(["demo"]) };
  try {
    for (const menu of [true, false]) {
      const run = [];
      await withPanel(files, async ({ open, press, status, text }) => {
        await open();
        await press("Export config.cfg");
        assertEqual(status(), "config.cfg downloaded", "the export");
        assertEqual(await exported.text(), "bind x y\n", "its text");
        await press("Play a.dem");
        assertEqual(text().includes("Game data"), false, "closed");
        assertEqual(
          run.join(""),
          (menu ? "togglemenu\n" : "") + 'playdemo "a.dem"\n',
          "the commands",
        );
      }, {
        addText: (line) => run.push(line),
        menuOpen: () => menu,
        saveConfig: () => "bind x y\n",
      });
    }
  } finally {
    URL.createObjectURL = createObjectURL;
  }
});
