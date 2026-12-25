import { assertEqual } from "../../support/assert.ts";
import { conState } from "../../../src/console/console_state.ts";
import { msgState } from "../../../src/net/msg_read.ts"; // Tests for con_logcenterprint (johnfitz/Ironwail Con_LogCenterPrint):
// centerprints echoed to the console between Quake bars.

await import("../../../src/render/world_surfaces.ts");
const cmd = await import("../../../src/console/cmd.ts");
const con = await import("../../../src/console/console.ts");
const { con_logcenterprint } = await import("../../../src/ui/screen/cvars.ts");
// The default, which every test restores
const DEFAULT_LOG = con_logcenterprint.value;
const { conClearLastCenterString, conLogCenterPrint, conQuakebar } =
  await import("../../../src/ui/screen/center_print.ts");
const { GAME_DEATHMATCH, svc_centerprint, svc_finale, svc_cutscene } =
  await import("../../../src/games/shared/protocol.ts");
const { clParseServerMessage } = await import(
  "../../../src/client/net/parse/message.ts"
);
const { cl: client_cl } = await import("../../../src/client/session.ts");
import { TC_StateTest } from "../../support/client_bind.ts";
import { stubGlobal } from "../../support/stub_global.ts";
const net_framing = await import("../../../src/net/framing.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msgIo = await import("../../../src/net/msg_write.ts");
await import("../../support/client_calls.ts");

stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the console from it
cmd.cbufInit();
cmd.cmdInit();
con.conInit();

// Console output, read back by drawing the console
const drawn = new Map<number, number[]>();
con.conSetExternals({
  drawCharacter: (x, y, c) => {
    const row = drawn.get(y) ?? [];
    row[(x >> 3) - 1] = c;
    drawn.set(y, row);
  },
  getRealtime: () => realtime,
});
let realtime = 0;

function consoleText() {
  drawn.clear();
  con.conDrawConsole(8 * 200, false);
  const rows = [...drawn].sort(([a], [b]) => a - b);
  return rows.map(([, row]) =>
    String.fromCharCode(...row.map((c) => c ?? 32)).trimEnd()
  ).join("\n");
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// screen/center_print.ts reads client.ts's cl
const FILE_STATE = {
  cl: {
    intermission: 0,
    paused: 0,
    worldmodel: null,
    time: 0,
    gametype: 0,
  },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void) =>
  TC_StateTest(name, FILE_STATE, fn);
const cl = client_cl;

// Bars and centring use min( 40, con_linewidth ); the test console is 38 wide
const W = Math.min(40, conState.conLineWidth);
const BAR = "\x1d" + "\x1e".repeat(W - 2) + "\x1f";

stateTest("con_logcenterprint 0 keeps id behaviour: nothing is logged", () => {
  try {
    con_logcenterprint.value = 0;
    conClearLastCenterString();
    con.conClearF();
    conLogCenterPrint("The Silver Key");
    if (consoleText().includes("The Silver Key")) {
      throw new Error("centerprint logged with con_logcenterprint 0");
    }
  } finally {
    con_logcenterprint.value = DEFAULT_LOG;
  }
});

stateTest(
  "con_logcenterprint 1 logs centred lines between bars, once per string",
  () => {
    try {
      con_logcenterprint.value = 1;
      cl.gametype = 0;
      conClearLastCenterString();
      con.conClearF();

      conLogCenterPrint("You got the\nSilver Key");
      let text = consoleText();
      if (count(text, BAR) !== 2) {
        throw new Error(`expected 2 bars, got:\n${text}`);
      }
      if (!text.includes("\n" + " ".repeat((W - 11) >> 1) + "You got the\n")) {
        throw new Error(`first line not centred:\n${text}`);
      }
      if (!text.includes("\n" + " ".repeat((W - 10) >> 1) + "Silver Key\n")) {
        throw new Error(`second line not centred:\n${text}`);
      }

      // duplicate ignored
      conLogCenterPrint("You got the\nSilver Key");
      text = consoleText();
      if (count(text, "Silver Key") !== 1) {
        throw new Error("duplicate centerprint logged");
      }

      // a new server clears the last string, so it logs again
      conClearLastCenterString();
      conLogCenterPrint("You got the\nSilver Key");
      if (count(consoleText(), "Silver Key") !== 2) {
        throw new Error("not logged after reset");
      }
    } finally {
      con_logcenterprint.value = DEFAULT_LOG;
    }
  },
);

stateTest("con_logcenterprint skips deathmatch unless set to 2", () => {
  try {
    cl.gametype = GAME_DEATHMATCH;
    conClearLastCenterString();
    con.conClearF();

    con_logcenterprint.value = 1;
    conLogCenterPrint("Fraglimit hit");
    if (consoleText().includes("Fraglimit hit")) {
      throw new Error("logged in deathmatch with 1");
    }

    con_logcenterprint.value = 2;
    conLogCenterPrint("Fraglimit hit");
    if (!consoleText().includes("Fraglimit hit")) {
      throw new Error("not logged in deathmatch with 2");
    }
  } finally {
    con_logcenterprint.value = DEFAULT_LOG;
    cl.gametype = 0;
  }
});

stateTest(
  "Con_Quakebar caps the bar at 40 columns and the console width",
  () => {
    // no newline when the bar fills the console line
    const bar = conQuakebar(60);
    if (bar !== BAR + (W < conState.conLineWidth ? "\n" : "")) {
      throw new Error(`unexpected bar ${JSON.stringify(bar)}`);
    }
    const short = conQuakebar(5);
    if (short !== "\x1d\x1e\x1e\x1e\x1f\n") {
      throw new Error(`unexpected short bar ${JSON.stringify(short)}`);
    }
  },
);

stateTest(
  "an empty centerprint logs one blank line, a trailing newline adds none",
  () => {
    try {
      con_logcenterprint.value = 1;
      cl.gametype = 0;
      conClearLastCenterString();
      con.conClearF();

      // QuakeC clears the centerprint with ""; Ironwail logs it as "\n".
      // Right after a reset "" matches the cleared last string, so log text first.
      conLogCenterPrint("First");
      con.conClearF();
      conLogCenterPrint("");
      let text = consoleText();
      if (!text.includes(BAR + "\n\n" + BAR)) {
        throw new Error(`no blank line between bars:\n${text}`);
      }

      con.conClearF();
      conLogCenterPrint("Hello\n");
      text = consoleText();
      if (
        !text.includes(BAR + "\n" + " ".repeat((W - 5) >> 1) + "Hello\n" + BAR)
      ) {
        throw new Error(`trailing newline not handled:\n${text}`);
      }
    } finally {
      con_logcenterprint.value = DEFAULT_LOG;
    }
  },
);

stateTest("con_logcenterprint 0 still records the last string", () => {
  try {
    cl.gametype = 0;
    conClearLastCenterString();
    con.conClearF();

    con_logcenterprint.value = 0;
    conLogCenterPrint("Recorded");
    con_logcenterprint.value = 1;
    conLogCenterPrint("Recorded");
    if (consoleText().includes("Recorded")) {
      throw new Error("string seen with 0 was not treated as a duplicate");
    }
  } finally {
    con_logcenterprint.value = DEFAULT_LOG;
  }
});

stateTest("logging clears the notify lines", () => {
  try {
    con_logcenterprint.value = 1;
    cl.gametype = 0;
    conClearLastCenterString();
    realtime = 100; // conPrint stamps notify times with it

    const notified = () => {
      drawn.clear();
      con.conDrawNotify();
      return drawn.size;
    };

    con.conPrintf("notify me\n");
    if (notified() === 0) {
      throw new Error("test setup: Con_Printf drew no notify line");
    }
    conLogCenterPrint("Cleared");
    if (notified() !== 0) throw new Error("notify lines left after logging");
  } finally {
    con_logcenterprint.value = DEFAULT_LOG;
    realtime = 0;
  }
});

// At the default, 1, as in QuakeSpasm and Ironwail
stateTest("svc_centerprint, svc_finale and svc_cutscene are logged", () => {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommon = msgState.netMessage;
  const savedIntermission = client_cl.intermission;
  try {
    cl.gametype = 0;
    conClearLastCenterString();
    con.conClearF();

    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;
    sizebuf.szClear(net_framing.netMessage);
    msgIo.msgWriteByte(net_framing.netMessage, svc_centerprint);
    msgIo.msgWriteString(net_framing.netMessage, "Parsed centerprint");
    msgIo.msgWriteByte(net_framing.netMessage, svc_finale);
    msgIo.msgWriteString(net_framing.netMessage, "Parsed finale");
    msgIo.msgWriteByte(net_framing.netMessage, svc_cutscene);
    msgIo.msgWriteString(net_framing.netMessage, "Parsed cutscene");
    clParseServerMessage();

    const text = consoleText();
    for (
      const s of ["Parsed centerprint", "Parsed finale", "Parsed cutscene"]
    ) {
      if (!text.includes(s)) throw new Error(`${s} not logged:\n${text}`);
    }
  } finally {
    con_logcenterprint.value = DEFAULT_LOG;
    client_cl.intermission = savedIntermission;
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = savedCommon;
  }
});

// The 2021 rerelease centerprint word wrap (Ironwail scrGetCenterPrintWrapLimit
// and scrCenterPrint with scr_usekfont). The expected strings were worked out
// by hand from Ironwail's C, not taken from the port's output.

const { drawSetExternals, scrGetConHeight, scrSetConHeight } = await import(
  "../../../src/ui/canvas.ts"
);
const { scr_usekfont } = await import("../../../src/ui/screen/cvars.ts");
const { scrCenterPrint, scrGetCenterPrintWrapLimit, scrGetCenterString } =
  await import("../../../src/ui/screen/center_print.ts");

// Sets the physical size with a UI scale of 1, so the centerprint canvas is
// width units wide; returns a restore function
function useScreen(width: number, height: number): () => void {
  const savedConHeight = scrGetConHeight();
  drawSetExternals({ vid: { width, height } });
  scrSetConHeight(height);
  return () => {
    drawSetExternals({ vid: { width: 640, height: 480 } });
    scrSetConHeight(savedConHeight);
  };
}

stateTest(
  "SCR_GetCenterPrintWrapLimit is 40 to 50 columns, a quarter of the way to the screen width",
  () => {
    for (
      const [width, height, cols] of [
        [320, 200, 40],
        [400, 300, 42], // LERP( 320, 400, 0.25 ) = 340
        [640, 480, 50],
        [4000, 480, 50], // clamped at 400
      ]
    ) {
      const restore = useScreen(width, height);
      try {
        assertEqual(scrGetCenterPrintWrapLimit(), cols, `${width} wide`);
      } finally {
        restore();
      }
    }
  },
);

stateTest("SCR_CenterPrint wraps only when scr_usekfont is set", () => {
  const restore = useScreen(320, 200); // 40 columns
  const saved = scr_usekfont.value;
  const text = "You need the gold key to open this door, " +
    "and the silver key to open the other one";

  try {
    scr_usekfont.value = 0;
    scrCenterPrint(text);
    let center = scrGetCenterString();
    assertEqual(center.text, text, "id behaviour: unchanged");
    assertEqual(center.lines, 1, "one line");

    scr_usekfont.value = 1;
    scrCenterPrint(text + "\nSecond line");
    center = scrGetCenterString();
    assertEqual(
      center.text,
      "You need the gold key to open this door,\n" +
        "and the silver key to open the other one\n" +
        "Second line",
      "wrapped at 40",
    );
    assertEqual(center.lines, 3, "lines counted on the wrapped string");
  } finally {
    scr_usekfont.value = saved;
    restore();
  }
});
