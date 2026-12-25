// Fast Play: Icaro's
// base pak fetched whole so it can come compressed, progress that follows a
// compressed download, and the launcher's prefetch handed to the loaders
// (src/platform/pak_prefetch.ts). The browser's fetch is stood in for: it has
// already decoded a compressed body, and keeps the response's headers. When the
// launcher prefetches is in apps/web/tests/intro_test.js.

import { assertExists, assertJson } from "../support/assert.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import {
  COM_ENGINE_PAK_URL,
  comAddEnginePak,
  comAddPakSequence,
  comFetchedPaks,
  comFetchPak,
  comFindFile,
  comIsBasePakURL,
  comSetUserPaks,
} from "../../src/fs/game_files.ts";
import { LOOSE_LISTING_FILE } from "../../src/fs/pak_format.ts";
import { urlCfgBaseDirs } from "../../src/platform/browser/url_config.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  pakForgetPrefetched,
  pakHold,
  pakOnPrefetched,
  pakPrefetch,
  pakTakePrefetched,
} from "../../src/platform/pak_prefetch.ts";
import { BASE_PAK_PATH } from "../../content/base/gen/build.ts";
import { ENGINE_PAK_PATH } from "../../content/base/gen/engine_pak.ts";
import { Pak_Write } from "../../tools/formats/pak.js";
import { productsSet } from "../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../src/games/quake/products.ts";

productsSet(quakeProducts);

// absolute, so the loaders take the browser's path under Deno
const BASE_URL = "https://icaro.test/" + PAK_BASE_URL;

// a pak with one file big enough to arrive in several chunks
const PAK = Pak_Write([
  { name: "icaro/prefetch-test.txt", data: new Uint8Array(4000).fill(65) },
]);

// A 200 whose body arrives in chunks of 1000 bytes. wire is what the headers
// say about the transfer.
function chunked(bytes: Uint8Array<ArrayBuffer>, wire: HeadersInit) {
  let at = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at += 1000));
    },
  });
  return new Response(body, { status: 200, headers: wire });
}

const TRANSFERS: Record<string, Record<string, string>> = {
  uncompressed: { "content-length": String(PAK.length) },
  "gzip, compressed size as Content-Length": {
    "content-encoding": "gzip",
    "content-length": "300",
  },
  "gzip, no Content-Length": { "content-encoding": "gzip" },
  "no headers at all": {},
};

interface FetchRequest {
  url: string;
  range: string | null;
}

// Runs fn with fetch answering answer(url) and recording each request
async function withFetch(
  answer: (url: string, asked: number) => Response,
  fn: (log: FetchRequest[]) => Promise<void>,
) {
  const saved = globalThis.fetch;
  const modified = comArgsState.comModified;
  const log: FetchRequest[] = [];
  globalThis.fetch = (input, init) => {
    const url = String(input);
    log.push({ url, range: new Headers(init?.headers).get("Range") });
    return Promise.resolve().then(() => answer(url, log.length));
  };
  pakForgetPrefetched();
  try {
    await fn(log);
  } finally {
    globalThis.fetch = saved;
    comArgsState.comModified = modified;
    pakForgetPrefetched();
  }
}

function assertProgress(seen: number[], message: string) {
  assertJson(seen.at(-1), 1, message + ": ends at 1");
  assertJson(
    seen.indexOf(1),
    seen.length - 1,
    message + ": 1 only at the end",
  );
  assertJson(
    seen.every((v, i) => v > 0 && (i === 0 || v >= seen[i - 1])),
    true,
    message + ": rises " + seen,
  );
  // the pak arrives in 5 chunks: the bar moves with them
  assertJson(seen.length >= 5, true, message + ": follows " + seen);
  assertJson(seen[0] < 0.3, true, message + ": starts low " + seen);
}

Deno.test("Icaro's pak URLs are the ones the engine and the site use", () => {
  assertJson(
    PAK_BASE_URL,
    urlCfgBaseDirs("icaro").id1dir + "/pak0.pak",
    "the base's pak0",
  );
  assertJson(PAK_BASE_URL, "static/" + BASE_PAK_PATH, "built base pak");
  assertJson(PAK_ENGINE_URL, "static/" + ENGINE_PAK_PATH, "engine pak");
  assertJson(COM_ENGINE_PAK_URL, PAK_ENGINE_URL, "mounted engine pak");
});

// the browser passes a relative URL, which comFetchPak under Deno reads from
// disk, so the choice of request is checked by itself
Deno.test("COM_IsBasePakURL: the base pak, relative or absolute, only", () => {
  assertJson(comIsBasePakURL(PAK_BASE_URL), true, "relative");
  assertJson(comIsBasePakURL(BASE_URL), true, "absolute");
  assertJson(comIsBasePakURL("static/pak0.pak"), false, "id1's");
  assertJson(comIsBasePakURL("x" + PAK_BASE_URL), false, "another folder");
});

