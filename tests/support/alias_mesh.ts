// An .mdl mesh for a header a test builds by hand (commands, posedata, scale
// and scaleOrigin), made as the front-end makes it (frontend/alias_mesh.ts)
// and given to the backend's createAliasMesh. Loads no renderer module cycle.

import {
  commandTriangles,
  commandUVs,
} from "../../src/render/frontend/alias_mesh.ts";
import { rCreateAliasMesh } from "../../src/render/mesh_handles.ts";

interface HandBuiltHeader {
  commands: ArrayLike<number>;
  posedata: Uint8Array[];
  scale: ArrayLike<number>;
  scaleOrigin: ArrayLike<number>;
  mesh: number;
}

/** Gives `hdr` its mesh and returns `hdr`, with no cull sphere (radius -1). */
export function withMdlMesh<T extends HandBuiltHeader>(hdr: T): T {
  const numVerts = hdr.posedata[0].length / 4;
  hdr.mesh = rCreateAliasMesh({
    kind: "mdl",
    numVerts,
    numPoses: hdr.posedata.length,
    indices: commandTriangles(hdr.commands, numVerts),
    uv: commandUVs(hdr.commands, numVerts),
    poses: hdr.posedata,
    scale: hdr.scale,
    scaleOrigin: hdr.scaleOrigin,
    cullCenter: new Float64Array(3),
    cullRadius: -1,
  });
  return hdr;
}
