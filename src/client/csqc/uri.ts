// Origin: Icaro; FTEQW engine/common/pr_bgcmd.c
/**
 * The client program's `uri_get` and `uri_post` (#513, PR 24 of the full
 * CSQC): a request over `fetch` (platform/ports/uri_port.ts), and its reply
 * delivered to `URI_Get_Callback(id, code, body, length)`.
 *
 * Deviations from FTEQW, which has no origin rules (a program asks any host,
 * with the player's own cookies and redirects followed):
 * - no credentials, no redirects, no referrer (the port's driver);
 * - the program's own origin needs no approval; any other origin needs the
 *   player's (`csqc_uri_allow`), given per origin and per program hash and
 *   kept for the session; a downloaded program needs it for every origin,
 *   the page's own included, since the page's origin carries the player's
 *   session;
 * - only http and https, and no credentials in the URL;
 * - a reply over 1 MB is cut off;
 * - the status is -1 for a network error, as DarkPlaces' negative codes;
 * - a string buffer body that joins to over 8 MB is refused.
 * @module
 */

import { conDPrintf, conPrintf } from "../../console/print.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { uriPort } from "../../platform/ports/uri_port.ts";
import { prStrbufOf } from "../../vm/string_buffer.ts";
import { OFS_PARM0, OFS_RETURN } from "../../vm/opcodes.ts";
import {
  type Builtin,
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import {
  prGlobalString,
  prUnzoneString,
  prZoneString,
} from "../../vm/progs_strings.ts";

/**
 * Allows a client program's HTTP requests; FTE's cvar, which it shares with
 * the server's (not saved).
 * @see FTEQW engine/common/pr_bgcmd.c pr_enable_uriget
 */
export const pr_enable_uriget = new Cvar("pr_enable_uriget", "1");

/** Requests in flight at once (FTE's check against HTTP_CL_GetActiveDownloads) */
export const URI_MAX_PENDING = 32;
/** The most of a request body a string buffer joins to */
export const URI_MAX_POST = 8 * 1024 * 1024;
/** The most of a reply the program gets */
export const URI_MAX_BODY = 1024 * 1024;

/** The loaded program's side of the requests */
export const csqcUri = {
  /** URI_Get_Callback, or 0 */
  callback: 0,
  /** Runs a function of the active VM (an error unloads the program) */
  execute: (_fnum: number): void => {},
  /** The program is the server's, downloaded */
  downloaded: false,
  /** Com_BlockChecksum of the program's file, which names it for approvals */
  hash: 0,
  /** Changes with each program, so a reply to the last one is dropped */
  generation: 0,
};

interface Reply {
  id: number;
  code: number;
  body: Uint8Array | null;
  generation: number;
}

const ready: Reply[] = [];
let readyFrom = 0;
let pending = 0;
/** "hash:origin" of what the player has approved, for the session */
const approved = new Set<string>();
/** The origin the last request was refused for, for csqc_uri_allow's hint */
let lastRefused = "";

/** Forgets the program's requests and replies; the approvals stay */
export function csqcUriClear(): void {
  csqcUri.callback = 0;
  csqcUri.downloaded = false;
  csqcUri.hash = 0;
  csqcUri.generation++;
  ready.length = 0;
  readyFrom = 0;
}

/** Finds URI_Get_Callback in the loaded program */
export function csqcUriLoad(
  find: (name: string) => number,
  downloaded: boolean,
  hash: number,
  execute: (fnum: number) => void,
): void {
  csqcUri.callback = find("URI_Get_Callback");
  csqcUri.downloaded = downloaded;
  csqcUri.hash = hash >>> 0;
  csqcUri.execute = execute;
}

/** Forgets the player's approvals (tests) */
export function csqcUriForget(): void {
  approved.clear();
  lastRefused = "";
  pending = 0;
}

/** Whether a reply is waiting for the program */
export function csqcUriWaiting(): boolean {
  return readyFrom < ready.length;
}

function approvalKey(origin: string): string {
  return (csqcUri.hash >>> 0).toString(16) + ":" + origin;
}

/**
 * Whether the program may ask this origin: its own, for a program of the
 * player's own files, or one the player has approved for this program.
 */
function uriAllowed(origin: string): boolean {
  if (csqcUri.downloaded === false && origin === uriPort.origin()) return true;
  return approved.has(approvalKey(origin));
}

/** The bytes of a QC string, one per character */
function bytesOf(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** The string for bytes, one character each, as the VM reads its strings */
function stringOf(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + 8192) as unknown as number[],
    );
  }
  return s;
}

/**
 * float(string url, float id, optional string mimetype, optional string data,
 * optional float strbuf)
 * uri_get, uri_post = #513: with a string buffer (uri_post only) the body is
 * its strings joined with data, null entries skipped, at most URI_MAX_POST
 * long; 1 when the request was made, then a call to
 * URI_Get_Callback with id, the status (0 for 200, as DarkPlaces) and the
 * body; 0 when it was refused, with a line in the console saying why.
 * @see FTEQW engine/common/pr_bgcmd.c PF_uri_get
 */
