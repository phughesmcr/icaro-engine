// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts): the texture,
// mesh and world resources (model_upload.ts), the tables (scene_tables.ts) and
// readHeadPose.

import type { Scene } from "../platform/ports/scene_port.ts";
import { rReadHeadPose } from "./frustum.ts";
import { threeResources } from "./model_upload.ts";
import { threeTables } from "./scene_tables.ts";
import { playerSkinsBind } from "./frontend/player_skin.ts";

export const threeScene: Scene = {
  resources: threeResources,
  tables: threeTables,
  readHeadPose: rReadHeadPose,
};

// the instance fill makes the player skins with these
playerSkinsBind(threeResources);
