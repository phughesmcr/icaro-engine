// Origin: Icaro; FTEQW engine/client/cl_parse.c; FTEQW engine/client/pr_csqc.c
/**
 * Downloading the server's csprogs.dat (PR 21 of the full CSQC,
 * docs/design/csqc-full-design.md, "Downloading csprogs.dat"). FTE's client
 * fetches `csprogsvers/<hash>.dat` over its download channel when
 * `cl_download_csprogs` is set, and `CSQC_ValidateMainCSProgs` checks the file
 * against the server's identity; QSS never downloads one. Icaro asks for the
 * program the hello names over the game connection (ICARO_EXT_CSDOWNLOAD,
 * ICARO_EXT_CSPROGS), keeps it in a cache keyed by that identity
 * (ports/csprogs_cache_port.ts) and not on any search path, and hands it to
 * the program loader as a program that is the server's code.
 *
 * What it checks: the size is at most CSPROGS_MAX_BYTES, the bytes arrive in
 * order and no more than the hello's size, and they hash (Com_BlockChecksum, the
 * hello's MD4) to the hello's hash. Anything else drops the bytes and leaves
 * the client with no program. MD4 is not collision-resistant, so this says the
 * file is the one the server named, not that the server is honest: the VM is
 * the sandbox, and the builtins that reach outside it check the origin
 * (csqc.downloaded, cl_csqc.ts).
 * @module
 */

import { conPrintf } from "../../console/print.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { ca_connected, SIGNONS } from "../../host/client_port.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { comBlockChecksum } from "../../util/mdfour.ts";
import {
  clc_icaro_ext,
  CSPROGS_MAX_BYTES,
  CSPROGS_REFUSED,
  ICARO_EXT_CSDOWNLOAD,
} from "../../net/protocol/protocol_defs.ts";
import {
  msgWriteByte,
  msgWriteLong,
  msgWriteShort,
} from "../../net/msg_write.ts";
import { msgReadLong } from "../../net/msg_read.ts";
import { msgState } from "../../net/msg_state.ts";
import { csprogsCachePort } from "../../platform/ports/csprogs_cache_port.ts";
import { cls } from "../session.ts";
import { clIcaro } from "./parse/state.ts";

/**
 * FTEQW's name and default (1; Decision 6 of the design). A user setting: not
 * URL_SAFE, and no flag that lets a server's stuffcmd set it.
 * @see FTEQW engine/client/cl_main.c cl_download_csprogs
 */
export const cl_download_csprogs = new Cvar("cl_download_csprogs", "1", true);

/** Seconds without a chunk before the download is given up */
const TIMEOUT = 15;

const IDLE = 0; // nothing wanted, or given up
const CACHE = 1; // the cache is being read
const WAIT = 2; // not cached: the request goes out once signon is done
const RECEIVING = 3; // the request is out
const READY = 4; // verified, waiting for the loader to take it
const DONE = 5; // handed over

const csdl = {
  phase: IDLE,
  /** the identity being fetched (the hello's) */
  hash: 0,
  size: 0,
  buf: null as Uint8Array | null,
  received: 0,
  lastProgress: 0,
  /** bumped by every start and reset, so a cache read that finishes late is dropped */
  generation: 0,
  /** the last verified program, so a new level doesn't read the cache again */
  memoHash: 0,
  memoSize: 0,
  memo: null as Uint8Array | null,
};

/**
 * Whether the bytes are the program the hello named: its size and
 * Com_BlockChecksum (the same test as csqcIsFull)
 */
function csdlMatches(data: Uint8Array): boolean {
  return data.length === clIcaro.csprogsSize &&
    (comBlockChecksum(data) >>> 0) === (clIcaro.csprogsHash >>> 0);
}

function csdlFail(why: string): void {
  conPrintf("csprogs.dat download: %s\n", why);
  csdl.phase = IDLE;
  csdl.buf = null;
}

/** Forgets any download under way; the last verified program stays */
export function csdlReset(): void {
  csdl.generation++;
  csdl.phase = IDLE;
  csdl.buf = null;
  csdl.received = 0;
}

