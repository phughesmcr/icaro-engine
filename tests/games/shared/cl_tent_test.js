// cl_tent.ts: beams and temporary entities.
import { assertEqual } from "../../support/assert.js";
import { cl_state } from "../../../src/core/client/cl_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const { CL_TEntSRand, CL_TEntRand, CL_UpdateTEnts } = await import(
  "../../../src/games/shared/cl_tent.ts"
);
const client = await import("../../../src/core/client/client.ts");

const { cl } = client;

Deno.test("beam roll is fixed for a given cl.time", () => {
  CL_TEntSRand(1234);
  const a = [CL_TEntRand(), CL_TEntRand(), CL_TEntRand()];
  CL_TEntSRand(1234);
  const b = [CL_TEntRand(), CL_TEntRand(), CL_TEntRand()];
  assertEqual(a.join(","), b.join(","), "same seed, same rolls");
  CL_TEntSRand(1235);
  assertEqual(
    CL_TEntRand() !== a[0],
    true,
    "next millisecond rolls differently",
  );
  for (const r of a) {
    assertEqual(r >= 0 && Number.isInteger(r), true, "non-negative integer");
  }
});

Deno.test("CL_UpdateTEnts rolls a beam the same way while cl.time stands still", () => {
  const b = client.cl_beams[0];
  const saved = {
    model: b.model,
    entity: b.entity,
    endtime: b.endtime,
    time: cl.time,
    viewentity: cl.viewentity,
  };
  try {
    b.model = { name: "progs/bolt.mdl" };
    b.entity = 1;
    cl.viewentity = 2;
    cl.time = 10.5;
    b.endtime = cl.time + 1;
    b.start.set([0, 0, 0]);
    b.end.set([0, 0, 100]);

    const rolls = () => {
      cl_state.cl_numvisedicts = 0;
      CL_UpdateTEnts();
      return [0, 1, 2, 3].map((i) => client.cl_temp_entities[i].angles[2]).join(
        ",",
      );
    };

    const first = rolls();
    assertEqual(rolls(), first, "same cl.time, same rolls");
    cl.time += 0.05;
    assertEqual(rolls() !== first, true, "time moves on, the bolt flickers");
  } finally {
    b.model = saved.model;
    b.entity = saved.entity;
    b.endtime = saved.endtime;
    cl.time = saved.time;
    cl.viewentity = saved.viewentity;
    cl_state.cl_numvisedicts = 0;
  }
});
