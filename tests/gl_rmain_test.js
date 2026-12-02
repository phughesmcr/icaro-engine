import { r_state } from "../src/render/r_state.ts";
// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.js");

const gl_rmain = await import("../src/render/gl_rmain.js");
const glquake = await import("../src/render/glquake.js");
const chase = await import("../src/games/quake/chase.js");
const cvar = await import("../src/core/cvar.js");
const { cl } = await import("../src/games/quake/client.js");
const view = await import("../src/games/quake/view.js");
const { TR_BindClient, cl_frame } = await import("./render_bind.js");
const { game_client_state } = await import("../src/core/game_client.ts");
const { createQuakeClient } = await import("../src/games/quake/cl_game.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("viewmodel uses the registered chase camera cvar", () => {
  let registered = cvar.Cvar_FindVar("chase_active");
  if (registered === null) {
    cvar.Cvar_RegisterVariable(chase.chase_active);
    registered = cvar.Cvar_FindVar("chase_active");
  }
  assertEqual(registered, chase.chase_active, "registered chase cvar binding");

  const oldChaseString = chase.chase_active.string;
  const oldDrawViewmodel = glquake.r_drawviewmodel.value;
  const oldDrawEntities = glquake.r_drawentities.value;
  const oldFrameViewmodel = cl_frame.drawviewmodel;
  const oldItems = cl.items;
  const oldHealth = cl.stats[0];
  const oldViewent = cl.viewent;
  const oldCurrententity = r_state.currententity;
  const oldClient = game_client_state.client;
  let modelReads = 0;

  try {
    glquake.r_drawviewmodel.value = 1;
    glquake.r_drawentities.value = 1;
    cl.items = 0;
    cl.stats[0] = 100;
    cl.viewent = {};
    Object.defineProperty(cl.viewent, "model", {
      get() {
        modelReads++;
        return null;
      },
    });

    // the client decides (V_RenderView fills the frame from V_DrawViewModel)
    cvar.Cvar_Set("chase_active", "1");
    assertEqual(view.V_DrawViewModel(), false, "chase view");
    cl_frame.drawviewmodel = view.V_DrawViewModel();
    gl_rmain.R_DrawViewModel();
    assertEqual(modelReads, 0, "chase viewmodel suppression");

    cvar.Cvar_Set("chase_active", "0");
    assertEqual(view.V_DrawViewModel(), true, "first person");
    cl_frame.drawviewmodel = view.V_DrawViewModel();
    gl_rmain.R_DrawViewModel();
    assertEqual(modelReads, 1, "first-person viewmodel lookup");

    cl.items = 524288; // IT_INVISIBILITY
    // the item check is the game's (GameClient.hidesViewModel)
    game_client_state.client = null;
    assertEqual(view.V_DrawViewModel(), true, "no game client: items ignored");
    game_client_state.client = createQuakeClient({});
    assertEqual(view.V_DrawViewModel(), false, "invisible");
    cl.items = 0;
    cl.stats[0] = 0;
    assertEqual(view.V_DrawViewModel(), false, "dead");
  } finally {
    cvar.Cvar_Set("chase_active", oldChaseString);
    glquake.r_drawviewmodel.value = oldDrawViewmodel;
    glquake.r_drawentities.value = oldDrawEntities;
    cl_frame.drawviewmodel = oldFrameViewmodel;
    cl.items = oldItems;
    cl.stats[0] = oldHealth;
    cl.viewent = oldViewent;
    r_state.currententity = oldCurrententity;
    game_client_state.client = oldClient;
  }
});
