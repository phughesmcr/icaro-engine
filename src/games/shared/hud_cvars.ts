// Origin: Ironwail Quake/gl_screen.c
// The HUD cvar that every game's HUD has. The Advanced menu (menu_cvars.ts) has
// its row. The running game's HUD registers it (GameClient.initScreen).

import { URL_SAFE } from "../../platform/trust.ts";

// FitzQuake/Ironwail HUD scale, in physical pixels per 320x200 pixel.
// Deviation: Ironwail defaults it to 1; 0 here keeps the automatic UI scale.
export const scr_sbarscale = {
  name: "scr_sbarscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
