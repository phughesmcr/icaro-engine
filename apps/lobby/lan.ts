// Play on a local network, with or without the internet: one port serves the
// built client, LibreQuake and the lobby to every device that can reach this
// machine, and answers STUN over UDP. For a network you trust: it is plain http with no Turnstile.
//
//   deno task lan [port]
//
// It serves two folders and nothing else: apps/web/dist/, which holds only
// what the public site does, and LibreQuake's own files from the data folder,
// by name. id's and other commercial data beside them is never served.

import { createSocket } from "node:dgram";
import { join } from "node:path";
import { serveDir, serveFile } from "@std/http/file-server";
import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import {
  Serve_ListLooseFiles,
  SERVE_LOOSE_LISTING,
  Serve_SafePath,
} from "../../src/platform/deno/serve_files.ts";
import { createLocalLobby } from "./local_lobby.ts";

const HOST = "0.0.0.0";
const PORT = 8137;
const DIST = join(import.meta.dirname!, "../web/dist");

// LibreQuake, under the data folder and the page's static/
const LQ_DIR = "librequake/id1/";
const LQ_URL = "static/" + LQ_DIR;

// What the LibreQuake release holds that the game reads, and its licences
const LQ_FILE =
  /^(pak[01]\.pak|maps\/lqdm\d+\.(bsp|lit)|music\/track\d\d\.ogg|docs\/.+)$/;

// A private network's addresses (RFC 1918), and this machine's. Others get no
// answer: a machine may also be on the internet.
const PRIVATE_IP = /^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\./;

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

/** The listing the engine finds LibreQuake's loose maps and music by */
async function lqListing(data: string): Promise<Response> {
  const { files } = JSON.parse(
    await Serve_ListLooseFiles(join(data, LQ_DIR)) ?? '{"files":[]}',
  );
  return Response.json({
    files: files.filter(([name]: [string, number]) => LQ_FILE.test(name)),
  });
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
    const url = new URL(request.url);
    const path = Serve_SafePath(url.pathname);
    if (PRIVATE_IP.test(ip) === false) {
      return new Response("Forbidden\n", { status: 403 });
    }
    if (url.pathname === "/" && url.search === "") {
      // Rooms run LibreQuake: a player who starts Icaro's base can't join one
      return Response.redirect(new URL("/?base=librequake", url), 302);
    }
    if (path === "mp/lobby" && request.headers.has("upgrade")) {
      // Only this server's own page: not another site open in a browser here
      const own = "http://" + request.headers.get("host");
      return request.headers.get("origin") === own ?
        lobby(request, ip) :
        new Response("Forbidden\n", { status: 403 });
    }
    if (path?.startsWith(LQ_URL)) {
      const rest = path.slice(LQ_URL.length);
      if (rest === SERVE_LOOSE_LISTING) return await lqListing(data);
      const file = await lqFile(data, rest);
      if (file !== null) return await serveFile(request, file);
    } else if (path !== null && path !== "_headers") {
      return await serveDir(request, { fsRoot: dist, quiet: true });
    }
    return new Response("Not found\n", { status: 404 });
  };
}

const STUN_COOKIE = 0x2112a442;

/**
 * The answer to a STUN binding request from address:port, or null when it
 * isn't one: the sender's own address (RFC 5389, XOR-MAPPED-ADDRESS). Without
 * the internet this is how a browser can offer others its real address: the
 * .local name it offers otherwise doesn't resolve on a network that blocks
 * multicast, nor between some browsers.
 */
export function stunAnswer(
  request: Uint8Array,
  address: string,
  port: number,
): Uint8Array | null {
  const ask = new DataView(
    request.buffer,
    request.byteOffset,
    request.byteLength,
  );
  if (
    PRIVATE_IP.test(address) === false || request.length < 20 ||
    ask.getUint16(0) !== 0x0001 ||
    ask.getUint32(4) !== STUN_COOKIE
  ) return null;
  const answer = new Uint8Array(32);
  answer.set(request.subarray(0, 20)); // the cookie and transaction id
  const view = new DataView(answer.buffer);
  view.setUint16(0, 0x0101); // binding success
  view.setUint16(2, 12);
  view.setUint16(20, 0x0020); // XOR-MAPPED-ADDRESS
  view.setUint16(22, 8);
  view.setUint16(24, 1); // IPv4
  view.setUint16(26, port ^ (STUN_COOKIE >>> 16));
  address.split(".").forEach((byte, i) => {
    answer[28 + i] = Number(byte) ^ answer[4 + i];
  });
  return answer;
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

  const addresses = Deno.networkInterfaces()
    .filter((i) =>
      PRIVATE_IP.test(i.address) && i.address.startsWith("127.") === false
    )
    .map((i) => i.address);
  if (addresses.length === 0) {
    console.error("This machine isn't on a private network.");
    Deno.exit(1);
  }
  const stun = createSocket("udp4");
  stun.on("message", (request, from) => {
    const answer = stunAnswer(request, from.address, from.port);
    if (answer !== null) stun.send(answer, from.port, from.address);
  });
  stun.bind(port, HOST);
  const iceServers = [
    { urls: addresses.map((address) => `stun:${address}:${port}`) },
  ];

  const handler = createLanHandler({
    dist: DIST,
    data,
    lobby: createLocalLobby(() => iceServers).accept,
  });
  Deno.serve({
    hostname: HOST,
    port,
    onListen: () => {
      console.log("Everyone on this network, you too, can play at:");
      for (const address of addresses) {
        console.log("  http://%s:%d", address, port);
      }
      console.log(
        "Press Play LibreQuake, then Online. A room hosted with " +
          "Listed: Public\nshows in everyone's Join Game list. Ctrl+C stops it.",
      );
    },
  }, (request, info) => handler(request, info.remoteAddr.hostname));
}
