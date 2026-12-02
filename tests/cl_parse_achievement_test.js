import { msg_state } from "../src/core/msg_state.ts";
// svc_achievement (52), which the 2021 re-release QuakeC writes on every
// secret: the client reads and ignores its string, as Ironwail does, instead
// of stopping with "Illegible server message".

// Bootstrap the client renderer graph in its established safe import order.
await import("../src/render/gl_rsurf.js");

const { CL_ParseServerMessage } = await import(
  "../src/core/client/cl_parse.ts"
);
const { cl } = await import("../src/core/client/client.ts");
const net = await import("../src/core/net.ts");
const common = await import("../src/core/common.ts");
const {
  MSG_WriteByte,
  MSG_WriteLong,
  MSG_WriteString,
  SZ_Clear,
} = common;
const { svc_achievement, svc_updatestat } = await import(
  "../src/games/quake/protocol.js"
);
const { STAT_TOTALSECRETS } = await import("../src/games/quake/quakedef.js");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("svc_achievement is read and ignored, and the next message still parses", () => {
  const savedMessage = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
  };
  const savedCommonMessage = msg_state.net_message;
  const savedStat = cl.stats[STAT_TOTALSECRETS];

  try {
    msg_state.net_message = net.net_message; // Host_Init does this
    net.net_message.data = new Uint8Array(256);
    net.net_message.maxsize = 256;
    SZ_Clear(net.net_message);

    // multi_trigger on a secret: the achievement, then a stat update
    assertEqual(svc_achievement, 52, "svc_achievement number");
    MSG_WriteByte(net.net_message, svc_achievement);
    MSG_WriteString(net.net_message, "ACH_FIND_SECRET");
    MSG_WriteByte(net.net_message, svc_updatestat);
    MSG_WriteByte(net.net_message, STAT_TOTALSECRETS);
    MSG_WriteLong(net.net_message, 7);
    cl.stats[STAT_TOTALSECRETS] = 0;

    CL_ParseServerMessage();

    assertEqual(cl.stats[STAT_TOTALSECRETS], 7, "stat after the achievement");
  } finally {
    cl.stats[STAT_TOTALSECRETS] = savedStat;
    net.net_message.data = savedMessage.data;
    net.net_message.maxsize = savedMessage.maxsize;
    net.net_message.cursize = savedMessage.cursize;
    msg_state.net_message = savedCommonMessage;
  }
});