/**
 * Starts getting the program the hello names, for a client that has none of
 * its own to run: the last one fetched, the cache, then the server. Nothing
 * starts when the cvar is 0, the server has no program or one past
 * CSPROGS_MAX_BYTES, or this is a demo.
 */
export function csdlStart(): void {
  csdlReset();
  if (
    cl_download_csprogs.value === 0 || cls.demoplayback === true ||
    clIcaro.csprogsSize === 0 || clIcaro.csprogsSize > CSPROGS_MAX_BYTES
  ) {
    return;
  }
  const hash = clIcaro.csprogsHash >>> 0;
  const size = clIcaro.csprogsSize;
  csdl.hash = hash;
  csdl.size = size;
  if (
    csdl.memo !== null && csdl.memoHash === hash && csdl.memoSize === size
  ) {
    csdl.phase = READY;
    return;
  }
  csdl.phase = CACHE;
  const generation = csdl.generation;
  csprogsCachePort.get(hash, size).then((data) => {
    if (generation !== csdl.generation || csdl.phase !== CACHE) return;
    if (data !== null && csdlMatches(data)) {
      csdl.memo = data;
      csdl.memoHash = hash;
      csdl.memoSize = size;
      csdl.phase = READY;
    } else {
      csdl.phase = WAIT;
    }
  }, () => {
    if (generation === csdl.generation && csdl.phase === CACHE) {
      csdl.phase = WAIT;
    }
  });
}

/**
 * Once a frame. Asks the server when the signon is done and the cache had
 * nothing, gives up a silent server, and hands a verified program to load,
 * which returns false while it can't take it yet.
 */
export function csdlFrame(load: (program: Uint8Array) => boolean): void {
  switch (csdl.phase) {
    case READY:
      if (load(csdl.memo!) === true) csdl.phase = DONE;
      break;
    case WAIT:
      if (cls.state !== ca_connected || cls.signon !== SIGNONS) return;
      // the request: the hello's identity, and nothing that names a file
      msgWriteByte(cls.message, clc_icaro_ext);
      msgWriteShort(cls.message, ICARO_EXT_CSDOWNLOAD);
      msgWriteShort(cls.message, 8);
      msgWriteLong(cls.message, csdl.hash | 0);
      msgWriteLong(cls.message, csdl.size);
      csdl.buf = new Uint8Array(csdl.size);
      csdl.received = 0;
      csdl.lastProgress = hostTiming.realtime;
      csdl.phase = RECEIVING;
      break;
    case RECEIVING:
      if (hostTiming.realtime - csdl.lastProgress > TIMEOUT) {
        csdlFail("the server didn't answer");
      }
      break;
  }
}

/**
 * ICARO_EXT_CSPROGS: reads the `length` payload bytes after the escape's
 * header ([long offset] and the bytes from there), or leaves them to the
 * caller's skip when no download is waiting.
 */
export function csdlChunk(length: number): void {
  if (csdl.phase !== RECEIVING || length < 4) return;
  const offset = msgReadLong() >>> 0;
  const n = length - 4;
  if (offset === CSPROGS_REFUSED) {
    csdlFail("the server won't send it");
    return;
  }
  if (offset !== csdl.received || csdl.received + n > csdl.size) {
    csdlFail("the server sent bytes out of order");
    return;
  }
  const read = msgState.msgReadCount;
  csdl.buf!.set(msgState.netMessage.data.subarray(read, read + n), offset);
  msgState.msgReadCount = read + n;
  csdl.received += n;
  csdl.lastProgress = hostTiming.realtime;
  if (csdl.received < csdl.size) return;

  const data = csdl.buf!;
  csdl.buf = null;
  if (csdlMatches(data) === false) {
    csdlFail("what came isn't the program the server named");
    return;
  }
  csdl.memo = data;
  csdl.memoHash = csdl.hash;
  csdl.memoSize = csdl.size;
  csdl.phase = READY;
  csprogsCachePort.put(csdl.hash, csdl.size, data);
}

/** For tests: the phase, as its name */
export function csdlPhase(): string {
  return ["idle", "cache", "wait", "receiving", "ready", "done"][csdl.phase];
}

/** For tests: forgets the verified program too */
export function csdlForget(): void {
  csdlReset();
  csdl.memo = null;
}
