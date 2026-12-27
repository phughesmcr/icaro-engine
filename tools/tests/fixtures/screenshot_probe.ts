// Run by tools/tests/dev_browser_test.ts, under deno run -A: agent-mcp's dev
// screenshot on a browser session, over the real protocol. Prints JSON: { skip }
// when there is no Chromium, else a ScreenshotProbe: each call's answer, with
// again for a file name that is there and bad for a scale out of range, and
// whether the file was written.

import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import {
  mcp_client,
  type ToolArguments,
} from "../../../tests/support/agent_mcp_client.ts";
import * as dev from "../../../apps/headless/mcp/dev_tools.ts";

/** One screenshot call's answer */
export interface Shot {
  isError: boolean;
  kinds: string[];
  text: string;
  /** the image's size from its own bytes, null with no PNG in the answer */
  image: { magic: boolean; width: number; height: number } | null;
  /** absent when the call failed */
  data?: ShotFacts;
}

/** The structured output's facts of the picture (mcp/results.ts) */
interface ShotFacts {
  width: number;
  height: number;
  luminance: number;
  path?: string;
}

/** What the probe prints, but for { skip } */
export type ScreenshotProbe =
  & Record<"default" | "full" | "small" | "file" | "again" | "bad", Shot>
  & { written: boolean };

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const file = "screenshot_probe_" + Deno.pid + ".png";
const path = new URL("../../dev/out/" + file, import.meta.url);

// width and height of a base64 PNG: its IHDR
function png_size(b64: string): Shot["image"] {
  const b = Uint8Array.from(atob(b64.slice(0, 48)), (c) => c.charCodeAt(0));
  const v = new DataView(b.buffer);
  return {
    magic: b[1] === 0x50,
    width: v.getUint32(16),
    height: v.getUint32(20),
  };
}

const c = await mcp_client({ profile: "dev", dev });
async function probe(): Promise<ScreenshotProbe> {
  const session = await c.open({ backend: "browser", base: "icaro" });
  await c.call("start", { session });
  const shot = async (args: ToolArguments): Promise<Shot> => {
    const r = await c.raw<ShotFacts>("screenshot", { session, ...args });
    const image = r.content.at(1);
    return {
      isError: r.isError === true,
      kinds: r.content.map((p) => p.type),
      text: r.content[0].text,
      image: image?.mimeType === "image/png" && image.data !== undefined ?
        png_size(image.data) :
        null,
      data: r.structuredContent,
    };
  };
  // in this order: again is refused as file wrote its picture
  return {
    default: await shot({}),
    full: await shot({ scale: 1 }),
    small: await shot({ scale: 0.25 }),
    file: await shot({ file, scale: 0.25 }),
    written: existsSync(path),
    again: await shot({ file }),
    bad: await shot({ scale: 0 }),
  };
}

try {
  console.log(JSON.stringify(await probe()));
} finally {
  await c.close();
  rmSync(path, { force: true });
}