function pfUriGet(): void {
  const argc = qcvm.prArgc;
  const url = prGlobalString(OFS_PARM0);
  const id = prGlobalFloat(OFS_PARM0 + 3);
  const mimetype = argc >= 3 ? prGlobalString(OFS_PARM0 + 6) : "";
  const data = argc >= 4 ? prGlobalString(OFS_PARM0 + 9) : "";
  const strbuf = argc >= 5 ? prGlobalFloat(OFS_PARM0 + 12) | 0 : 0;
  prSetGlobalFloat(OFS_RETURN, 0);

  if (pr_enable_uriget.value === 0) {
    conPrintf('%s: blocking "%s"\n', pr_enable_uriget.name, url);
    return;
  }
  if (pending >= URI_MAX_PENDING) {
    // don't spam
    conPrintf('uri_get("%s",%g): too many pending requests\n', url, id);
    return;
  }
  const buf = strbuf !== 0 ? prStrbufOf(strbuf) : null;
  if (strbuf !== 0 && buf === null) {
    conPrintf('uri_get("%s",%g): no string buffer %d\n', url, id, strbuf);
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    conPrintf('uri_get: "%s" is not a URL\n', url);
    return;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" || parsed.password !== ""
  ) {
    conPrintf('uri_get: "%s" is not an http(s) URL without a login\n', url);
    return;
  }
  const origin = parsed.origin;
  if (uriAllowed(origin) === false) {
    lastRefused = origin;
    conPrintf(
      'uri_get: "%s" refused: %s is not approved for this program, ' +
        "csqc_uri_allow %s approves it for this session\n",
      url,
      origin,
      origin,
    );
    return;
  }

  const post = mimetype !== "";
  let body = data;
  if (post && buf !== null) {
    // data is the separator of the buffer form; the program may be a
    // server's, so the joined size is checked before it is built
    let size = 0;
    let count = 0;
    for (const s of buf) {
      if (s === null) continue;
      size += s.length;
      count++;
    }
    size += Math.max(0, count - 1) * data.length;
    if (size > URI_MAX_POST) {
      conPrintf('uri_post("%s",%g): the string buffer is too big\n', url, id);
      return;
    }
    body = buf.filter((s) => s !== null).join(data);
  }
  conDPrintf("%s(%s,%g)\n", post ? "uri_post" : "uri_get", url, id);
  const generation = csqcUri.generation;
  pending++;
  uriPort.request(
    post ? "POST" : "GET",
    url,
    mimetype,
    post ? bytesOf(body) : null,
    URI_MAX_BODY,
  ).then(
    (r) => reply(id, r.status, r.body, generation),
    () => reply(id, -1, null, generation),
  );
  prSetGlobalFloat(OFS_RETURN, 1);
}

function reply(
  id: number,
  code: number,
  body: Uint8Array | null,
  generation: number,
): void {
  pending--;
  // the program that asked is gone: FTE drops it when the map changed
  if (generation !== csqcUri.generation) return;
  ready.push({ id, code, body, generation });
}

/**
 * Calls URI_Get_Callback for each reply that has come. The caller has the
 * client's VM active and has checked that the program may be called.
 * @see FTEQW engine/common/pr_bgcmd.c PR_uri_get_callback2
 */
export function csqcUriDeliver(): void {
  while (readyFrom < ready.length) {
    const r = ready[readyFrom++];
    if (r.generation !== csqcUri.generation) continue;
    if (csqcUri.callback === 0) {
      conPrintf("URI_Get_Callback missing\n");
      continue;
    }

    prSetGlobalFloat(OFS_PARM0, r.id);
    // for compat with DP, 200 is 0
    prSetGlobalFloat(OFS_PARM0 + 3, r.code !== 200 ? r.code : 0);
    prSetGlobalInt(OFS_PARM0 + 6, 0);
    prSetGlobalInt(OFS_PARM0 + 9, 0);
    let zoned = 0;
    if (r.body !== null) {
      zoned = prZoneString(stringOf(r.body));
      prSetGlobalInt(OFS_PARM0 + 6, zoned);
      prSetGlobalFloat(OFS_PARM0 + 9, r.body.length);
    }
    try {
      csqcUri.execute(csqcUri.callback);
    } finally {
      // a temp string, as FTE's: the program copies what it keeps
      if (zoned !== 0) prUnzoneString(zoned);
    }
  }
  ready.length = 0;
  readyFrom = 0;
}

/**
 * csqc_uri_allow [origin]: approves the origin for the loaded program for the
 * session, or with none says what is approved and what was last refused.
 * Without SERVER_OK, so a server's text never runs it.
 */
export function csqcUriAllowF(): void {
  if (csqcUri.hash === 0 && csqcUri.callback === 0) {
    conPrintf("csqc_uri_allow: no client program is loaded\n");
    return;
  }
  if (cmdArgc() < 2) {
    const prefix = approvalKey("");
    let any = false;
    for (const key of approved) {
      if (key.startsWith(prefix) === false) continue;
      conPrintf("%s\n", key.substring(prefix.length));
      any = true;
    }
    if (any === false) conPrintf("no origin is approved for this program\n");
    if (lastRefused !== "") {
      conPrintf(
        "last refused: %s (csqc_uri_allow %s)\n",
        lastRefused,
        lastRefused,
      );
    }
    return;
  }

  let origin: string;
  try {
    origin = new URL(cmdArgv(1)).origin;
  } catch {
    conPrintf('csqc_uri_allow: "%s" is not a URL\n', cmdArgv(1));
    return;
  }
  if (origin === "null") {
    conPrintf('csqc_uri_allow: "%s" has no origin\n', cmdArgv(1));
    return;
  }
  approved.add(approvalKey(origin));
  conPrintf("%s approved for this program\n", origin);
}

/** The rows for the program's builtin table: name, builtin, number */
export const csqcUriRows: [string, Builtin, number][] = [
  ["uri_get", pfUriGet, 513],
  ["uri_post", pfUriGet, 513],
];
