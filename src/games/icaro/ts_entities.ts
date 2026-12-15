// Origin: Icaro
// Icaro's TypeScript entities, the first written against the game API
// (src/game-api/entity_game.ts): trigger_ts_print, a trigger that centerprints
// its message to a client that touches it, then rearms after 2 seconds.
// docs/design/stage-7-entity-store.md, "The first TypeScript slice".

import type { EntityGame } from "../../game-api/entity_game.ts";
import { MOVETYPE_NONE } from "../../sim/edict_constants.ts";
import { SOLID_NOT, SOLID_TRIGGER } from "../../sim/limits.ts";

// QuakeC's defs.qc
const CHAN_VOICE = 2;
const ATTN_NORM = 1;

/** Registers trigger_ts_print; GameModule.install */
export function installTsEntities(api: EntityGame): void {
  let message = -1, movetype = -1, modelindex = -1, model = -1;
  const mins = new Float32Array([-16, -16, -16]);
  const maxs = new Float32Array([16, 16, 16]);
  api.onMapStart(() => {
    message = api.field("message");
    movetype = api.field("movetype");
    modelindex = api.field("modelindex");
    model = api.field("model");
  });
  const rearm = api.registerThink("ts_print_rearm", (self) => {
    api.setSolid(self, SOLID_TRIGGER);
    api.link(self, false);
  });
  const touch = api.registerTouch("ts_print_touch", (self, other) => {
    if (!api.isClient(other)) return;
    api.centerPrint(other, api.getString(self, message));
    api.sound(other, CHAN_VOICE, "misc/talk.wav", 1, ATTN_NORM);
    api.setSolid(self, SOLID_NOT);
    api.link(self, false);
    api.setThink(self, rearm);
    api.setNextThink(self, api.time() + 2);
  });
  api.registerSpawn("trigger_ts_print", (self) => {
    // here, as QuakeC precaches, so a map without one keeps its indices
    api.precacheSound("misc/talk.wav");
    const name = api.getString(self, model);
    if (name === "") {
      api.setSize(self, mins, maxs); // a point entity: a box at its origin
    } else {
      // a brush, as QuakeC's InitTrigger
      api.setModel(self, name);
      api.setFloat(self, modelindex, 0);
      api.setString(self, model, "");
    }
    api.setFloat(self, movetype, MOVETYPE_NONE);
    api.setSolid(self, SOLID_TRIGGER);
    api.link(self, false);
    api.setTouch(self, touch);
  });
}
