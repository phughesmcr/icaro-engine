// The manifest's images and index.html's iOS launch images exist, or are drawn
// by base/gen/launcher_art.js, and have the sizes declared for them.

import {
  LauncherArt_Build,
  LauncherArt_Paths,
  LauncherArt_Splashes,
} from "../../base/gen/launcher_art.js";
import { Base_ReadSources } from "../../base/gen/sources.js";
import { assert } from "../../tests/support/assert.js";
const root = new URL("../../", import.meta.url);
// what the site serves at its root: manifest and page paths are relative to it
const web = new URL("web/", root);

const sources = Base_ReadSources(new URL("base", root).pathname);
const generated = new Set(LauncherArt_Paths());

// width and height from a PNG's IHDR
async function pngSize(path) {
  const data = generated.has(path) ?
    LauncherArt_Build(path, sources) :
    await Deno.readFile(new URL(path, web));
  const view = new DataView(data.buffer);
  assert(view.getUint32(12) === 0x49484452, `${path}: no IHDR`);
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

// width and height from a JPEG's frame header (SOF0-SOF2)
async function jpegSize(path) {
  const data = await Deno.readFile(new URL(path, web));
  const view = new DataView(data.buffer);
  assert(view.getUint16(0) === 0xffd8, `${path}: not a JPEG`);
  for (let pos = 2; pos + 9 < data.length;) {
    const marker = view.getUint16(pos);
    if (marker >= 0xffc0 && marker <= 0xffc2) {
      return `${view.getUint16(pos + 7)}x${view.getUint16(pos + 5)}`;
    }
    pos += 2 + view.getUint16(pos + 2);
  }
  throw new Error(`${path}: no frame header`);
}

const SIZE_OF = { "image/png": pngSize, "image/jpeg": jpegSize };

const manifest = JSON.parse(
  await Deno.readTextFile(new URL("web/manifest.webmanifest", root)),
);
const html = await Deno.readTextFile(new URL("web/index.html", root));

Deno.test("every manifest image has the size it declares", async () => {
  const images = [...manifest.icons, ...manifest.screenshots]
    .filter((image) => image.type !== "image/svg+xml");
  assert(images.length > 0, "no images");
  for (const image of images) {
    const size = await SIZE_OF[image.type](image.src);
    assert(size === image.sizes, `${image.src} is ${size}, not ${image.sizes}`);
  }
});

Deno.test("the manifest has a wide and a narrow screenshot", () => {
  for (const factor of ["wide", "narrow"]) {
    const shot = manifest.screenshots.find((s) => s.form_factor === factor);
    assert(shot !== undefined, `no ${factor} screenshot`);
    assert(typeof shot.label === "string", `${factor} has no label`);
  }
});

Deno.test("the manifest leaves launches to the page's launchQueue consumer", () => {
  const mode = manifest.launch_handler.client_mode;
  // focus-existing needs pwa_launch.ts's launchQueue consumer, or a tapped
  // room link would only focus the running game
  assert(mode[0] === "focus-existing", `client_mode ${mode}`);
});

Deno.test("index.html links each iOS launch image to its screen", async () => {
  const links = html.match(/<link rel="apple-touch-startup-image"[^>]*>/g);
  assert(links !== null, "no launch image links");
  const found = links.map((link) =>
    link.match(/media="([^"]*)"/)[1] + " " + link.match(/href="([^"]*)"/)[1]
  );
  const splashes = LauncherArt_Splashes();
  const wanted = splashes.map((s) => s.media + " " + s.path);
  assert(found.join("\n") === wanted.join("\n"), "links differ");
  // one image of each orientation drawn, at the size its name gives
  for (const splash of splashes.slice(0, 2)) {
    const size = await pngSize(splash.path);
    assert(
      size === `${splash.width}x${splash.height}`,
      `${splash.path} ${size}`,
    );
  }
});
