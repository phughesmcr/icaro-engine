// Run by tools/tests/dev_browser_test.ts, under deno run -A: whether a
// Chromium page, and a Worker it starts, can reach a host off this machine by
// HTTP and WebSocket, without and with a dev session's block
// (browser_backend.ts Dev_OffLoopbackProxy and Dev_BlockOffLoopback). The outside host is a name
// Chromium resolves to a server here, so nothing leaves the machine and the
// run without the block proves that the name would be reached. Prints JSON:
// { skip } when there is no Chromium, else { open, blocked }, each with what
// the page and a Worker reached outside and on loopback.

import { existsSync } from "node:fs";
import { chromium } from "playwright";
import {
  Dev_BlockOffLoopback,
  Dev_OffLoopbackProxy,
} from "../../dev/browser_backend.ts";

interface Urls {
  http: string;
  ws: string;
}

/** What a fetch and a WebSocket got: "reached", or how each failed */
interface Reached {
  fetched: string;
  socket: string;
}

/** What the page and its Worker reached on each host */
type Reaches = Record<
  "outside" | "loopback",
  { page: Reached; worker: Reached }
>;

/** What the probe prints, but for { skip }: without the block and with it */
export type LoopbackBlockProbe = Record<"open" | "blocked", Reaches>;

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
const reach = async (urls: Urls): Promise<Reached> => {
  const fetched = await fetch(urls.http).then(
    (r) => r.text(),
    (err: Error) => "failed: " + err.name,
  );
  const socket = await new Promise<string>((done) => {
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
  channel: "chromium", // as tools/browser/lib.ts launches it
  args: ["--host-resolver-rules=MAP " + OUTSIDE + " 127.0.0.1"],
});
// What the page and a Worker reach, without the block or with it
async function reaches(blocked: boolean): Promise<Reaches> {
  const context = await browser.newContext(
    blocked === true ? { proxy: Dev_OffLoopbackProxy() } : {},
  );
  if (blocked === true) await Dev_BlockOffLoopback(context);
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:" + port + "/");
  const urls = (host: string): Urls => ({
    http: "http://" + host + ":" + port + "/data",
    ws: "ws://" + host + ":" + port + "/ws",
  });
  const run = (host: string) =>
    page.evaluate(
      async ({ source, urls }) => {
        const reach: (urls: Urls) => Promise<Reached> = (0, eval)(
          "(" + source + ")",
        );
        const blob = new Blob(
          [
            "onmessage = async (e) => postMessage(await (" + source +
            ")(e.data));",
          ],
          { type: "text/javascript" },
        );
        const worker = new Worker(URL.createObjectURL(blob));
        const in_worker = await new Promise<Reached>((done) => {
          worker.onmessage = (e) => done(e.data);
          worker.postMessage(urls);
        });
        worker.terminate();
        return { page: await reach(urls), worker: in_worker };
      },
      { source: String(reach), urls: urls(host) },
    );
  const result = {
    outside: await run(OUTSIDE),
    loopback: await run("127.0.0.1"),
  };
  await context.close();
  return result;
}

try {
  const result: LoopbackBlockProbe = {
    open: await reaches(false),
    blocked: await reaches(true),
  };
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await server.shutdown();
}
// the refusing proxy listens until the process ends
Deno.exit(0);
