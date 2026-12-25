// The extfields (progs.ts ExtFields) both loaders in progs_init.ts look up by
// name. The progs are built by synthetic_progs.ts.

import { assertEqual, assertJson } from "../support/assert.ts";
import * as print from "../../src/console/print.ts";
import { ev_float } from "../../src/vm/opcodes.ts";
import { prLoadClientProgs, prLoadProgs } from "../../src/vm/progs_init.ts";
import {
  clQcvm,
  type ExtFields,
  prClearProgs,
  prProfile,
  prSwitchQCVM,
  svQcvm,
} from "../../src/vm/progs.ts";
import { ProgsWriter } from "../support/synthetic_progs.ts";

const CRC = 5927;
const ENTITYFIELDS = 128;

print.conSetPrintFunctions(() => {}, () => {});

/** A progs whose entity fields are the named floats, at the given offsets */
function progsWith(fields: Record<string, number>): ArrayBuffer {
  const p = new ProgsWriter();
  for (const [name, ofs] of Object.entries(fields)) {
    p.field(name, ev_float, ofs);
  }
  return p.build({ crc: CRC, entityfields: ENTITYFIELDS });
}

/** Loads data into both VMs and gives body each one's extfields */
function withLoaded(
  data: ArrayBuffer,
  body: (server: ExtFields, client: ExtFields) => void,
): void {
  const crc = prProfile.headerCrc;
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(data);
    const server = { ...svQcvm.extfields };
    prSwitchQCVM(clQcvm);
    assertEqual(prLoadClientProgs(data, "csprogs.dat"), true, "client");
    body(server, { ...clQcvm.extfields });
  } finally {
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    prProfile.headerCrc = crc;
  }
}

Deno.test("a progs without the extfields leaves every one at -1, in both VMs", () => {
  const keys = Object.keys(svQcvm.extfields);
  withLoaded(progsWith({}), (server, client) => {
    for (const ext of [server, client]) {
      assertJson(Object.keys(ext), keys, "the same keys in the same order");
      for (const [key, ofs] of Object.entries(ext)) assertEqual(ofs, -1, key);
    }
  });
});

Deno.test("the extfields a progs defines are found by name, the rest stay -1", () => {
  const keys = Object.keys(svQcvm.extfields);
  const data = progsWith({
    alpha: 100,
    pmove_flags: 101,
    SendFlags: 102,
    colormod: 103,
    baselerpfrac: 104,
    bouncefactor: 105,
    bouncestop: 106,
  });
  withLoaded(data, (server, client) => {
    assertJson(Object.keys(server), keys, "server keys");
    assertJson(Object.keys(client), keys, "client keys");
    // the server looks up .alpha, .colormod, .pmove_flags, .SendFlags and the
    // two bounce fields; the client .alpha, .pmove_flags, .colormod and .baselerpfrac
    const found = (ext: ExtFields) =>
      Object.entries(ext).filter(([, ofs]) => ofs >= 0).sort();
    assertJson(found(server), [
      ["SendFlags", 102],
      ["alpha", 100],
      ["bouncefactor", 105],
      ["bouncestop", 106],
      ["colormod", 103],
      ["pmove_flags", 101],
    ], "server");
    assertJson(found(client), [
      ["alpha", 100],
      ["baselerpfrac", 104],
      ["colormod", 103],
      ["pmove_flags", 101],
    ], "client");
  });
});
