import { selectLinkEntries } from "../worktree_setup.js";

Deno.test("worktree setup links server certificates, not game data", () => {
  const got = selectLinkEntries([
    "static/librequake/",
    "static/id1/",
    "static/PAK1.PAK",
    "static/quoth.zip",
    "static/id1/maps/",
    "apps/room-server/cert.pem",
    "apps/room-server/key.pem",
    "apps/room-server/room.log",
    "apps/room-server/data/",
    "tools/browser/out/",
    "",
  ]);
  const want = ["apps/room-server/cert.pem", "apps/room-server/key.pem"];
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`got ${JSON.stringify(got)}`);
  }
});
