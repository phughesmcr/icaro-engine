// What deno task lan serves to the network, and what it refuses
// (apps/lobby/lan.ts).

import { dirname, join } from "node:path";
import { assertEquals } from "@std/assert";
import { required } from "../../../tests/support/required.ts";
import { createLanHandler, lanHome, stunAnswer } from "../lan.ts";

const ORIGIN = "http://192.168.1.5:8137";
const LQ = "/static/librequake/id1/";

/** What icaro-files.json lists: each file's name and size */
interface FileListing {
  files: [name: string, size: number][];
}

Deno.test("LAN server: the client, LibreQuake and the lobby, and nothing else", async () => {
  const root = await Deno.makeTempDir();
  const put = async (path: string) => {
    await Deno.mkdir(dirname(join(root, path)), { recursive: true });
    await Deno.writeTextFile(join(root, path), path);
  };
  for (
    const path of [
      "secret.txt",
      "dist/index.html",
      "dist/_headers",
      "dist/static/icaro/icaro/pak0.pak",
      "data/id1/pak0.pak",
      "data/id1/maps/e1m1.bsp",
      "data/rerelease/id1/pak0.pak",
      "data/hipnotic/pak0.pak",
      "data/librequake/id1/pak0.pak",
      "data/librequake/id1/pak2.pak",
      "data/librequake/id1/maps/lqdm2.bsp",
      "data/librequake/id1/maps/e1m1.bsp",
      "data/librequake/id1/docs/COPYING",
    ]
  ) await put(path);
  // A link to id's data under LibreQuake's name
  await Deno.symlink(
    join(root, "data/id1/pak0.pak"),
    join(root, "data/librequake/id1/pak1.pak"),
  );

  const joined: string[] = [];
  const handler = createLanHandler({
    dist: join(root, "dist"),
    data: join(root, "data"),
    home: "/?base=librequake",
    lobby: (_request, ip) => {
      joined.push(ip);
      return new Response("lobby");
    },
  });
  const ask = (path: string, init?: RequestInit) =>
    handler(new Request(ORIGIN + path, init), "192.168.1.7");

  try {
    for (
      const [path, body] of [
        ["/?base=librequake", "dist/index.html"],
        ["/static/icaro/icaro/pak0.pak", "dist/static/icaro/icaro/pak0.pak"],
        [LQ + "pak0.pak", "data/librequake/id1/pak0.pak"],
        [LQ + "maps/lqdm2.bsp", "data/librequake/id1/maps/lqdm2.bsp"],
        [LQ + "docs/COPYING", "data/librequake/id1/docs/COPYING"],
      ]
    ) {
      const response = await ask(path);
      assertEquals([response.status, await response.text()], [200, body], path);
    }

    // Where every player gets the content the rooms run
    const bare = await ask("/");
    assertEquals(bare.headers.get("location"), ORIGIN + "/?base=librequake");

    const part = await ask(LQ + "pak0.pak", {
      headers: { range: "bytes=0-3" },
    });
    assertEquals([part.status, await part.text()], [206, "data"]);

    const listing: FileListing = await (await ask(LQ + "icaro-files.json"))
      .json();
    assertEquals(listing.files.map(([name]) => name).sort(), [
      "maps/lqdm2.bsp",
      "pak0.pak",
    ]);

    for (
      const path of [
        "/_headers",
        "/static/pak0.pak",
        "/static/id1/pak0.pak",
        "/static/maps/e1m1.bsp",
        "/static/rerelease/id1/pak0.pak",
        "/static/hipnotic/pak0.pak",
        LQ + "pak1.pak",
        LQ + "pak2.pak",
        LQ + "maps/e1m1.bsp",
        LQ + "docs/..%2f..%2f..%2fid1/pak0.pak",
        "/..%2fsecret.txt",
        "/%2e%2e/secret.txt",
        "/mp/lobby",
      ]
    ) {
      const response = await ask(path);
      await response.body?.cancel();
      assertEquals(response.status, 404, path);
    }

    const outside = new Request(ORIGIN + "/?base=librequake");
    assertEquals((await handler(outside, "203.0.113.5")).status, 403);

    // The lobby is for this server's own page, not another site's
    const upgrade = (origin: string) =>
      ask("/mp/lobby", {
        headers: { upgrade: "websocket", host: "192.168.1.5:8137", origin },
      });
    assertEquals((await upgrade("https://elsewhere.example")).status, 403);
    assertEquals(joined, []);
    assertEquals((await upgrade(ORIGIN)).status, 200);
    assertEquals(joined, ["192.168.1.7"]);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("LAN server: a bare visit goes to LibreQuake only on an engine build that has it", async () => {
  const root = await Deno.makeTempDir();
  const dist = join(root, "dist");
  const data = join(root, "data");
  await Deno.mkdir(dist);
  await Deno.mkdir(join(data, "librequake/id1"), { recursive: true });
  const page = (head: string) =>
    Deno.writeTextFile(join(dist, "index.html"), `<head>${head}</head>`);
  try {
    // A game's own build plays its game with no LibreQuake
    await page('<meta name="icaro-game" content="gatecrash">');
    assertEquals(await lanHome({ dist, data }), null);
    const handler = createLanHandler({
      dist,
      data,
      home: null,
      lobby: () => new Response("lobby"),
    });
    const bare = await handler(new Request(ORIGIN + "/"), "192.168.1.7");
    assertEquals(bare.status, 200);
    assertEquals(
      await bare.text(),
      await Deno.readTextFile(join(dist, "index.html")),
    );
    const lq = await handler(
      new Request(ORIGIN + LQ + "pak0.pak"),
      "192.168.1.7",
    );
    await lq.body?.cancel();
    assertEquals(lq.status, 404);

    await page("");
    assertEquals(await lanHome({ dist, data }), null);

    await Deno.writeTextFile(join(data, "librequake/id1/pak0.pak"), "pak");
    assertEquals(await lanHome({ dist, data }), "/?base=librequake");
    await page('<meta name="icaro-game" content="gatecrash">');
    assertEquals(await lanHome({ dist, data }), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("LAN server: STUN tells a browser its own address", () => {
  const request = new Uint8Array(20);
  request.set([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]);
  request.fill(7, 8);
  assertEquals(
    [...required(stunAnswer(request, "192.168.1.7", 32853))],
    [1, 1, 0, 12, 0x21, 0x12, 0xa4, 0x42]
      .concat(Array<number>(12).fill(7))
      .concat([0, 0x20, 0, 8, 0, 1, 0xa1, 0x47, 0xe1, 0xba, 0xa5, 0x45]),
  );
  assertEquals(
    stunAnswer(new TextEncoder().encode("hello"), "192.168.1.7", 1),
    null,
  );
  assertEquals(stunAnswer(request, "203.0.113.5", 1), null);
  assertEquals(stunAnswer(new Uint8Array(20), "192.168.1.7", 1), null);
});
