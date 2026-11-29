/**
 * Starts the desktop window and its two loopback servers. Spike prototype,
 * docs/desktop-spike.md.
 *
 * deno desktop gives the first Deno.serve a new port on every launch, so a
 * page served there loses its storage (OPFS, localStorage saves and config,
 * the service worker) each time. Measured with Deno 2.9.8: a later
 * Deno.serve keeps the port it asks for. So the first server only redirects
 * the window to the second, whose port, and so the page's origin, is fixed.
 */

import { Desktop_ParseArgs } from "./args.js";
import { Desktop_Handler, Desktop_ParseHeaders } from "./files.js";

/**
 * The page's port. Changing it changes the origin, and players' saves and
 * downloads stay behind on the old one.
 */
export const DESKTOP_PORT = 26137;

const DIST = decodeURIComponent(
  new URL("../cloudflare/client/dist", import.meta.url).pathname,
);

/** Opens the window for argv (Deno.args). Returns { win, url }. */
export async function Desktop_Start(argv) {
  const { query, basedir, lqmirror, messages } = Desktop_ParseArgs(argv);
  for (const message of messages) console.log(message);

  const headers = Desktop_ParseHeaders(
    await Deno.readTextFile(DIST + "/_headers"),
  );
  const host = "127.0.0.1:" + DESKTOP_PORT;
  const search = query.size > 0 ? "?" + query : "";
  const url = "http://" + host + "/" + search;

  const win = new Deno.BrowserWindow({
    title: "Icaro Engine",
    width: 1280,
    height: 800,
  });
  // the servers would otherwise keep the process alive without a window
  win.addEventListener("close", () => Deno.exit(0));

  // First: the port deno desktop chose, which the window opens by itself
  Deno.serve({ onListen: () => {} }, () => Response.redirect(url, 302));
  // Second: the page's origin. This throws when the port is taken (a second
  // copy of the game): another port would be another, empty, origin.
  Deno.serve(
    {
      hostname: "127.0.0.1",
      port: DESKTOP_PORT,
      onListen: () => console.log("Icaro Engine: " + url),
    },
    Desktop_Handler({
      host,
      roots: { dist: DIST, basedir, lqmirror },
      headers,
    }),
  );
  return { win, url };
}
