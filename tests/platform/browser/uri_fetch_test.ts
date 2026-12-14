// uri_fetch.ts: the browser's driver for the client program's HTTP requests.
// fetch is a fake; what is checked is the request's options (no credentials,
// no redirects, no referrer), the cut-off of a long reply and that a failure
// is a status of -1 and never a throw.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";

const { uriPort } = await import("../../../src/platform/ports/uri_port.ts");
await import("../../../src/platform/browser/uri_fetch.ts");
// The drivers this file loads, as a root's compose installs them
const { uriInstall } = await import("../../../src/platform/ports/uri_port.ts");
const { uriFetchDriver } = await import(
  "../../../src/platform/browser/uri_fetch.ts"
);
uriInstall(uriFetchDriver);

/** Runs fn with fetch replaced; returns the calls it saw */
async function withFetch(impl, fn) {
  const saved = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push({ url, init });
    return impl(url, init);
  };
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = saved;
  }
}

Deno.test("uri fetch: a request has no credentials, redirects or referrer", async () => {
  await withFetch(
    () => Promise.resolve(new Response("ok", { status: 200 })),
    async (calls) => {
      const r = await uriPort.request(
        "POST",
        "https://game.test/x",
        "text/plain",
        Uint8Array.from([104, 105]),
        1024,
      );
      assertEqual(r.status, 200);
      assertEqual(new TextDecoder().decode(r.body), "ok");
      const init = calls[0].init;
      assertEqual(calls[0].url, "https://game.test/x");
      assertEqual(init.method, "POST");
      assertEqual(init.credentials, "omit");
      assertEqual(init.redirect, "error");
      assertEqual(init.referrerPolicy, "no-referrer");
      assertEqual(init.headers["Content-Type"], "text/plain");
      assertEqual(Array.from(init.body).join(), "104,105");
    },
  );
});

Deno.test("uri fetch: a GET has no body and no content type", async () => {
  await withFetch(
    () => Promise.resolve(new Response("", { status: 404 })),
    async (calls) => {
      const r = await uriPort.request(
        "GET",
        "https://game.test/",
        "",
        null,
        10,
      );
      assertEqual(r.status, 404);
      assertEqual(calls[0].init.headers, undefined);
      assertEqual(calls[0].init.body, null);
    },
  );
});

Deno.test("uri fetch: a long reply is cut off at the limit", async () => {
  await withFetch(
    () => Promise.resolve(new Response("x".repeat(5000))),
    async () => {
      const r = await uriPort.request(
        "GET",
        "https://game.test/",
        "",
        null,
        1000,
      );
      assertEqual(r.status, 200);
      assertEqual(r.body.length, 1000);
    },
  );
});

Deno.test("uri fetch: a failure is -1, not an exception", async () => {
  await withFetch(
    () => Promise.reject(new TypeError("redirect")),
    async () => {
      const r = await uriPort.request(
        "GET",
        "https://game.test/",
        "",
        null,
        10,
      );
      assertEqual(r.status, -1);
      assertEqual(r.body, null);
    },
  );
});

Deno.test("uri fetch: with no page there is no origin", () => {
  assert(uriPort.origin() === null, "an origin without a location");
});
