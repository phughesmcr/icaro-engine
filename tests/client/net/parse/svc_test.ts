// parse/svc.ts: achievements, light styles, stats, names and the view.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";
import { msgState } from "../../../../src/net/msg_state.ts";
import {
  expectHostError,
  withServerBytes,
  withServerMessage,
} from "../../../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clParseServerMessage,
} = await import("../../../../src/client/net/parse/message.ts");
const { cl, cls } = await import("../../../../src/client/session.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const sizebuf = await import("../../../../src/net/sizebuf.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
await import("../../../support/client_calls.ts");
const {
  PROTOCOL_ICARO,
} = await import("../../../../src/games/shared/protocol.ts");
const client = await import("../../../../src/client/session.ts");
const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong, msgWriteString } = msgIo;
const { svc_achievement, svc_updatestat } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const { STAT_TOTALSECRETS } = await import(
  "../../../../src/games/quake/constants.ts"
);
const { svc_lightstyle } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const {
  svc_updatename,
} = await import("../../../../src/net/protocol/protocol_defs.ts");
await import("../../../support/model_bind.ts");

Deno.test("svc_achievement is read and ignored, and the next message still parses", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedStat = cl.stats[STAT_TOTALSECRETS];

  try {
    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(256);
    net_framing.netMessage.maxsize = 256;
    szClear(net_framing.netMessage);

    // multi_trigger on a secret: the achievement, then a stat update
    assertEqual(svc_achievement, 52, "svc_achievement number");
    msgWriteByte(net_framing.netMessage, svc_achievement);
    msgWriteString(net_framing.netMessage, "ACH_FIND_SECRET");
    msgWriteByte(net_framing.netMessage, svc_updatestat);
    msgWriteByte(net_framing.netMessage, STAT_TOTALSECRETS);
    msgWriteLong(net_framing.netMessage, 7);
    cl.stats[STAT_TOTALSECRETS] = 0;

    clParseServerMessage();

    assertEqual(cl.stats[STAT_TOTALSECRETS], 7, "stat after the achievement");
  } finally {
    cl.stats[STAT_TOTALSECRETS] = savedStat;
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
  }
});

Deno.test("svc_lightstyle stores a style past 63", () => {
  const map = client.clLightstyle[255].map;
  try {
    withServerMessage(
      (m) => {
        msgWriteByte(m, svc_lightstyle);
        msgWriteByte(m, 255);
        msgWriteString(m, "mz");
      },
      () => clParseServerMessage(),
    );
    assertEqual(client.clLightstyle[255].map, "mz", "map");
    assertEqual(client.clLightstyle[255].length, 2, "length");
  } finally {
    client.clLightstyle[255].map = map;
    client.clLightstyle[255].length = map.length;
  }
});

Deno.test("a bad svc_updatestat index is a Host_Error", () => {
  const savedState = cls.state;
  try {
    // every byte is a stat (MAX_CL_STATS 256), so only a cut message is bad
    withServerMessage(
      (m) => {
        msgWriteByte(m, svc_updatestat);
      },
      () =>
        expectHostError(
          () => clParseServerMessage(),
          "svc_updatestat: -1 is invalid",
        ),
    );
  } finally {
    cls.state = savedState;
  }
});

Deno.test("stat 15 is the items outside PROTOCOL_ICARO", () => {
  const ping = cl.serverPing;
  const items = cl.stats[15];
  try {
    // svc_updatestat 15, 4097
    withServerBytes(15, [3, 15, 1, 16, 0, 0], () => {
      cl.serverPing = 0;
      clParseServerMessage();
      assertEqual(cl.stats[15], 4097, "stats[15]");
      assertEqual(cl.serverPing, 0, "server_ping");
    });
  } finally {
    cl.serverPing = ping;
    cl.stats[15] = items;
  }
});

// svc_setview [short], then svc_damage: armor, blood and three zero coords
const setviewThenDamage = (
  lo,
  hi,
) => [5, lo, hi, 19, 5, 10, ...Array(6).fill(0)];

Deno.test("svc_setview refuses a number no entity can have", () => {
  for (
    const [lo, hi, num] of [[0xff, 0x7f, 32767], [0xff, 0xff, -1]]
  ) {
    withServerBytes(15, setviewThenDamage(lo, hi), () =>
      expectHostError(
        () => clParseServerMessage(),
        "svc_setview: " + num + " is an invalid entity number",
      ));
  }
});

Deno.test("svc_setview may name an entity no update has reached yet", () => {
  withServerBytes(15, setviewThenDamage(0x88, 0x13), () => {
    clParseServerMessage(); // vParseDamage reads the entity's origin
    assertEqual(cl.viewentity, 5000, "view entity");
    assert(client.clEntities[5000] !== undefined, "no entity 5000");
  });
});

Deno.test("the first svc_setview names the local player, a later one a camera", () => {
  // svc_setview 1, svc_setview 5000
  withServerBytes(15, [5, 1, 0, 5, 0x88, 0x13], () => {
    cl.playerentity = 0;
    clParseServerMessage();
    assertEqual(cl.viewentity, 5000, "view entity");
    assertEqual(cl.playerentity, 1, "player entity");
  });
});

Deno.test("svc_updatename and svc_lightstyle keep QuakeSpasm's 31 and 63 characters", () => {
  const saved = { maxclients: cl.maxclients, scores: cl.scores };
  const savedStyle = {
    map: client.clLightstyle[5].map,
    length: client.clLightstyle[5].length,
  };
  try {
    cl.maxclients = 1;
    cl.scores = [new client.Scoreboard()];
    const name = "n".repeat(31);
    const style = "m".repeat(63);
    withServerBytes(PROTOCOL_ICARO, [], () => {
      szClear(net_framing.netMessage);
      msgWriteByte(net_framing.netMessage, svc_updatename);
      msgWriteByte(net_framing.netMessage, 0);
      msgWriteString(net_framing.netMessage, name + "xyz");
      msgWriteByte(net_framing.netMessage, svc_lightstyle);
      msgWriteByte(net_framing.netMessage, 5);
      msgWriteString(net_framing.netMessage, style + "z".repeat(500));
      clParseServerMessage();
    });
    assertEqual(cl.scores[0].name, name, "name");
    assertEqual(client.clLightstyle[5].map, style, "lightstyle");
    assertEqual(client.clLightstyle[5].length, 63, "lightstyle length");

    // shorter ones are kept whole
    withServerBytes(PROTOCOL_ICARO, [], () => {
      szClear(net_framing.netMessage);
      msgWriteByte(net_framing.netMessage, svc_updatename);
      msgWriteByte(net_framing.netMessage, 0);
      msgWriteString(net_framing.netMessage, "player");
      msgWriteByte(net_framing.netMessage, svc_lightstyle);
      msgWriteByte(net_framing.netMessage, 5);
      msgWriteString(net_framing.netMessage, "amza");
      clParseServerMessage();
    });
    assertEqual(cl.scores[0].name, "player", "short name");
    assertEqual(client.clLightstyle[5].map, "amza", "short lightstyle");
  } finally {
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
    client.clLightstyle[5].map = savedStyle.map;
    client.clLightstyle[5].length = savedStyle.length;
  }
});
