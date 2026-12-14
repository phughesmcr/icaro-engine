// Origin: Icaro
// Sending a client the csprogs.dat it asks for.

import { msgWriteByte, msgWriteLong, msgWriteShort } from "../net/msg_write.ts";
import { szWrite } from "../net/sizebuf.ts";
import {
  CSPROGS_CHUNK_BYTES,
  CSPROGS_REFUSED,
  ICARO_EXT_CSPROGS,
  svc_icaro_ext,
} from "../net/protocol/protocol_defs.ts";
import { Client, CSDOWNLOAD_NONE, CSDOWNLOAD_REFUSE, sv } from "./state.ts";
import { netCanSendMessage } from "../net/driver.ts";
import { netState } from "../net/globals.ts";

/** Chunks of the program a loopback client is sent per frame: memory has no budget */
const CSPROGS_LOOPBACK_CHUNKS = 8;

/**
 * Not in C: sends a client the next chunks of the csprogs.dat it asked for
 * (ICARO_EXT_CSDOWNLOAD), or the refusal. They go in the reliable message
 * when it is empty, a chunk a frame to a network client whose budget has no
 * debt, so the snapshots keep theirs.
 */
export function svSendCsprogs(client: Client): void {
  const pos = client.csdownloadPos;
  if (pos === CSDOWNLOAD_NONE) return;
  const msg = client.message;
  if (msg.cursize !== 0 || netCanSendMessage(client.netconnection) === false) {
    return;
  }
  if (pos === CSDOWNLOAD_REFUSE) {
    msgWriteByte(msg, svc_icaro_ext);
    msgWriteShort(msg, ICARO_EXT_CSPROGS);
    msgWriteShort(msg, 4);
    msgWriteLong(msg, CSPROGS_REFUSED);
    client.csdownloadPos = CSDOWNLOAD_NONE;
    return;
  }
  const data = sv.csprogsData;
  if (data === null) {
    client.csdownloadPos = CSDOWNLOAD_NONE;
    return;
  }
  const loopback = client.netconnection!.driver === 0;
  if (loopback === false && client.cleartime > netState.netTime) return;
  let offset = pos;
  const chunks = loopback ? CSPROGS_LOOPBACK_CHUNKS : 1;
  for (let i = 0; i < chunks && offset < data.length; i++) {
    const n = Math.min(CSPROGS_CHUNK_BYTES, data.length - offset);
    msgWriteByte(msg, svc_icaro_ext);
    msgWriteShort(msg, ICARO_EXT_CSPROGS);
    msgWriteShort(msg, 4 + n);
    msgWriteLong(msg, offset);
    szWrite(msg, data.subarray(offset, offset + n), n);
    offset += n;
  }
  client.csdownloadPos = offset < data.length ? offset : CSDOWNLOAD_NONE;
}
