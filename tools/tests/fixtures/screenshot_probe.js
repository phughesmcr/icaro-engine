// Run by tools/tests/dev_browser_test.js, under deno run -A: agent-mcp's dev
// screenshot on a browser session, over the real protocol. Prints JSON: { skip }
// when there is no Chromium, else { text, scales, written, refused }: the
// answers' text and image sizes (PNG width and height from the image's own
// bytes), what a file name made, and the errors for a name that is there, a
// scale out of range and a scale over the byte cap.

import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { mcp_client } from "../../../tests/support/agent_mcp_client.ts";
import * as dev from "../../../apps/headless/mcp/dev_tools.ts";

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const file = "screenshot_probe_" + Deno.pid + ".png";
const path = new URL("../../dev/out/" + file, import.meta.url);

// width and height of a base64 PNG: its IHDR
function png_size(b64) {
  const b = Uint8Array.from(atob(b64.slice(0, 48)), (c) => c.charCodeAt(0));
  const v = new DataView(b.buffer);
  return {
    magic: b[1] === 0x50,
    width: v.getUint32(16),
    height: v.getUint32(20),
  };
}

const c = await mcp_client({ profile: "dev", dev });
const out = {};
try {
  const session = await c.open({ backend: "browser", base: "icaro" });
  await c.call("start", { session });
  const shot = async (args) => {
    const r = await c.raw("screenshot", { session, ...args });
    return {
      isError: r.isError === true,
      kinds: r.content.map((p) => p.type),
      text: r.content[0].text,
      image: r.content[1]?.mimeType === "image/png" ?
        png_size(r.content[1].data) :
        null,
      data: r.structuredContent,
    };
  };
  out.default = await shot({});
  out.full = await shot({ scale: 1 });
  out.small = await shot({ scale: 0.25 });
  out.file = await shot({ file, scale: 0.25 });
  out.written = existsSync(path);
  out.again = await shot({ file });
  out.bad = await shot({ scale: 0 });
} finally {
  await c.close();
  rmSync(path, { force: true });
}
console.log(JSON.stringify(out));
