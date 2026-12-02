import { msg_state } from "../src/core/msg_state.ts";
// Demo pause (QuakeSpasm Host_Pause_f / CL_GetDemoMessage, ericw): "pause"
// during demo playback freezes the demo instead of going to the server

await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
const client = await import("../src/core/client/client.ts");
const demo = await import("../src/core/client/cl_demo.ts");
const consolejs = await import("../src/core/console.ts");
const { TC_BindClientHost } = await import("./client_host_bind.js");
// Host_Pause_f reads cls through the ClientHost Host_Init installs
TC_BindClientHost({ CL_StopPlayback: demo.CL_StopPlayback });

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

common.Con_SetPrintFunctions(
  (
    fmt,
    ...args
  ) => (args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args)),
  () => {},
);

zone.Memory_Init();
cmd.Cbuf_Init();
cmd.Cmd_Init();
host_cmd.Host_InitCommands(quakeGame);

// A demo of two one-byte messages after the "-1\n" track line
function demoData() {
  const data = new Uint8Array(3 + 2 * 17);
  data.set([0x2d, 0x31, 0x0a]);
  const view = new DataView(data.buffer);
  for (let m = 0; m < 2; m++) {
    const at = 3 + m * 17;
    view.setInt32(at, 1, true);
    data[at + 16] = 1; // svc_nop
  }

  return data.buffer;
}

Deno.test("pause during a demo freezes it, and a second pause resumes", () => {
  const { cl, cls } = client;
  const oldMessage = msg_state.net_message;
  const message = new common.sizebuf_t();
  message.data = new Uint8Array(16);
  message.maxsize = 16;
  msg_state.net_message = message;
  try {
    demo.CL_PlayDemoFromData(demoData());
    assertEqual(cls.demoplayback, true, "playing");
    assertEqual(cls.demopaused, false, "starts unpaused");
    cls.signon = 0; // always grab until fully connected

    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    assertEqual(cls.demopaused, true, "paused");
    assertEqual(Boolean(cl.paused), true, "cl.paused shows the plaque");

    // CL_ReadFromServer has just advanced cl.time; a paused demo undoes it
    cl.oldtime = 1;
    cl.time = 1.5;
    const pos = cls.demopos;
    assertEqual(demo.CL_GetMessage(), 0, "no message while paused");
    assertEqual(cl.time, 1, "cl.time held");
    assertEqual(cls.demopos, pos, "nothing read");

    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    assertEqual(cls.demopaused, false, "resumed");
    assertEqual(Boolean(cl.paused), false, "plaque gone");
    assertEqual(demo.CL_GetMessage(), 1, "reads again");

    // stopping a paused demo clears the pause
    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    demo.CL_StopPlayback();
    assertEqual(cls.demopaused, false, "stop clears demopaused");
    assertEqual(Boolean(cl.paused), false, "stop clears cl.paused");
  } finally {
    msg_state.net_message = oldMessage;
    client.cls.demoplayback = false;
    client.cls.demodata = null;
    client.cls.state = client.ca_disconnected;
  }
});
