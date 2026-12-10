// Fast Play (docs/design/intro-design-2026-12.md, "Making Play fast"): Icaro's
// base pak fetched whole so it can come compressed, progress that follows a
// compressed download, and the launcher's prefetch handed to the loaders
// (src/platform/pak_prefetch.ts). The browser's fetch is stood in for: it has
// already decoded a compressed body, and keeps the response's headers. When the
// launcher prefetches is in tests/platform/browser/intro_test.js.

import { assertJson } from "../support/assert.js";
import { com_args_state } from "../../src/core/common/com_args_state.ts";
import {
  COM_AddEnginePak,
  COM_ENGINE_PAK_URL,
  COM_FetchPak,
  COM_FindFile,
  COM_IsBasePakURL,
} from "../../src/core/pak/pak.ts";
import { URLCfg_BaseDirs } from "../../src/platform/browser/url_config.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  Pak_ForgetPrefetched,
  Pak_OnPrefetched,
  Pak_Prefetch,
  Pak_TakePrefetched,
} from "../../src/platform/pak_prefetch.ts";
import { BASE_PAK_PATH } from "../../base/gen/build.js";
import { ENGINE_PAK_PATH } from "../../base/gen/engine_pak.js";
import { Pak_Write } from "../../tools/formats/pak.js";
import { Products_Set } from "../../src/platform/ports/products_port.ts";
import { quakeProducts } from "../../src/games/quake/products.ts";

Products_Set(quakeProducts);

// absolute, so the loaders take the browser's path under Deno
const BASE_URL = "https://icaro.test/" + PAK_BASE_URL;

// a pak with one file big enough to arrive in several chunks
const PAK = Pak_Write([
  { name: "icaro/prefetch-test.txt", data: new Uint8Array(4000).fill(65) },
]);

// A 200 whose body arrives in chunks of 1000 bytes. wire is what the headers
// say about the transfer.
function chunked(bytes, wire) {
  let at = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at += 1000));
    },
  });
  return new Response(body, { status: 200, headers: wire });
}

const TRANSFERS = {
  uncompressed: { "content-length": String(PAK.length) },
  "gzip, compressed size as Content-Length": {
    "content-encoding": "gzip",
    "content-length": "300",
  },
  "gzip, no Content-Length": { "content-encoding": "gzip" },
  "no headers at all": {},
};

// Runs fn with fetch answering answer(url) and recording each request
async function withFetch(answer, fn) {
  const saved = globalThis.fetch;
  const modified = com_args_state.com_modified;
  const log = [];
  globalThis.fetch = (url, init) => {
    log.push({ url, range: init?.headers?.Range ?? null });
    return Promise.resolve().then(() => answer(url, log.length));
  };
  Pak_ForgetPrefetched();
  try {
    await fn(log);
  } finally {
    globalThis.fetch = saved;
    com_args_state.com_modified = modified;
    Pak_ForgetPrefetched();
  }
}

function assertProgress(seen, message) {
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
    URLCfg_BaseDirs("icaro").id1dir + "/pak0.pak",
    "the base's pak0",
  );
  assertJson(PAK_BASE_URL, "static/" + BASE_PAK_PATH, "built base pak");
  assertJson(PAK_ENGINE_URL, "static/" + ENGINE_PAK_PATH, "engine pak");
  assertJson(COM_ENGINE_PAK_URL, PAK_ENGINE_URL, "mounted engine pak");
});

// the browser passes a relative URL, which COM_FetchPak under Deno reads from
// disk, so the choice of request is checked by itself
Deno.test("COM_IsBasePakURL: the base pak, relative or absolute, only", () => {
  assertJson(COM_IsBasePakURL(PAK_BASE_URL), true, "relative");
  assertJson(COM_IsBasePakURL(BASE_URL), true, "absolute");
  assertJson(COM_IsBasePakURL("static/pak0.pak"), false, "id1's");
  assertJson(COM_IsBasePakURL("x" + PAK_BASE_URL), false, "another folder");
});

for (const [name, wire] of Object.entries(TRANSFERS)) {
  Deno.test(
    "COM_FetchPak: the base pak is one request without Range: " + name,
    async () => {
      await withFetch(() => chunked(PAK, wire), async (log) => {
        const seen = [];
        const pack = await COM_FetchPak(
          BASE_URL,
          "pak0.pak",
          (v) => seen.push(v),
          true,
        );
        assertJson(pack.files.length, 1, "loaded");
        assertJson(log, [{ url: BASE_URL, range: null }], "requests");
        assertProgress(seen, name);
      });
    },
  );
}

Deno.test("COM_FetchPak: any other pak is still asked its size first", async () => {
  await withFetch(() => chunked(PAK, {}), async (log) => {
    await COM_FetchPak("https://icaro.test/static/pak0.pak", "pak0.pak");
    assertJson(log[0].range, "bytes=0-11", "ranged first request");
  });
});

Deno.test("COM_FetchPak takes the launcher's download, even half done", async () => {
  let release;
  const gate = new Promise((resolve) => release = resolve);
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
    Pak_Prefetch(BASE_URL);
    Pak_Prefetch(BASE_URL); // once
    await new Promise((resolve) => setTimeout(resolve, 10));
    const seen = [];
    const loading = COM_FetchPak(
      BASE_URL,
      "pak0.pak",
      (v) => seen.push(v),
      true,
    );
    assertJson(seen, [2000 / PAK.length], "joins where the download is");
    release();
    assertJson((await loading).files.length, 1, "loaded");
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
        Pak_Prefetch(BASE_URL);
        const pack = await COM_FetchPak(
          BASE_URL,
          "pak0.pak",
          undefined,
          true,
        );
        assertJson(pack.files.length, 1, name + ": loaded");
        assertJson(log.length, 2, name + ": asked twice");
      },
    );
  }
});

Deno.test("COM_AddEnginePak takes the launcher's download", async () => {
  const url = "https://icaro.test/" + PAK_ENGINE_URL;
  await withFetch(() => chunked(PAK, {}), async (log) => {
    Pak_Prefetch(url);
    assertJson(await COM_AddEnginePak(url), true, "mounted");
    assertJson(COM_FindFile("icaro/prefetch-test.txt") !== null, true, "file");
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
      Pak_Prefetch(BASE_URL);
      await Pak_TakePrefetched(BASE_URL);
      const named = [];
      Pak_OnPrefetched((url) => named.push(url));
      assertJson(named, [BASE_URL], "already arrived");
      Pak_Prefetch("https://icaro.test/missing");
      Pak_Prefetch(other);
      await Pak_TakePrefetched(other);
      await Pak_TakePrefetched("https://icaro.test/missing");
      assertJson(named, [BASE_URL, other], "later, and no failure");
    },
  );
});
