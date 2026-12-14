// Origin: Icaro
/**
 * The browser's driver for uriPort (PR 24 of the full CSQC): `fetch` without
 * credentials, redirects or a referrer. Registered when the module is
 * imported (apps/web/src/engine_start.ts).
 * @module
 */

import { type UriPort, type UriReply } from "../ports/uri_port.ts";

const FAILED: UriReply = { status: -1, body: null };

async function request(
  method: "GET" | "POST",
  url: string,
  mimetype: string,
  body: Uint8Array | null,
  maxBytes: number,
): Promise<UriReply> {
  try {
    const res = await fetch(url, {
      method,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
      headers: mimetype !== "" ? { "Content-Type": mimetype } : undefined,
      body: body as BodyInit | null,
    });
    const reader = res.body !== null ? res.body.getReader() : null;
    if (reader === null) return { status: res.status, body: null };

    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, maxBytes - size);
      chunks.push(take < value.length ? value.subarray(0, take) : value);
      size += take;
    }
    await reader.cancel().catch(() => {});

    const out = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return { status: res.status, body: out };
  } catch {
    return FAILED;
  }
}

export const uriFetchDriver: UriPort = {
  origin: () => typeof location !== "undefined" ? location.origin : null,
  request,
};
