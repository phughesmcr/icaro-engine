// DP_QC_GETSURFACE's queries of a brush model's faces.

import { assertEqual } from "../../support/assert.js";
import {
  PF_getsurfaceclippedpoint,
  PF_getsurfacenearpoint,
  PF_getsurfacenormal,
  PF_getsurfacenumpoints,
  PF_getsurfacepoint,
  PF_getsurfacetexture,
} from "../../../src/core/server/pr_surfaces.ts";
import {
  mod_brush,
  SURF_PLANEBACK,
} from "../../../src/core/model/mod_types.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import { PR_AllocEdicts } from "../../../src/core/progs/pr_edict.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../../src/core/progs/pr_comp.ts";
import {
  EDICT_TO_PROG,
  PR_GetString,
  PR_SetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/core/progs/progs.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";

// A model of two faces: a 64x64 floor at z = 0 facing up (surface 0), and the
// same square at z = 100 facing down, on a plane that faces up (surface 1).
function twoSquares() {
  const vertexes = [0, 100].flatMap((z) =>
    [[0, 0], [0, 64], [64, 64], [64, 0]].map(([x, y]) => ({
      position: new Float32Array([x, y, z]),
    }))
  );
  const edges = [[0, 0], [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [
    6,
    7,
  ], [7, 4]].map((v) => ({ v: new Uint32Array(v) }));
  // clockwise seen from the side a face looks from, as in a BSP
  const surfedges = new Int32Array([1, 2, 3, 4, -8, -7, -6, -5]);
  const face = (firstedge, dist, flags, name) => ({
    firstedge,
    numedges: 4,
    flags,
    plane: { normal: new Float32Array([0, 0, 1]), dist },
    texinfo: { texture: { name } },
  });
  return {
    type: mod_brush,
    vertexes,
    edges,
    surfedges,
    surfaces: [
      face(0, 0, 0, "floor"),
      face(4, 100, SURF_PLANEBACK, "sky1"),
    ],
    firstmodelsurface: 0,
    nummodelsurfaces: 2,
  };
}

function setup() {
  const saved = {
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_strings_data: qcvm.pr_strings_data,
    pr_string_temp_ofs: qcvm.pr_string_temp_ofs,
    sv: server_context.sv,
  };
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.pr_globals_float = new Float32Array(buffer);
  qcvm.pr_globals_int = new Int32Array(buffer);
  PR_SetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.pr_string_temp_ofs = 1;
  const edicts = PR_AllocEdicts(2, 105);
  edicts[1].v.modelindex = 1;
  server_context.sv = {
    edicts,
    max_edicts: 2,
    models: [null, twoSquares()],
  };
  qcvm.pr_globals_int[OFS_PARM0] = EDICT_TO_PROG(edicts[1]);
  return () => {
    qcvm.pr_globals_float = saved.pr_globals_float;
    qcvm.pr_globals_int = saved.pr_globals_int;
    PR_SetStringsData(saved.pr_strings_data);
    qcvm.pr_string_temp_ofs = saved.pr_string_temp_ofs;
    server_context.sv = saved.sv;
  };
}

const float = (builtin, surface, n = 0) => {
  qcvm.pr_globals_float[OFS_PARM1] = surface;
  qcvm.pr_globals_float[OFS_PARM2] = n;
  builtin();
  return qcvm.pr_globals_float[OFS_RETURN];
};

const vector = () =>
  Array.from(qcvm.pr_globals_float.subarray(OFS_RETURN, OFS_RETURN + 3))
    .join(" ");

Deno.test("a surface's points, normal and texture", () => {
  const restore = setup();

  try {
    assertEqual(float(PF_getsurfacenumpoints, 0), 4, "points");
    assertEqual(float(PF_getsurfacenumpoints, 2), 0, "no such surface");
    float(PF_getsurfacepoint, 0, 2);
    assertEqual(vector(), "64 64 0", "vertex 2");
    float(PF_getsurfacepoint, 1, 1);
    assertEqual(vector(), "64 0 100", "a reversed edge");
    float(PF_getsurfacepoint, 0, 4);
    assertEqual(vector(), "0 0 0", "no such vertex");
    float(PF_getsurfacenormal, 0);
    assertEqual(vector(), "0 0 1", "normal");
    float(PF_getsurfacenormal, 1);
    assertEqual(vector(), "0 0 -1", "a back face");
    float(PF_getsurfacetexture, 1);
    assertEqual(
      PR_GetString(qcvm.pr_globals_int[OFS_RETURN]),
      "sky1",
      "texture",
    );
  } finally {
    restore();
  }
});

Deno.test("the surface near a point, and a point clipped into one", () => {
  const restore = setup();
  const near = (x, y, z) => {
    qcvm.pr_globals_float.set([x, y, z], OFS_PARM1);
    PF_getsurfacenearpoint();
    return qcvm.pr_globals_float[OFS_RETURN];
  };
  const clip = (surface, x, y, z) => {
    qcvm.pr_globals_float[OFS_PARM1] = surface;
    qcvm.pr_globals_float.set([x, y, z], OFS_PARM2);
    PF_getsurfaceclippedpoint();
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
