// Bootstrap the renderer's existing circular module graph in its safe order.
import { assertEqual } from "./assert.js";
await import("../src/render/gl_rsurf.ts");

const cmd = await import("../src/core/cmd.ts");
const { CL_Init } = await import("../src/core/client/cl_main.ts");

Deno.test("client initialization registers all demo commands", () => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  CL_Init();

  for (const command of ["record", "stop", "playdemo", "timedemo"]) {
    assertEqual(
      cmd.Cmd_Exists(command),
      true,
      `${command} command registration`,
    );
  }
});
