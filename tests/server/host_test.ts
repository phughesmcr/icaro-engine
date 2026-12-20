import { assertEqual } from "../support/assert.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../src/vm/opcodes.ts";
import {
  prAppendString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../src/vm/progs_strings.ts";
import { qcvm, svQcvm } from "../../src/vm/progs.ts";
import { pfFopen, pfFputs } from "../../src/vm/builtins/files.ts";
import { prHeapAlloc } from "../../src/vm/pointer.ts";
import { USER_FILE_PREFIX } from "../../src/console/console_state.ts";

await import("../support/server_calls.ts");

const { svShutdownServer } = await import("../../src/server/host.ts");
const { sv, svs } = await import("../../src/server/state.ts");

Deno.test("Host_ShutdownServer disconnects the host's own client, with the server already inactive", () => {
  const saved = [sv.active, svs.maxclients, svs.clients] as const;
  const activeAtCall: boolean[] = [];
  const log = console.log;
  console.log = () => {};
  try {
    sv.active = true;
    svs.maxclients = 0;
    svs.clients = [];
    svShutdownServer(false, () => activeAtCall.push(sv.active));
    assertEqual(activeAtCall.join(), "false", "one call, after sv.active");
  } finally {
    console.log = log;
    [sv.active, svs.maxclients, svs.clients] = saved;
  }
});

Deno.test("Host_ShutdownServer unloads the server's progs: its open files are saved, its heap and threads freed", () => {
  const saved = [sv.active, svs.maxclients, svs.clients] as const;
  const log = console.log;
  console.log = () => {};
  localStorage.clear();
  try {
    sv.active = true;
    svs.maxclients = 0;
    svs.clients = [];
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    prSetStringsData(
      new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH),
    );
    qcvm.prStringTempOfs = 1;

    qcvm.prArgc = 2;
    qcvm.prGlobalsInt[OFS_PARM0] = prAppendString("shutdown.txt");
    qcvm.prGlobalsFloat[OFS_PARM1] = 2; // FRIK_FILE_WRITE
    pfFopen();
    const handle = qcvm.prGlobalsFloat[OFS_RETURN];
    assertEqual(handle > 0, true, "opened");
    qcvm.prGlobalsFloat[OFS_PARM0] = handle;
    qcvm.prGlobalsInt[OFS_PARM1] = prAppendString("left open");
    pfFputs();
    prHeapAlloc(16);
    qcvm.prThreads.push({} as never);

    svShutdownServer(false, () => {});

    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/shutdown.txt"),
      "left open",
      "saved as fclose would",
    );
    assertEqual(svQcvm.progs, null, "unloaded");
    assertEqual(svQcvm.prHeap.length, 0, "heap freed");
    assertEqual(svQcvm.prThreads.length, 0, "threads freed");
    assertEqual(svQcvm.builtinState.files.handles.length, 0, "handles freed");
  } finally {
    console.log = log;
    localStorage.clear();
    [sv.active, svs.maxclients, svs.clients] = saved;
  }
});
