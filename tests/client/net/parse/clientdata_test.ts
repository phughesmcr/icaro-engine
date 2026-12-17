// parse/clientdata.ts: svc_clientdata.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../../support/assert.ts";
import { msgState } from "../../../../src/net/msg_state.ts";
import { withServerMessage } from "../../../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clParseServerMessage,
} = await import("../../../../src/client/net/parse/message.ts");
const { cl, cls } = await import("../../../../src/client/session.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const msg = await import("../../../../src/net/msg_read.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const engine_defs = await import("../../../../src/sim/limits.ts");
const protocol_defs = await import(
  "../../../../src/net/protocol/protocol_defs.ts"
);
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
await import("../../../support/client_calls.ts");
const client_host = await import("../../../../src/host/client_port.ts");
const { msgWriteByte } = msgIo;
const { clParseClientdata } = await import(
  "../../../../src/client/net/parse/clientdata.ts"
);
await import("../../../support/model_bind.ts");

Deno.test("svc_clientdata stops pitch drift during signon", () => {
  const saved = {
    signon: cls.signon,
    nodrift: cl.nodrift,
    laststop: cl.laststop,
    pitchvel: cl.pitchvel,
    time: cl.time,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    onground: cl.onground,
    inwater: cl.inwater,
    stats: Int32Array.from(cl.stats),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;

    for (
      const [signon, drifting] of [[2, false], [client_host.SIGNONS, true]]
    ) {
      cls.signon = signon;
      cl.time = 3;
      cl.laststop = 0;
      cl.nodrift = false;
      cl.pitchvel = 10;
      // bits 0: items, health, ammo, four ammo counts and the weapon
      net_framing.netMessage.cursize = 16;
      net_framing.netMessage.data.fill(0);
      msg.msgBeginReading();

      clParseClientdata(0);

      assertEqual(cl.nodrift, !drifting, "nodrift at signon " + signon);
      assertEqual(
        cl.laststop,
        drifting ? 0 : 3,
        "laststop at signon " + signon,
      );
    }
  } finally {
    cls.signon = saved.signon;
    cl.nodrift = saved.nodrift;
    cl.laststop = saved.laststop;
    cl.pitchvel = saved.pitchvel;
    cl.time = saved.time;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.onground = saved.onground;
    cl.inwater = saved.inwater;
    cl.stats.set(saved.stats);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("svc_clientdata sets the view height and ideal pitch stats a client program reads", () => {
  const saved = {
    signon: cls.signon,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    stats: Int32Array.from(cl.stats),
    statsf: Float32Array.from(cl.statsf),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cls.signon = client_host.SIGNONS;
    const parse = (bytes, bits) => {
      net_framing.netMessage.data.fill(0);
      net_framing.netMessage.data.set(bytes);
      net_framing.netMessage.cursize = 32;
      msg.msgBeginReading();
      clParseClientdata(bits);
    };

    parse([17, 5], protocol_defs.SU_VIEWHEIGHT | protocol_defs.SU_IDEALPITCH);
    assertEqual(cl.viewheight, 17, "viewheight");
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 17, "stat");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 17, "float stat");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 5, "idealpitch stat");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 5, "float stat");

    parse([], 0);
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 22, "the default");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 22, "the default f");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch f");
  } finally {
    cls.signon = saved.signon;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.stats.set(saved.stats);
    cl.statsf.set(saved.statsf);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("a message without svc_clientdata leaves cl.onground alone", () => {
  const onground = cl.onground;
  try {
    cl.onground = true;
    withServerMessage(
      (m) => msgWriteByte(m, 1), // svc_nop
      () => clParseServerMessage(),
    );
    assertEqual(cl.onground, true, "onground");
  } finally {
    cl.onground = onground;
  }
});

Deno.test("svc_playerinfo refuses a bit of PF_EXTEND's byte this revision doesn't define", async () => {
  const { clientHostCalls } = await import(
    "../../../../src/client/host_calls.ts"
  );
  const { withServerBytes } = await import(
    "../../../support/server_messages.ts"
  );
  const { clParsePlayerInfo } = await import(
    "../../../../src/client/net/parse/clientdata.ts"
  );
  const { PROTOCOL_ICARO, PF_EXTEND } = protocol_defs;
  const saved = clientHostCalls.hostError;
  const errors = [];
  clientHostCalls.hostError = (text) => {
    errors.push(text);
    throw new Error(text);
  };
  try {
    // the player, the flags with PF_EXTEND, and a byte of bit 21
    const bytes = [1, PF_EXTEND & 255, PF_EXTEND >> 8, 0x20];
    let thrown = null;
    try {
      withServerBytes(PROTOCOL_ICARO, bytes, () => {
        msg.msgBeginReading();
        clParsePlayerInfo();
      });
    } catch (e) {
      thrown = e;
    }
    assertEqual(thrown !== null, true, "an unknown bit is a host error");
    assertEqual(
      errors[0].includes("PF_EXTEND"),
      true,
      "the error names PF_EXTEND",
    );
  } finally {
    clientHostCalls.hostError = saved;
  }
});
