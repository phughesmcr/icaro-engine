import { selectLinkEntries } from "../worktree_setup.js";

Deno.test("worktree setup links server certificates, not game data", () => {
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
  const want = ["server/cert.pem", "server/key.pem"];
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`got ${JSON.stringify(got)}`);
  }
});

Deno.test("worktree setup installs node_modules with deno, not npm", async () => {
  const src = await Deno.readTextFile(
    new URL("../worktree_setup.js", import.meta.url),
  );
  if (src.includes("deno install") === false) {
    throw new Error("expected deno install");
  }
  if (src.includes("npm ci") === true) {
    throw new Error("npm ci must not come back");
  }
});
