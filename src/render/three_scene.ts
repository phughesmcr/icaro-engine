// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts): the texture,
// mesh and world resources (model_upload.ts), the tables (scene_tables.ts) and
// readHeadPose. scene.ts adds the passes.

import type { Scene } from "../platform/ports/scene_port.ts";
import { rReadHeadPose } from "./frustum.ts";
import { threeResources } from "./model_upload.ts";
import { threeTables } from "./scene_tables.ts";

/** The backend's resources and tables, without what draws or starts it. */
export const threeScene: Pick<Scene, "resources" | "tables" | "readHeadPose"> =
  {
    resources: threeResources,
    tables: threeTables,
    readHeadPose: rReadHeadPose,
  };