for (const [name, wire] of Object.entries(TRANSFERS)) {
  Deno.test(
    "COM_FetchPak: the base pak is one request without Range: " + name,
    async () => {
      await withFetch(() => chunked(PAK, wire), async (log) => {
        const seen: number[] = [];
        const pack = await comFetchPak(
          BASE_URL,
          "pak0.pak",
          (v) => seen.push(v),
          true,
        );
        assertJson(pack?.files.length, 1, "loaded");
        assertJson(log, [{ url: BASE_URL, range: null }], "requests");
        assertProgress(seen, name);
      });
    },
  );
}

Deno.test("COM_FetchPak: any other pak is still asked its size first", async () => {
  await withFetch(() => chunked(PAK, {}), async (log) => {
    await comFetchPak("https://icaro.test/static/pak0.pak", "pak0.pak");
    assertJson(log[0].range, "bytes=0-11", "ranged first request");
  });
});

Deno.test("COM_FetchPak takes the launcher's download, even half done", async () => {
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const answer = () => {
    let step = 0;
    const body = new ReadableStream({
      async pull(controller) {
        if (step === 0) controller.enqueue(PAK.slice(0, 2000));
        else {
          await gate;
          controller.enqueue(PAK.slice(2000));
          controller.close();
        }
        step++;
      },
    });
    return new Response(body, { headers: { "content-encoding": "gzip" } });
  };
  await withFetch(answer, async (log) => {
    pakPrefetch(BASE_URL);
    pakPrefetch(BASE_URL); // once
    await new Promise((resolve) => setTimeout(resolve, 10));
    const seen: number[] = [];
    const loading = comFetchPak(
      BASE_URL,
      "pak0.pak",
      (v) => seen.push(v),
      true,
    );
    assertJson(seen, [2000 / PAK.length], "joins where the download is");
    release();
    assertJson((await loading)?.files.length, 1, "loaded");
    assertJson(seen.at(-1), 1, "followed to the end");
    assertJson(log, [{ url: BASE_URL, range: null }], "one request");
  });
});

Deno.test("COM_FetchPak asks again when the prefetch failed", async () => {
  for (
    const [name, first] of Object.entries({
      offline: () => {
        throw new TypeError("Failed to fetch");
      },
      "404": () => new Response("missing", { status: 404 }),
      "a fallback page": () => new Response("<!DOCTYPE html><html></html>"),
    })
  ) {
    await withFetch(
      (_url, n) => n === 1 ? first() : chunked(PAK, {}),
      async (log) => {
        pakPrefetch(BASE_URL);
        const pack = await comFetchPak(
          BASE_URL,
          "pak0.pak",
          undefined,
          true,
        );
        assertJson(pack?.files.length, 1, name + ": loaded");
        assertJson(log.length, 2, name + ": asked twice");
      },
    );
  }
});

Deno.test("the base's mount asks for no pak1, and a server Worker's, given its bytes, for no pak", async () => {
  // at an address of its own: the mounts above are this file system's too
  const url = "https://icaro.test/own/" + PAK_BASE_URL;
  const answer = (asked: string) =>
    asked === url ? chunked(PAK, {}) : new Response("", { status: 404 });
  const listing = {
    url: url.replace("pak0.pak", LOOSE_LISTING_FILE),
    range: null,
  };
  await withFetch(answer, async (log) => {
    assertJson(await comAddPakSequence(url), 1, "the page's");
    assertJson(log, [listing, { url, range: null }], "the page's requests");
  });
  const paks = comFetchedPaks();
  const held = paks.get(url);
  assertExists(held, "held by the page");
  assertJson(held.byteLength, PAK.length, "held by the page");
  comSetUserPaks(new Map([[url.toLowerCase(), new Blob([PAK])]]));
  assertJson(comFetchedPaks().has(url), false, "the player's own go as Blobs");
  comSetUserPaks(new Map());
  await withFetch(answer, async (log) => {
    pakHold(url, held);
    assertJson(await comAddPakSequence(url), 1, "the Worker's");
    assertJson(
      log.filter((asked) => asked.url.endsWith(".pak")),
      [],
      "the Worker's requests",
    );
  });
});

Deno.test("COM_AddEnginePak takes the launcher's download", async () => {
  const url = "https://icaro.test/" + PAK_ENGINE_URL;
  await withFetch(() => chunked(PAK, {}), async (log) => {
    pakPrefetch(url);
    assertJson(await comAddEnginePak(url), true, "mounted");
    assertJson(comFindFile("icaro/prefetch-test.txt") !== null, true, "file");
    assertJson(log.length, 1, "one request");
  });
});

Deno.test("Pak_OnPrefetched names each pak that arrived, taken or not", async () => {
  const other = "https://icaro.test/" + PAK_ENGINE_URL;
  await withFetch(
    (url) =>
      url === "https://icaro.test/missing" ?
        new Response("missing", { status: 404 }) :
        chunked(PAK, {}),
    async () => {
      pakPrefetch(BASE_URL);
      await pakTakePrefetched(BASE_URL);
      const named: string[] = [];
      pakOnPrefetched((url) => named.push(url));
      assertJson(named, [BASE_URL], "already arrived");
      pakPrefetch("https://icaro.test/missing");
      pakPrefetch(other);
      await pakTakePrefetched(other);
      await pakTakePrefetched("https://icaro.test/missing");
      assertJson(named, [BASE_URL, other], "later, and no failure");
    },
  );
});
