// Run by tools/tests/dev_browser_test.js, under deno run -A: whether a
// Chromium page, and a Worker it starts, can reach a host off this machine by
// HTTP and WebSocket, without and with a dev session's block
// (browser_backend.js Dev_OffLoopbackProxy and Dev_BlockOffLoopback). The outside host is a name
// Chromium resolves to a server here, so nothing leaves the machine and the
// run without the block proves that the name would be reached. Prints JSON:
// { skip } when there is no Chromium, else { open, blocked }, each with what
// the page and a Worker reached outside and on loopback.

import { existsSync } from "node:fs";
import { chromium } from "playwright";
import {
  Dev_BlockOffLoopback,
  Dev_OffLoopbackProxy,
} from "../../dev/browser_backend.js";

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const OUTSIDE = "outside.test";

const server = Deno.serve(
  { hostname: "127.0.0.1", port: 0, onListen() {} },
  (req) => {
    if (req.headers.get("upgrade") === "websocket") {
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => socket.send("reached");
      return response;
    }
    if (new URL(req.url).pathname === "/data") {
      return new Response("reached", {
        headers: { "access-control-allow-origin": "*" },
      });
    }
    return new Response("<!doctype html><title>probe</title>", {
      headers: { "content-type": "text/html" },
    });
  },
);
const port = server.addr.port;

// What a script reaches: a fetch's text and a WebSocket's first message, or
// how each failed. Run on the page and in a Worker.
const reach = async (urls) => {
  const fetched = await fetch(urls.http).then(
    (r) => r.text(),
    (err) => "failed: " + err.name,
  );
  const socket = await new Promise((done) => {
    const ws = new WebSocket(urls.ws);
    const timer = setTimeout(() => done("timeout"), 5000);
    ws.onmessage = (e) => {
      clearTimeout(timer);
      done(String(e.data));
      ws.close();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      done("failed");
    };
    ws.onclose = (e) => {
      clearTimeout(timer);
      done("closed " + e.code);
    };
  });
  return { fetched, socket };
};

const browser = await chromium.launch({
  channel: "chromium", // as tools/browser/lib.js launches it
  args: ["--host-resolver-rules=MAP " + OUTSIDE + " 127.0.0.1"],
});
const result = {};
try {
  for (const blocked of [false, true]) {
    const context = await browser.newContext(
      blocked === true ? { proxy: Dev_OffLoopbackProxy() } : {},
    );
    if (blocked === true) await Dev_BlockOffLoopback(context);
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:" + port + "/");
    const urls = (host) => ({
      http: "http://" + host + ":" + port + "/data",
      ws: "ws://" + host + ":" + port + "/ws",
    });
    const run = (host) =>
      page.evaluate(
        async ({ source, urls }) => {
          const reach = (0, eval)("(" + source + ")");
          const blob = new Blob(
            [
              "onmessage = async (e) => postMessage(await (" + source +
              ")(e.data));",
            ],
            { type: "text/javascript" },
          );
          const worker = new Worker(URL.createObjectURL(blob));
          const in_worker = await new Promise((done) => {
            worker.onmessage = (e) => done(e.data);
            worker.postMessage(urls);
          });
          worker.terminate();
          return { page: await reach(urls), worker: in_worker };
        },
        { source: String(reach), urls: urls(host) },
      );
    result[blocked === true ? "blocked" : "open"] = {
      outside: await run(OUTSIDE),
      loopback: await run("127.0.0.1"),
    };
    await context.close();
  }
} finally {
  await browser.close();
  await server.shutdown();
}
console.log(JSON.stringify(result));
// the refusing proxy listens until the process ends
Deno.exit(0);
