// Play on a local network, with or without the internet: one port serves the
// built client, LibreQuake and the lobby to every device that can reach this
// machine. For a network you trust: it is plain http with no Turnstile.
//
//   deno task lan [port]
//
// It serves two folders and nothing else: apps/web/dist/, which holds only
// what the public site does, and LibreQuake's own files from the data folder,
// by name. id's and other commercial data beside them is never served.

import { join } from "node:path";
import { serveDir, serveFile } from "@std/http/file-server";
import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { Serve_SafePath } from "../../src/platform/deno/serve_files.ts";
import { UD_LQ_PREFIX } from "../../src/platform/librequake_release.ts";
import { createLocalLobby } from "./local_lobby.ts";

const PORT = 8137;
const DIST = join(import.meta.dirname!, "../web/dist");

// UD_LQ_PREFIX, where the page asks for LibreQuake, under the data folder
const LQ_DIR = "librequake/id1/";

// What the LibreQuake release holds that the game reads, and its licences
const LQ_FILE =
  /^(pak[01]\.pak|maps\/lqdm\d+\.(bsp|lit)|music\/track\d\d\.ogg|docs\/.+)$/;

/** LibreQuake's file rest in the data folder, or null when it isn't served */
async function lqFile(data: string, rest: string): Promise<string | null> {
  if (LQ_FILE.test(rest) === false) return null;
  try {
    // A link from here could lead to id's data
    const path = join(await Deno.realPath(data), LQ_DIR, rest);
    return await Deno.realPath(path) === path ? path : null;
  } catch {
    return null;
  }
}

/** Answers for the client in dist, LibreQuake in data, and a lobby */
export function createLanHandler(
  { dist, data, lobby }: {
    dist: string;
    data: string;
    lobby: (request: Request, ip: string) => Response;
  },
): (request: Request, ip: string) => Promise<Response> {
  return async (request, ip) => {
    const path = Serve_SafePath(new URL(request.url).pathname);
    if (path === "mp/lobby" && request.headers.has("upgrade")) {
      // Only this server's own page: not another site open in a browser here
      const own = "http://" + request.headers.get("host");
      return request.headers.get("origin") === own ?
        lobby(request, ip) :
        new Response("Forbidden\n", { status: 403 });
    }
    if (path?.startsWith(UD_LQ_PREFIX)) {
      const file = await lqFile(data, path.slice(UD_LQ_PREFIX.length));
      if (file !== null) return await serveFile(request, file);
    } else if (path !== null) {
      return await serveDir(request, { fsRoot: dist, quiet: true });
    }
    return new Response("Not found\n", { status: 404 });
  };
}

if (import.meta.main) {
  const port = Deno.args.length > 0 ? Number(Deno.args[0]) : PORT;
  const data = DataDir_Get();
  if (await lqFile(data, "pak0.pak") === null) {
    console.error(
      "No LibreQuake in %s. Run deno task fetch-data first (needs the internet).",
      join(data, LQ_DIR),
    );
    Deno.exit(1);
  }

  const handler = createLanHandler({
    dist: DIST,
    data,
    lobby: createLocalLobby().accept,
  });
  Deno.serve({
    hostname: "0.0.0.0",
    port,
    onListen: () => {
      console.log("Everyone on this network, you too, can play at:");
      for (const { family, address } of Deno.networkInterfaces()) {
        if (family === "IPv4" && /^(127|169\.254)\./.test(address) === false) {
          console.log("  http://%s:%d", address, port);
        }
      }
      console.log("Ctrl+C stops it.");
    },
  }, (request, info) => handler(request, info.remoteAddr.hostname));
}
