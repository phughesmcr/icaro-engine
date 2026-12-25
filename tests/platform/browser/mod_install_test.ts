// src/platform/browser/mod_install.ts: where a zip's files go, what it
// refuses, and an install cut short, over an in-memory store and zips written
// by zip.js.

import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import * as zip from "@zip.js/zip.js";
import {
  MOD_MAX_FILES,
  type ModFile,
  modInstall,
  modLayout,
  modLooseKey,
  modOpenZip,
  modRemove,
  modStoredItems,
} from "../../../src/platform/browser/mod_install.ts";
import type { StorageStore } from "../../../src/platform/ports/storage_port.ts";

/** A layout as "dir: key key", the keys without static/ */
function layout(paths: string[], mod: string | null, archive = "My Zip.zip") {
  const { dir, keys } = modLayout(paths, mod, archive);
  return dir + ": " +
    [...keys.keys()].map((k) => k.replace(/^static\//, "")).sort().join(" ");
}

Deno.test("modLayout places maps, game directories and one wrapping folder", () => {
  for (
    const [paths, mod, want] of [
      [
        ["Foo.bsp", "foo.LIT", "foo.txt"],
        null,
        "null: maps/foo.bsp maps/foo.lit",
      ],
      [["maps/foo.bsp", "readme.txt"], null, "null: maps/foo.bsp"],
      [["id1/maps/foo.bsp"], null, "null: maps/foo.bsp"],
      [["foo.bsp"], "mymod", "mymod: mymod/maps/foo.bsp"],
      // more than maps would change the base game, so it gets a folder
      [
        ["foo.bsp", "sound/a.wav"],
        null,
        "my_zip: my_zip/maps/foo.bsp my_zip/sound/a.wav",
      ],
      [["id1/progs.dat"], null, "my_zip: my_zip/progs.dat"],
      [["pak0.pak", "a.txt"], null, "my_zip: my_zip/a.txt my_zip/pak0.pak"],
      [
        ["Alk1.2/pak0.pak", "Alk1.2/maps/a.bsp", "readme.txt"],
        null,
        "alk1.2: alk1.2/maps/a.bsp alk1.2/pak0.pak",
      ],
      [["foo/foo.bsp"], null, "foo: foo/maps/foo.bsp"],
      [["foo/progs.dat"], "bar", "bar: bar/progs.dat"],
      // a stray config beside the folder isn't a game directory
      [["run.cfg", "foo/progs.dat"], null, "foo: foo/progs.dat"],
      [["foo\\maps\\a.bsp"], null, "foo: foo/maps/a.bsp"],
      // what a Mac or Windows adds isn't a second folder
      [
        ["__MACOSX/foo/._a.bsp", "foo/.DS_Store", "foo/maps/a.bsp"],
        null,
        "foo: foo/maps/a.bsp",
      ],
      [["Bad !! name/progs.dat"], null, "bad_name: bad_name/progs.dat"],
    ] as [string[], string | null, string][]
  ) {
    assertEquals(layout(paths, mod), want, JSON.stringify(paths));
  }

  for (
    const [paths, message] of [
      [["readme.txt"], "no Quake map or mod"],
      [[], "no Quake map or mod"],
      [["a/progs.dat", "b/progs.dat"], "several mods (a, b)"],
      [["id1/PAK0.PAK", "id1/PAK1.PAK"], "without the zip"],
    ] as [string[], string][]
  ) {
    assertThrows(() => layout(paths, null), Error, message);
  }
  assertThrows(
    () => layout(["pak0.pak"], null, "id1.zip"),
    Error,
    "folder name",
  );
});

Deno.test("modLayout refuses a zip with an unsafe path", () => {
  for (
    const path of [
      "../maps/a.bsp",
      "maps/../../a.bsp",
      "maps\\..\\..\\a.bsp",
      "/maps/a.bsp",
      "\\maps\\a.bsp",
      "C:\\maps\\a.bsp",
      "c:maps/a.bsp",
      "maps/a\0.bsp",
    ]
  ) {
    assertThrows(
      () => modLayout(["maps/ok.bsp", path], null, "a.zip"),
      Error,
      "unsafe path",
      path,
    );
  }
  const long = modLayout(["maps/a.bsp", "maps/" + "é".repeat(60)], null, "a");
  assertEquals([long.keys.size, long.tooLong], [1, 1], "too long to store");
});

Deno.test("modLooseKey places a loose file by its name", () => {
  assertEquals(modLooseKey("A.bsp", null), "static/maps/a.bsp");
  assertEquals(modLooseKey("a.lit", "foo"), "static/foo/maps/a.lit");
  assertEquals(modLooseKey("progs.dat", "foo"), "static/foo/progs.dat");
  assertEquals(modLooseKey("progs.dat", null), null, "a mod needs its name");
  assertEquals(modLooseKey("a.wav", "foo"), null, "no telling which folder");
});

function memoryStore(keys: string[] = []) {
  const map = new Map(keys.map((k) => [k, new Blob(["old"])]));
  // called before each put: throw to fail it
  const hooks = { put: (_key: string) => {} };
  const store: StorageStore = {
    kind: "memory",
    list: () =>
      Promise.resolve([...map].map(([key, b]) => ({ key, size: b.size }))),
    get: (key) => Promise.resolve(map.get(key) ?? null),
    put: async (key, blob) => {
      hooks.put(key);
      map.set(key, blob);
      await Promise.resolve();
    },
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
  /** every key and its text, as "key=text" */
  const dump = async () =>
    (await Promise.all(
      [...map].map(async ([k, b]) => k + "=" + await b.text()),
    )).sort().join(" ");
  return { store, hooks, map, dump };
}

const part = (key: string, text = "new"): ModFile => ({
  key,
  size: text.length,
  read: () => Promise.resolve(new Blob([text])),
});

async function makeZip(
  entries: Record<string, string>,
  options = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter(), options);
  for (const [name, text] of Object.entries(entries)) {
    await (writer.add(name, new zip.TextReader(text)) as Promise<unknown>);
  }
  return await writer.close() as Uint8Array<ArrayBuffer>;
}

Deno.test("modOpenZip and modInstall unpack a zip into the store", async () => {
  const bytes = await makeZip({
    "foo/maps/a.bsp": "a map".repeat(100),
    "foo/progs.dat": "progs",
  });
  const { store, dump, map } = memoryStore(["static/foo/progs.dat", "demos/x"]);
  const opened = await modOpenZip(new Blob([bytes]), null, "x.zip");
  const progress: number[] = [];
  await modInstall(store, opened.files, {
    onProgress: (done, total) => progress.push(done / total),
  });
  await opened.close();
  assertEquals(opened.dir, "foo");
  assertEquals(
    await dump(),
    "demos/x=old static/foo/maps/a.bsp=" + "a map".repeat(100) +
      " static/foo/progs.dat=progs",
  );
  assertEquals(progress.at(-1), 1);

  await modRemove(store, ["static/foo/maps/a.bsp", "static/foo/progs.dat"]);
  assertEquals([...map.keys()], ["demos/x"]);
});

Deno.test("modOpenZip refuses a zip that is damaged, too big or locked", async () => {
  const open = (bytes: Uint8Array<ArrayBuffer>) =>
    modOpenZip(new Blob([bytes]), null, "x.zip");
  const text = "x".repeat(5000);
  const bytes = await makeZip({ "maps/a.bsp": text });

  // a zip whose directory lists its file count times, saying it unpacks to size
  const forge = (count: number, size: number) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    let at = 0;
    while (view.getUint32(at, true) !== 0x02014b50) at++; // the file's record
    const end = bytes.length - 22; // the end of directory record
    const record = bytes.slice(at, end);
    new DataView(record.buffer).setUint32(24, size, true);
    const out = new Uint8Array(at + record.length * count + 22);
    out.set(bytes.subarray(0, at));
    for (let i = 0; i < count; i++) out.set(record, at + i * record.length);
    out.set(bytes.subarray(end), out.length - 22);
    const tail = new DataView(out.buffer, out.length - 22);
    tail.setUint16(8, count, true);
    tail.setUint16(10, count, true);
    tail.setUint32(12, record.length * count, true);
    return out;
  };
  const { store, map } = memoryStore();
  await modInstall(store, (await open(forge(1, text.length))).files);
  assertEquals(await map.get("static/maps/a.bsp")?.text(), text, "unchanged");

  map.clear();
  const lying = await open(forge(1, 10));
  await assertRejects(() => modInstall(store, lying.files), Error, "size");
  assertEquals(map.size, 0, "nothing is kept");

  await assertRejects(
    () => open(forge(MOD_MAX_FILES + 1, 1)),
    Error,
    "more than " + MOD_MAX_FILES,
  );
  await assertRejects(() => open(new TextEncoder().encode("not a zip")));
  const locked = await makeZip({ "maps/a.bsp": text }, {
    password: "p",
    zipCrypto: true,
  });
  await assertRejects(() => open(locked), Error, "password");
});

Deno.test("modInstall leaves the store as it was when it fails or is cancelled", async () => {
  const before = "static/foo/pak0.pak=old";
  const files = ["pak0.pak", "a", "b"].map((f) => part("static/foo/" + f));

  const full = memoryStore(["static/foo/pak0.pak"]);
  full.hooks.put = (key) => {
    if (key.endsWith("/b")) throw new Error("full");
  };
  await assertRejects(() => modInstall(full.store, files), Error, "full");
  assertEquals(await full.dump(), before);

  const stopped = memoryStore(["static/foo/pak0.pak"]);
  const controller = new AbortController();
  await assertRejects(
    () =>
      modInstall(stopped.store, files, {
        signal: controller.signal,
        onProgress: (done) => {
          if (done >= 6) controller.abort();
        },
      }),
    DOMException,
  );
  assertEquals(await stopped.dump(), before);
});

Deno.test("a failed removal fails only what isn't finished", async () => {
  const files = ["pak0.pak", "a"].map((f) => part("static/foo/" + f));
  const { store, map } = memoryStore(["static/foo/a"]);
  const stuck: StorageStore = {
    ...store,
    remove: (key) =>
      key === "install/record.json" ?
        Promise.reject(new Error("held")) :
        store.remove(key),
  };
  // the record stays, but every file is in place
  await modInstall(stuck, files);
  assertEquals(await map.get("static/foo/a")!.text(), "new");
  await modRemove(stuck, ["static/foo/a"]);
  assertEquals(map.has("static/foo/a"), false);

  // a staged copy that stays fails the install, and nothing newer is written
  // for the next settle to put it over
  const staged: StorageStore = {
    ...store,
    remove: (key) =>
      key.startsWith("install/files/") ?
        Promise.reject(new Error("held")) :
        store.remove(key),
  };
  await assertRejects(() => modInstall(staged, files), Error, "held");
  await assertRejects(
    () => modInstall(staged, [part("static/foo/pak0.pak", "newer")]),
    Error,
    "held",
  );
  await modStoredItems(store);
  await modInstall(store, [part("static/foo/pak0.pak", "newer")]);
  await modStoredItems(store);
  assertEquals(await map.get("static/foo/pak0.pak")!.text(), "newer");

  // a file that stays fails the removal, which is finished later
  const held: StorageStore = {
    ...store,
    remove: () => Promise.reject(new Error("held")),
  };
  await assertRejects(
    () => modRemove(held, ["static/foo/pak0.pak"]),
    Error,
    "held",
  );
  const listed = (await modStoredItems(held)).map((i) => i.key);
  assertEquals(listed, ["static/foo/a"]);
  await modStoredItems(store);
  assertEquals(map.has("static/foo/pak0.pak"), false);
});

Deno.test("modStoredItems settles an install a closed tab left", async () => {
  // Runs an install in which the tab closes before the nth store operation,
  // then opens the store again: all of the files are there, or none
  const files = ["pak0.pak", "a", "b"].map((f) => part("static/foo/" + f));
  const before = "static/foo/a=old";
  const after = "static/foo/a=new static/foo/b=new static/foo/pak0.pak=new";
  const seen = new Set<string>();
  for (let n = 0; n < 20; n++) {
    const { store, dump } = memoryStore(["static/foo/a"]);
    let left = n;
    const gone = () => {
      if (left-- <= 0) throw new Error("closed");
    };
    const dying: StorageStore = {
      ...store,
      put: (key, blob) => (gone(), store.put(key, blob)),
      remove: (key) => (gone(), store.remove(key)),
    };
    await modInstall(dying, files).catch(() => {});

    // while it can't be settled, what is there isn't offered
    const listed = (await modStoredItems(dying)).map((i) => i.key).sort();
    if (listed.includes("static/foo/b") === false) {
      assertEquals(listed, ["static/foo/a"], "closed before operation " + n);
    }
    await modStoredItems(store);
    const left2 = await dump();
    assertEquals([before, after].includes(left2), true, n + ": " + left2);
    seen.add(left2);
  }
  assertEquals(seen.size, 2, "closed both before and after the last write");
});

Deno.test("modStoredItems undoes what it can of a damaged record", async () => {
  for (
    const [record, want] of [
      ["null", ["static/foo/a", "static/foo/b"]],
      ["[]", ["static/foo/a", "static/foo/b"]],
      ["{}", ["static/foo/a", "static/foo/b"]],
      ['{"complete":true}', ["static/foo/a", "static/foo/b"]],
      [
        '{"complete":false,"added":["static/foo/b",7],"replaced":5}',
        ["static/foo/a"],
      ],
    ] as const
  ) {
    const { store, map } = memoryStore(["static/foo/a", "static/foo/b"]);
    map.set("install/record.json", new Blob([record]));
    const listed = (await modStoredItems(store)).map((i) => i.key);
    assertEquals(listed, [...want], record);
    assertEquals(map.has("install/record.json"), false, record + " removed");
  }
});

Deno.test("modStoredItems leaves out an install another tab is writing", async () => {
  const { store } = memoryStore(["static/foo/a"]);
  let during: string[] = [];
  await modInstall(store, [
    part("static/foo/b"),
    {
      ...part("static/foo/c"),
      read: async () => {
        during = (await modStoredItems(store)).map((i) => i.key);
        return new Blob(["new"]);
      },
    },
  ]);
  assertEquals(during, ["static/foo/a"], "not offered yet");
  assertEquals(
    (await modStoredItems(store)).map((i) => i.key).sort(),
    ["static/foo/a", "static/foo/b", "static/foo/c"],
    "nor undone",
  );
});
