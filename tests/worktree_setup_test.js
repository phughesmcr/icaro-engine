import { selectLinkEntries } from "../tools/worktree_setup.js";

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
