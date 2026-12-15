// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts): the texture,
// mesh and world resources (model_upload.ts), the tables (scene_tables.ts) and
// readHeadPose. scene.ts adds the passes.

import type { Scene } from "../platform/ports/scene_port.ts";
import { rReadHeadPose } from "./frustum.ts";
import { threeResources } from "./model_upload.ts";
import { threeTables } from "./scene_tables.ts";
import { modelUploadBind } from "./frontend/model_upload.ts";
import { playerSkinsBind } from "./frontend/player_skin.ts";
import { skyBind } from "./frontend/sky.ts";

export const threeScene: Omit<Scene, "beginFrame" | "draw" | "present"> = {
  resources: threeResources,
  tables: threeTables,
  readHeadPose: rReadHeadPose,
};

// the instance fill makes the player skins with these
playerSkinsBind(threeResources);
// the model loader uploads with these
modelUploadBind(threeResources);
// and the skybox is made with these
skyBind(threeResources);
