import { ED_Alloc, PR_AllocEdicts } from "../src/core/pr_edict.ts";
import "../src/core/progs.ts";
import { server_context } from "../src/core/server_context.ts";

Deno.test("ED_Alloc never reuses reserved client edicts", () => {
  const oldSV = server_context.sv;
  const oldSVS = server_context.svs;
  const server = {
    max_edicts: 10,
    num_edicts: 6,
    time: 10,
    edicts: PR_AllocEdicts(10, 105),
  };
  const serverStatic = { maxclients: 4 };

  server.edicts[2].free = true;
  server.edicts[2].freetime = 0;
  server.edicts[5].free = true;
  server.edicts[5].freetime = 0;

  try {
    server_context.sv = server;
    server_context.svs = serverStatic;

    const allocated = ED_Alloc();
    if (allocated.index !== 5) {
      throw new Error(`expected edict 5, got ${allocated.index}`);
    }
    if (server.edicts[2].free !== true) {
      throw new Error("reserved client edict 2 was reused");
    }
    if (server.edicts[5].free !== false) {
      throw new Error("allocated edict 5 was not activated");
    }
    if (server.num_edicts !== 6) {
      throw new Error(`expected 6 edicts, got ${server.num_edicts}`);
    }
  } finally {
    server_context.sv = oldSV;
    server_context.svs = oldSVS;
  }
});
