import {
  modulesMatchLock,
  selectLinkEntries,
} from "../tools/worktree_setup.js";

Deno.test("worktree setup links top-level static entries and server certificates", () => {
  const got = selectLinkEntries([
    "static/librequake/",
    "static/id1/",
    "static/PAK1.PAK",
    "static/quoth.zip",
    "static/id1/maps/",
    "server/cert.pem",
    "server/key.pem",
    "server/room.log",
    "server/data/",
    "tools/browser/out/",
    "",
  ]);
  const want = [
    "static/librequake",
    "static/id1",
    "static/PAK1.PAK",
    "static/quoth.zip",
    "server/cert.pem",
    "server/key.pem",
  ];
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`got ${JSON.stringify(got)}`);
  }
});

Deno.test("worktree setup reuses node_modules only when it matches the lock file", () => {
  const lock = JSON.stringify({
    packages: {
      "": { name: "icaro" },
      "node_modules/vite": { version: "8.4.0" },
      "node_modules/playwright": { version: "1.65.1" },
      "node_modules/fsevents": { version: "2.3.3", optional: true },
    },
  });
  const installed = (packages) => JSON.stringify({ packages });
  const cases = [
    [
      "all there, optional one skipped",
      installed({
        "node_modules/vite": { version: "8.4.0" },
        "node_modules/playwright": { version: "1.65.1" },
      }),
      true,
    ],
    [
      "a package added to the lock since the install",
      installed({ "node_modules/vite": { version: "8.4.0" } }),
      false,
    ],
    [
      "a different version",
      installed({
        "node_modules/vite": { version: "8.3.0" },
        "node_modules/playwright": { version: "1.65.1" },
      }),
      false,
    ],
    ["never installed", null, false],
  ];
  for (const [name, have, want] of cases) {
    if (modulesMatchLock(lock, have) !== want) {
      throw new Error(`${name}: expected ${want}`);
    }
  }
  if (modulesMatchLock(null, installed({})) !== false) {
    throw new Error("no lock file: expected false");
  }
});
