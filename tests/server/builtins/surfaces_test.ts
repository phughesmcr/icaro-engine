// DP_QC_GETSURFACE's queries of a brush model's faces.

import { assertEqual } from "../../support/assert.ts";
import {
  pfGetsurfaceclippedpoint,
  pfGetsurfacenearpoint,
  pfGetsurfacenormal,
  pfGetsurfacenumpoints,
  pfGetsurfacepoint,
  pfGetsurfacetexture,
} from "../../../src/server/builtins/surfaces.ts";
import { mod_brush } from "../../../src/sim/model/types.ts";
import { SURF_PLANEBACK } from "../../../src/sim/model/types_brush.ts";
import { newServer, serverState } from "../../support/server_state.ts";
import { prAllocEdicts } from "../../../src/vm/progs_init.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../../src/vm/opcodes.ts";
import { prEdictToProg } from "../../../src/vm/edict_mem.ts";
import {
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/vm/progs_strings.ts";
import { type Builtin, qcvm } from "../../../src/vm/progs.ts";
import { makeBrushModel } from "../../support/brush_model.ts";

// A model of two faces: a 64x64 floor at z = 0 facing up (surface 0), and the
// same square at z = 100 facing down, on a plane that faces up (surface 1).
function twoSquares() {
  const vertexes = new Float32Array(
    [0, 100].flatMap((z) =>
      [[0, 0], [0, 64], [64, 64], [64, 0]].flatMap(([x, y]) => [x, y, z])
    ),
  );
  // deno-fmt-ignore
  const edges = new Uint32Array([
    0, 0, 0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4,
  ]);
  // clockwise seen from the side a face looks from, as in a BSP
  const surfedges = new Int32Array([1, 2, 3, 4, -8, -7, -6, -5]);
  const face = (
    firstedge: number,
    dist: number,
    flags: number,
    name: string,
  ) => ({
    firstedge,
    numedges: 4,
    flags,
    plane: { normal: [0, 0, 1], dist },
    texinfo: { texture: { name } },
  });
  return makeBrushModel({
    type: mod_brush,
    vertexes,
    edges,
    surfedges,
    surfaces: [
      face(0, 0, 0, "floor"),
      face(4, 100, SURF_PLANEBACK, "sky1"),
    ],
  });
}

function setup() {
  const saved = {
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStringsData: qcvm.prStringsData,
    prStringTempOfs: qcvm.prStringTempOfs,
    sv: serverState.sv,
  };
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
  const edicts = prAllocEdicts(2, 105);
  edicts[1].v.modelindex = 1;
  serverState.sv = newServer({
    edicts,
    maxEdicts: 2,
    models: [null, twoSquares()],
  });
  qcvm.prGlobalsInt[OFS_PARM0] = prEdictToProg(edicts[1]);
  return () => {
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    prSetStringsData(saved.prStringsData);
    qcvm.prStringTempOfs = saved.prStringTempOfs;
    serverState.sv = saved.sv;
  };
}

const float = (builtin: Builtin, surface: number, n = 0) => {
  qcvm.prGlobalsFloat[OFS_PARM1] = surface;
  qcvm.prGlobalsFloat[OFS_PARM2] = n;
  builtin();
  return qcvm.prGlobalsFloat[OFS_RETURN];
};

const vector = () =>
  Array.from(qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3))
    .join(" ");

Deno.test("a surface's points, normal and texture", () => {
  const restore = setup();

  try {
    assertEqual(float(pfGetsurfacenumpoints, 0), 4, "points");
    assertEqual(float(pfGetsurfacenumpoints, 2), 0, "no such surface");
    float(pfGetsurfacepoint, 0, 2);
    assertEqual(vector(), "64 64 0", "vertex 2");
    float(pfGetsurfacepoint, 1, 1);
    assertEqual(vector(), "64 0 100", "a reversed edge");
    float(pfGetsurfacepoint, 0, 4);
    assertEqual(vector(), "0 0 0", "no such vertex");
    float(pfGetsurfacenormal, 0);
    assertEqual(vector(), "0 0 1", "normal");
    float(pfGetsurfacenormal, 1);
    assertEqual(vector(), "0 0 -1", "a back face");
    float(pfGetsurfacetexture, 1);
    assertEqual(
      prGetString(qcvm.prGlobalsInt[OFS_RETURN]),
      "sky1",
      "texture",
    );
  } finally {
    restore();
  }
});

Deno.test("the surface near a point, and a point clipped into one", () => {
  const restore = setup();
  const near = (x: number, y: number, z: number) => {
    qcvm.prGlobalsFloat.set([x, y, z], OFS_PARM1);
    pfGetsurfacenearpoint();
    return qcvm.prGlobalsFloat[OFS_RETURN];
  };
  const clip = (surface: number, x: number, y: number, z: number) => {
    qcvm.prGlobalsFloat[OFS_PARM1] = surface;
    qcvm.prGlobalsFloat.set([x, y, z], OFS_PARM2);
    pfGetsurfaceclippedpoint();
    return vector();
  };

  try {
    assertEqual(near(32, 32, 5), 0, "the floor");
    assertEqual(near(32, 32, 95), 1, "the ceiling");
    assertEqual(near(32, 32, 50), -1, "neither within 16 units");
    assertEqual(near(80, 32, 0), -1, "16 units outside the edge");
    assertEqual(near(70, 32, 0), 0, "just outside the edge");

    assertEqual(clip(0, 100, 32, 0), "64 32 0", "clipped to an edge");
    assertEqual(clip(1, -10, 70, 100), "0 64 100", "clipped to a corner");
    assertEqual(clip(0, 32, 32, 8), "32 32 16", "mirrored, as QSS");
  } finally {
    restore();
  }
});
