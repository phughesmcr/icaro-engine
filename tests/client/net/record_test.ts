// record.ts: what a recording holds, read back the way QuakeSpasm and Ironwail
// read it. The decoder below follows QuakeSpasm's CL_ParseUpdate,
// CL_ParseBaseline, CL_ParseClientdata and CL_ParseServerMessage, with the
// command numbers written out, so it does not share a mistake with Icaro's
// own reader.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import { makeModel } from "../../support/render_fakes.ts";
import { required } from "../../support/required.ts";
import { withServerBytes } from "../../support/server_messages.ts";
import type { Entity } from "../../../src/sim/entity_types.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import { SV_SERVERINFO_SIZE } from "../../../src/sim/serverinfo.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { clParseServerMessage } = await import(
  "../../../src/client/net/parse/message.ts"
);
const { cl, cls } = await import("../../../src/client/session.ts");
const { TC_InitClMain } = await import("../../support/client_bind.ts");
await TC_InitClMain();
await import("../../support/client_calls.ts");
await import("../../support/model_bind.ts");
const protocol = await import("../../../src/net/protocol/protocol_defs.ts");
const { PROTOCOL_ICARO } = await import(
  "../../../src/games/shared/protocol.ts"
);
const { SIGNONS } = await import("../../../src/host/client_port.ts");
const { clResetPrediction } = await import(
  "../../../src/client/predict/prediction.ts"
);
const rec = await import("../../../src/client/net/record.ts");
const { gameClientState } = await import("../../../src/host/game_client.ts");
const { msgReadByte, msgReadCoord, msgReadShort } = await import(
  "../../../src/net/msg_read.ts"
);

const teLog: string[] = [];

// The game's temp entities read each one's bytes and draw nothing.
gameClientState.tempEntities = {
  init() {},
  update() {},
  spawn: () => false,
  parse() {
    const type = msgReadByte();
    const logged = [type];
    const coords = type === 5 || type === 6 || type === 9 || type === 13 ?
      6 :
      3;
    if (coords === 6) msgReadShort();
    for (let i = 0; i < coords; i++) logged.push(msgReadCoord());
    if (type === 12) {
      logged.push(msgReadByte(), msgReadByte());
    }
    teLog.push(logged.join(" "));
  },
};

const {
  PE_ANGLE2,
  PE_ALPHA,
  PE_COLORMAP,
  PE_EFFECTS,
  PE_FRAME,
  PE_FRAME2,
  PE_MODEL,
  PE_MOREBITS,
  PE_ORIGIN1,
  PE_ORIGIN3,
  PE_REMOVE,
  PE_SKIN,
  PE_SOLID,
  PF_ALPHA,
  PF_COMMAND,
  PF_EFFECTS,
  PF_FRAME,
  PF_MODEL,
  PF_ORIGIN1,
  PF_ORIGIN2,
  PF_ORIGIN3,
  PF_SKINNUM,
  CM_ANGLE1,
  CM_ANGLE2,
  PS_NOLERP,
  PE_EXTEND2,
  PF_EXTEND,
  PF_LERPFINISH,
  PF_SCALE,
  PE_LERPFINISH,
  PE_SCALE,
  PE_TAGINFO,
  momentToWire,
  SU_ACTIVEWEAPON,
  SU_AMMO,
  SU_ARMOR,
  SU_CELLS,
  SU_EXTEND1,
  SU_HEALTH,
  SU_ICARO_WEAPONALPHA,
  SU_ITEMS,
  SU_NAILS,
  SU_ROCKETS,
  SU_SHELLS,
  SU_ONGROUND,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPONFRAME,
} = protocol;

// ---- what both engines read, by number (QuakeSpasm and Ironwail protocol.h,
// and the cases of CL_ParseServerMessage in each)
const BOTH_READ = new Set([
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  16,
  17,
  18,
  19,
  20,
  22,
  23,
  24,
  25,
  26,
  27,
  28,
  29,
  30,
  31,
  32,
  33,
  34,
  37,
  40,
  41,
  42,
  43,
  44,
  52,
  56,
]);
const TE_BOTH_READ = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

// ---- a reader of 999 with INT32COORD and SHORTANGLE, after QuakeSpasm

class Reader {
  private readonly b: Uint8Array;
  private readonly v: DataView;
  /** Where the next read starts */
  p: number;

  constructor(bytes: Uint8Array, at: number) {
    this.b = bytes;
    this.p = at;
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }
  byte() {
    return this.b[this.p++];
  }
  char() {
    const c = this.b[this.p++];
    return c > 127 ? c - 256 : c;
  }
  short() {
    const v = this.v.getInt16(this.p, true);
    this.p += 2;
    return v;
  }
  long() {
    const v = this.v.getInt32(this.p, true);
    this.p += 4;
    return v;
  }
  float() {
    const v = this.v.getFloat32(this.p, true);
    this.p += 4;
    return v;
  }
  coord() {
    return this.long() / 16;
  }
  angle() {
    return this.short() * (360 / 65536);
  }
  string() {
    let s = "";
    for (let c = this.byte(); c !== 0; c = this.byte()) {
      s += String.fromCharCode(c);
    }
    return s;
  }
}

/** An entity's fields, in a baseline or an update */
interface EntityFields {
  model: number;
  frame: number;
  colormap: number;
  skin: number;
  effects: number;
  origin: number[];
  angles: number[];
  alpha: number;
  scale: number;
}

/** CL_EntityNum's defaults, for an entity with no baseline */
const blankEntity = (): EntityFields => ({
  model: 0,
  frame: 0,
  colormap: 0,
  skin: 0,
  effects: 0,
  origin: [0, 0, 0],
  angles: [0, 0, 0],
  alpha: 0,
  scale: 16,
});

/** CL_ParseBaseline, version 1 or 2 */
function readBaseline(r: Reader, version: 1 | 2): EntityFields {
  const bits = version === 2 ? r.byte() : 0;
  const e = blankEntity();
  e.model = bits & 1 ? r.short() & 0xffff : r.byte();
  e.frame = bits & 2 ? r.short() & 0xffff : r.byte();
  e.colormap = r.byte();
  e.skin = r.byte();
  for (let i = 0; i < 3; i++) {
    e.origin[i] = r.coord();
    e.angles[i] = r.angle();
  }
  e.alpha = bits & 4 ? r.byte() : 0;
  e.scale = bits & 8 ? r.byte() : 16;
  return e;
}

/** One entity as CL_ParseUpdate leaves it */
function readUpdate(
  r: Reader,
  cmd: number,
  baselines: Map<number, EntityFields>,
) {
  let bits = cmd & 127;
  if (bits & 1) bits |= r.byte() << 8; // U_MOREBITS
  if (bits & 0x8000) bits |= r.byte() << 16; // U_EXTEND1
  if (bits & 0x800000) bits |= r.byte() << 24; // U_EXTEND2
  const num = bits & 0x4000 ? r.short() : r.byte();
  const base = baselines.get(num) ?? blankEntity();
  const e = { ...blankEntity(), num, step: false, lerpfinish: 0 };
  e.model = bits & 0x400 ? r.byte() : base.model;
  e.frame = bits & 0x40 ? r.byte() : base.frame;
  e.colormap = bits & 0x800 ? r.byte() : base.colormap;
  e.skin = bits & 0x1000 ? r.byte() : base.skin;
  e.effects = bits & 0x2000 ? r.byte() : base.effects;
  e.origin[0] = bits & 2 ? r.coord() : base.origin[0];
  e.angles[0] = bits & 0x100 ? r.angle() : base.angles[0];
  e.origin[1] = bits & 4 ? r.coord() : base.origin[1];
  e.angles[1] = bits & 0x10 ? r.angle() : base.angles[1];
  e.origin[2] = bits & 8 ? r.coord() : base.origin[2];
  e.angles[2] = bits & 0x200 ? r.angle() : base.angles[2];
  e.step = (bits & 0x20) !== 0; // U_STEP
  e.alpha = bits & 0x10000 ? r.byte() : base.alpha;
  e.scale = bits & 0x100000 ? r.byte() : base.scale;
  if (bits & 0x20000) e.frame = (e.frame & 0xff) | (r.byte() << 8);
  if (bits & 0x40000) e.model = (e.model & 0xff) | (r.byte() << 8);
  e.lerpfinish = bits & 0x80000 ? r.byte() : 0;
  return e;
}

/** CL_ParseClientdata */
function readClientdata(r: Reader) {
  let bits = r.short() & 0xffff;
  if (bits & 0x8000) bits |= r.byte() << 16;
  if (bits & 0x800000) bits |= r.byte() << 24;
  const viewheight = bits & 1 ? r.char() : 22;
  const idealpitch = bits & 2 ? r.char() : 0;
  const punch = [0, 0, 0];
  const velocity = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    punch[i] = bits & (4 << i) ? r.char() : 0;
    velocity[i] = bits & (32 << i) ? r.char() * 16 : 0;
  }
  // read in the order written here
  const d = {
    bits,
    viewheight,
    idealpitch,
    punch,
    velocity,
    items: r.long(),
    onground: (bits & 0x400) !== 0,
    inwater: (bits & 0x800) !== 0,
    weaponframe: bits & 0x1000 ? r.byte() : 0,
    armor: bits & 0x2000 ? r.byte() : 0,
    weapon: bits & 0x4000 ? r.byte() : 0,
    health: r.short(),
    ammo: r.byte(),
    shells: r.byte(),
    nails: r.byte(),
    rockets: r.byte(),
    cells: r.byte(),
    activeweapon: r.byte(),
    weaponalpha: 0,
  };
  if (bits & 0x10000) d.weapon |= r.byte() << 8;
  if (bits & 0x20000) d.armor |= r.byte() << 8;
  if (bits & 0x40000) d.ammo |= r.byte() << 8;
  if (bits & 0x80000) d.shells |= r.byte() << 8;
  if (bits & 0x100000) d.nails |= r.byte() << 8;
  if (bits & 0x200000) d.rockets |= r.byte() << 8;
  if (bits & 0x400000) d.cells |= r.byte() << 8;
  if (bits & 0x1000000) d.weaponframe |= r.byte() << 8;
  d.weaponalpha = bits & 0x2000000 ? r.byte() : 0;
  return d;
}

/** The length of a temporary entity, by CL_ParseTEnt's cases */
function readTempEntity(r: Reader): number {
  const type = r.byte();
  switch (type) {
    case 0:
    case 1:
    case 2:
    case 3:
    case 4:
    case 7:
    case 8:
    case 10:
    case 11:
      for (let i = 0; i < 3; i++) r.coord();
      break;
    case 5:
    case 6:
    case 9:
    case 13:
      r.short();
      for (let i = 0; i < 6; i++) r.coord();
      break;
    case 12:
      for (let i = 0; i < 3; i++) r.coord();
      r.byte();
      r.byte();
      break;
    default:
      throw new Error("temporary entity " + type + " stops the game");
  }
  return type;
}

/** One message of a recording: its commands, and what some of them held */
interface DemoMessage {
  cmds: number[];
  entities: Map<number, ReturnType<typeof readUpdate>>;
  time: number | null;
  tes: number[];
  stat?: boolean;
  setview?: number;
  soundOrigin?: number[];
  stuff?: string[];
  setangle?: number[];
  serverinfo?: { protocol: number; flags: number };
  lightstyle?: number;
  names?: string[];
  frags?: number[];
  clientdata?: ReturnType<typeof readClientdata>;
  stopsounds?: number[];
  staticScales?: number[];
  statics?: number;
  signon?: number;
}

/**
 * Reads a whole recording: the messages, each as its commands and the entities
 * its fast updates name. Throws at a command number not in BOTH_READ, as
 * both engines stop at one.
 */
function readDemo(bytes: Uint8Array): DemoMessage[] {
  let at = bytes.indexOf(10) + 1; // the track line
  const messages: DemoMessage[] = [];
  const baselines = new Map<number, EntityFields>();
  while (at < bytes.length) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + at).getInt32(
      0,
      true,
    );
    assert(size > 0 && size <= 64000, "message size " + size);
    const end = at + 16 + size;
    const r = new Reader(bytes, at + 16);
    const m: DemoMessage = {
      cmds: [],
      entities: new Map(),
      time: null,
      tes: [],
    };
    while (r.p < end) {
      const cmd = r.byte();
      if (cmd & 128) {
        const e = readUpdate(r, cmd, baselines);
        m.entities.set(e.num, e);
        m.cmds.push(128);
        continue;
      }
      assert(BOTH_READ.has(cmd), "command " + cmd + " is not read by both");
      m.cmds.push(cmd);
      switch (cmd) {
        case 2:
        case 1:
        case 27:
        case 28:
        case 30:
        case 33:
        case 40:
          break;
        case 3:
          r.byte();
          r.long();
          m.stat = true;
          break;
        case 5:
          m.setview = r.short();
          break;
        case 6: {
          const mask = r.byte();
          if (mask & 1) r.byte();
          if (mask & 2) r.byte();
          if (mask & 8) {
            r.short();
            r.byte();
          } else r.short();
          if (mask & 16) r.short();
          else r.byte();
          m.soundOrigin = [r.coord(), r.coord(), r.coord()];
          assert((mask & ~0x1b) === 0, "sound flags " + mask);
          break;
        }
        case 7:
          m.time = r.float();
          break;
        case 8:
        case 26:
        case 31:
        case 34:
        case 37:
        case 52:
          r.string();
          break;
        case 9:
          (m.stuff ??= []).push(r.string());
          break;
        case 10:
          m.setangle = [r.angle(), r.angle(), r.angle()];
          break;
        case 11:
          m.serverinfo = { protocol: r.long(), flags: r.long() };
          r.byte();
          r.byte();
          r.string();
          while (r.string() !== "");
          while (r.string() !== "");
          break;
        case 12:
          m.lightstyle = r.byte();
          assert(m.lightstyle < 64, "light style");
          r.string();
          break;
        case 13:
          assert(r.byte() < 16, "slot");
          (m.names ??= []).push(r.string());
          break;
        case 14:
          assert(r.byte() < 16, "slot");
          (m.frags ??= []).push(r.short());
          break;
        case 15:
          m.clientdata = readClientdata(r);
          break;
        case 16:
          (m.stopsounds ??= []).push(r.short());
          break;
        case 17:
          assert(r.byte() < 16, "slot");
          r.byte();
          break;
        case 18:
          for (let i = 0; i < 3; i++) r.coord();
          for (let i = 0; i < 3; i++) r.char();
          r.byte();
          r.byte();
          break;
        case 19:
          r.byte();
          r.byte();
          for (let i = 0; i < 3; i++) r.coord();
          break;
        case 20:
          readBaseline(r, 1);
          break;
        case 22: {
          const n = r.short();
          baselines.set(n, readBaseline(r, 1));
          break;
        }
        case 42: {
          const n = r.short();
          baselines.set(n, readBaseline(r, 2));
          break;
        }
        case 43:
          (m.staticScales ??= []).push(readBaseline(r, 2).scale);
          m.statics = (m.statics ?? 0) + 1;
          break;
        case 23:
          m.tes.push(readTempEntity(r));
          break;
        case 24:
        case 25:
          m.signon = r.byte();
          break;
        case 29:
          for (let i = 0; i < 3; i++) r.coord();
          r.byte();
          r.byte();
          r.byte();
          break;
        case 32:
          r.byte();
          r.byte();
          break;
        case 41:
          r.byte();
          r.byte();
          r.byte();
          r.byte();
          r.short();
          break;
        case 44:
          for (let i = 0; i < 3; i++) r.coord();
          r.short();
          r.byte();
          r.byte();
          break;
        case 56: {
          const mask = r.byte();
          if (mask & 16) r.short();
          else r.byte();
          break;
        }
        default:
          throw new Error("command " + cmd + " has no reader here");
      }
    }
    assertEqual(r.p, end, "a message's length");
    messages.push(m);
    at = end;
  }
  return messages;
}

// ---- Icaro's side: bytes of a server's message

function writer() {
  const b: number[] = [];
  return {
    b,
    byte: (v: number) => b.push(v & 255),
    short: (v: number) => b.push(v & 255, (v >> 8) & 255),
    long: (v: number) =>
      b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24),
    coord: (v: number) => {
      const d = new DataView(new ArrayBuffer(4));
      d.setFloat32(0, v, true);
      for (let i = 0; i < 4; i++) b.push(d.getUint8(i));
    },
    float: (v: number) => {
      const d = new DataView(new ArrayBuffer(4));
      d.setFloat32(0, v, true);
      for (let i = 0; i < 4; i++) b.push(d.getUint8(i));
    },
    str: (s: string) => {
      for (const c of s) b.push(c.charCodeAt(0));
      b.push(0);
    },
  };
}

type Writer = ReturnType<typeof writer>;
type Write = (w: Writer) => void;

function parse(bytes: number[]) {
  withServerBytes(PROTOCOL_ICARO, bytes, () => clParseServerMessage());
}

let sequence = 0;

/** A player as svc_playerinfo sends it */
interface PlayerInfo {
  slot: number;
  origin: number[];
  frame: number;
  cmdangles: number[];
  model: number;
  skin: number;
  effects: number;
  alpha: number;
  scale?: number;
  lerp?: number;
}

/** An entity of svc_packetentities: `write` writes what follows its number */
interface PacketEntity {
  num: number;
  remove?: boolean;
  write: Write;
}

/** One datagram: svc_time, the players' infos, then the packet entities */
function snapshot(
  time: number,
  players: PlayerInfo[],
  entities: PacketEntity[],
  before: Write = () => {},
) {
  const w = writer();
  w.byte(protocol.svc_time);
  w.float(time);
  w.byte(protocol.svc_serversequence);
  w.long(++sequence);
  w.byte(0); // no base
  before(w);
  for (const p of players) {
    // revision 21, a full snapshot: every field sent, in bit order
    w.byte(protocol.svc_playerinfo);
    w.byte(p.slot);
    const ext = (p.scale !== undefined ? PF_SCALE : 0) |
      (p.lerp !== undefined ? PF_LERPFINISH : 0);
    w.short(
      PF_ORIGIN1 | PF_ORIGIN2 | PF_ORIGIN3 | PF_FRAME | PF_COMMAND |
        PF_EFFECTS | PF_MODEL | PF_SKINNUM | PF_ALPHA |
        (ext !== 0 ? PF_EXTEND : 0),
    );
    if (ext !== 0) w.byte(ext >> 16);
    for (const c of p.origin) w.float(c);
    w.short(p.frame);
    w.byte(CM_ANGLE1 | CM_ANGLE2);
    w.short(Math.round(p.cmdangles[0] * 65536 / 360));
    w.short(Math.round(p.cmdangles[1] * 65536 / 360));
    w.long(p.effects);
    w.short(p.model);
    w.byte(p.skin);
    w.byte(p.alpha);
    if (p.scale !== undefined) w.byte(p.scale);
    if (p.lerp !== undefined) w.short(momentToWire(p.lerp));
  }
  w.byte(protocol.svc_packetentities);
  for (const e of entities) {
    w.short(e.num | (e.remove ? PE_REMOVE : 0));
    e.write(w);
  }
  w.short(0);
  parse(w.b);
  captureLive(time);
}

type Baseline =
  & Omit<EntityFields, "alpha" | "effects" | "scale">
  & Partial<Pick<EntityFields, "alpha" | "scale">>;

/** The bytes of a baseline or a static, as the server writes them */
function delta(e: Baseline): Uint8Array {
  const state = new EntityState();
  state.modelindex = e.model;
  state.frame = e.frame;
  state.colormap = e.colormap;
  state.skin = e.skin;
  state.alpha = e.alpha ?? 0;
  if (e.scale) state.scale = e.scale;
  for (let i = 0; i < 3; i++) {
    state.origin[i] = e.origin[i];
    state.angles[i] = e.angles[i];
  }
  const msg = new SizeBuf();
  szAlloc(msg, SV_DELTA_MAX_BYTES);
  svWriteDeltaFromNull(state, msg);
  return msg.data.subarray(0, msg.cursize);
}

/** A baseline as the server writes it (svc_icaro_baseline) */
function baseline(num: number, e: Baseline) {
  const w = writer();
  w.byte(protocol.svc_icaro_baseline);
  w.short(num);
  w.b.push(...delta(e));
  parse(w.b);
}

type Recording = NonNullable<ReturnType<typeof rec.recEnd>>;

/** Records what fn parses; pre, when given, is what came before it */
function withRecording(
  fn: () => void,
  pre: (() => void) | null = null,
): Recording {
  const saved = {
    signon: cls.signon,
    state: cls.state,
    max: cl.maxclients,
    player: cl.playerentity,
    view: cl.viewentity,
    angles: new Float32Array(cl.viewangles),
  };
  let finished: Recording | null = null;
  clResetPrediction();
  try {
    cls.signon = SIGNONS;
    cl.maxclients = 2;
    cl.playerentity = 1;
    cl.viewentity = 1;
    cl.viewangles.set([30, 90, 0]);
    sequence = 0;
    if (pre !== null) pre();
    rec.recBegin("t.dem", -1, pre !== null);
    fn();
  } finally {
    finished = rec.recEnd();
    cls.signon = saved.signon;
    cls.state = saved.state;
    cl.maxclients = saved.max;
    cl.playerentity = saved.player;
    cl.viewentity = saved.view;
    cl.viewangles.set(saved.angles);
    clResetPrediction();
  }
  assertExists(finished, "no recording");
  return finished;
}

const angle16 = (a: number) => Math.round(a * 65536 / 360) & 65535;
// a signed short, as QuakeSpasm reads it, taken as an angle in [0, 360)
const fromAngle16 = (a: number) =>
  (((angle16(a) << 16) >> 16) * (360 / 65536) + 360) % 360;
const norm = (a: number) => (a + 360) % 360;

Deno.test("a snapshot's entities are what QuakeSpasm's CL_ParseUpdate makes of them", () => {
  const demo = withRecording(() => {
    baseline(5, {
      model: 3,
      frame: 1,
      colormap: 0,
      skin: 0,
      origin: [8, 16, 24],
      angles: [0, 90, 0],
      alpha: 0,
    });
    baseline(300, {
      model: 4,
      frame: 0,
      colormap: 0,
      skin: 0,
      origin: [-8, 0, 40],
      angles: [0, 0, 0],
      alpha: 0,
    });
    snapshot(1, [
      {
        slot: 0,
        origin: [100, 200, 300.125],
        frame: 7,
        cmdangles: [0, 0, 0],
        model: 9,
        skin: 1,
        effects: 0x1ff, // more than a byte: 999 keeps the low 8 bits
        alpha: 0,
      },
      {
        slot: 1,
        origin: [-50, 60, 70],
        frame: 300,
        cmdangles: [-45, 270, 0],
        model: 9,
        skin: 2,
        effects: 4,
        alpha: 128,
        scale: 48, // PF_SCALE
        lerp: 1 + 100 / 255, // PF_LERPFINISH
      },
    ], [
      {
        num: 5,
        write: (w) => {
          w.byte(
            (PE_MODEL | PE_FRAME | PE_COLORMAP | PE_SKIN | PE_EFFECTS |
                  PE_ORIGIN1 | PE_ANGLE2 | PE_SOLID | PE_ALPHA | PE_FRAME2) &
                255 |
              PE_MOREBITS,
          );
          w.byte(
            (PE_MODEL | PE_COLORMAP | PE_SKIN | PE_EFFECTS | PE_SOLID |
              PE_ALPHA | PE_FRAME2 | PE_EXTEND2) >> 8,
          );
          w.byte((PE_SCALE | PE_LERPFINISH) >> 16);
          w.short(300); // a model past a byte: U_MODEL2
          w.byte(0x2c); // frame 0x12c, with PE_FRAME2's 1 after
          w.byte(2); // a colormap, a player's number
          w.byte(3);
          w.long(0x21); // EF_ADDITIVE is not in 999's byte: dropped
          w.coord(12.5);
          w.short(32768); // 180 degrees
          w.byte(PS_NOLERP);
          w.byte(77);
          w.byte(1);
          w.byte(32); // scale 2
          w.short(momentToWire(1 + 128 / 255)); // 128/255 s after the datagram
        },
      },
      {
        num: 300,
        write: (w) => {
          w.byte(PE_MOREBITS);
          w.byte(0);
        },
      },
    ]);
    // no model: not an entity to show; the same time: not written again
    snapshot(1, [], [], () => {});
    snapshot(2, [], [{
      num: 300,
      write: (w) => {
        w.byte(PE_ORIGIN3 | PE_MOREBITS);
        w.byte(0);
        w.coord(41);
      },
    }]);
  });
  const msgs = readDemo(demo.data);
  const snaps = msgs.filter((m) => m.time !== null);
  assertEqual(snaps.length, 2, "a snapshot for each time, none repeated");
  assertEqual(snaps[0].time, 1, "first time");
  assertEqual(snaps[1].time, 2, "second time");
  assertEqual(msgs[msgs.length - 1].cmds.join(), "2", "ends with a disconnect");
  for (const m of snaps) {
    assertEqual(m.cmds[0], 7, "svc_time comes first");
  }

  const s = snaps[0].entities;
  assertEqual(
    [...s.keys()].sort((a, b) => a - b).join(),
    "1,2,5,300",
    "entities",
  );
  const e5 = required(s.get(5));
  assertEqual(e5.model, 300, "model, with U_MODEL2");
  assertEqual(e5.frame, 0x12c, "frame, with U_FRAME2");
  assertEqual(e5.colormap, 2, "colormap");
  assertEqual(e5.skin, 3, "skin");
  assertEqual(e5.effects, 1, "effects, without EF_ADDITIVE");
  assertEqual(e5.origin.join(), "12.5,16,24", "origin");
  assertEqual(norm(e5.angles[1]), fromAngle16(180), "yaw");
  assertEqual(norm(e5.angles[0]), 0, "pitch from the baseline");
  assertEqual(e5.step, true, "U_STEP for PS_NOLERP");
  assertEqual(e5.alpha, 77, "alpha");
  assertEqual(e5.scale, 32, "scale");
  assertEqual(e5.lerpfinish, 128, "lerp finish");
  const e300 = required(s.get(300));
  assertEqual(e300.model, 4, "an entity at its baseline: model");
  assertEqual(
    e300.origin.join(),
    "-8,0,40",
    "an entity at its baseline: origin",
  );
  assertEqual(e300.step, false, "no U_STEP");
  assertEqual(e300.scale, 16, "default scale");
  assertEqual(snaps[1].entities.has(5), false, "an entity the snapshot lacks");
  assertEqual(snaps[1].entities.get(300)?.origin[2], 41, "moved entity");

  // players are entities 1 and 2, the local one with the view angles
  const p1 = required(s.get(1));
  assertEqual(p1.origin.join(), "100,200,300.125", "local player origin");
  assertEqual(p1.model, 9, "player model");
  assertEqual(p1.frame, 7, "player frame");
  assertEqual(p1.colormap, 1, "player colormap");
  assertEqual(
    p1.effects,
    0xdf,
    "effects keep their low byte, less EF_ADDITIVE",
  );
  assertEqual(
    norm(p1.angles[0]),
    fromAngle16(-10),
    "pitch is a third of the view's",
  );
  assertEqual(norm(p1.angles[1]), fromAngle16(90), "view yaw");
  const p2 = required(s.get(2));
  assertEqual(p2.frame, 300, "player frame past a byte");
  assertEqual(norm(p2.angles[0]), fromAngle16(15), "pitch from the command");
  assertEqual(norm(p2.angles[1]), fromAngle16(270), "yaw from the command");
  assertEqual(p2.skin, 2, "player skin");
  assertEqual(p2.alpha, 128, "player alpha");
  assertEqual(p2.scale, 48, "player scale, from PF_SCALE");
  assertEqual(p2.lerpfinish, 100, "player lerp finish, from PF_LERPFINISH");
  assertEqual(p1.scale, 16, "a player without PF_SCALE has the default");
});

Deno.test("an attached entity is left out, as 999 has no attachment and its origin is an offset", () => {
  const demo = withRecording(() => {
    baseline(300, {
      model: 4,
      frame: 0,
      colormap: 0,
      skin: 0,
      origin: [0, 0, 40],
      angles: [0, 0, 0],
      alpha: 0,
    });
    snapshot(1, [], [{
      num: 300,
      write: (w) => {
        w.byte(PE_MOREBITS);
        w.byte(0);
      },
    }]);
    snapshot(2, [], [{
      num: 300,
      write: (w) => {
        w.byte(PE_MOREBITS);
        w.byte(PE_EXTEND2 >> 8);
        w.byte(PE_TAGINFO >> 16);
        w.short(5);
        w.byte(0);
      },
    }]);
  });
  const snaps = readDemo(demo.data).filter((m) => m.time !== null);
  assertEqual(snaps[0].entities.has(300), true, "free");
  assertEqual(snaps[1].entities.has(300), false, "attached");
});

Deno.test("the view's player is recorded without a model, and at an intermission with the camera's angles", () => {
  const { intermission } = cl;
  const setangles = new Float32Array(cl.setangles);
  let demo: Recording;
  try {
    demo = withRecording(() => {
      const hidden = [player0({ model: 0 }), player1({ model: 0 })];
      snapshot(1, hidden, []);
      snapshot(2, hidden, [], (w) => {
        w.byte(protocol.svc_setangle);
        for (const a of [20, 135, 0]) w.short(angle16(a));
        w.byte(protocol.svc_intermission);
      });
    });
  } finally {
    cl.intermission = intermission;
    cl.setangles.set(setangles);
  }
  const [play, end] = readDemo(demo.data).filter((m) => m.time !== null);
  for (const m of [play, end]) {
    assertEqual([...m.entities.keys()].join(), "1", "only the view's player");
    assertEqual(m.entities.get(1)?.model, 0, "model");
    assertEqual(m.entities.get(1)?.origin.join(), "100,200,300.125", "origin");
  }
  const [pitch, yaw] = required(end.entities.get(1)).angles;
  assert(sameAngle(pitch, 20), "the camera's pitch, whole: " + pitch);
  assert(sameAngle(yaw, 135), "the camera's yaw: " + yaw);
});

Deno.test("svc_clientdata is recorded in FitzQuake's layout of what was parsed", () => {
  const demo = withRecording(() => {
    const w = writer();
    w.byte(protocol.svc_time);
    w.float(3);
    w.byte(protocol.svc_serversequence);
    w.long(++sequence);
    w.byte(0); // no base
    w.byte(protocol.svc_clientdata);
    // revision 21: the fields in bit order
    const bits = SU_VIEWHEIGHT | SU_HEALTH | SU_ITEMS | SU_ONGROUND |
      SU_WEAPONFRAME | SU_ARMOR | SU_WEAPON | SU_EXTEND1 | SU_AMMO |
      SU_SHELLS | SU_NAILS | SU_ROCKETS | SU_CELLS | SU_ACTIVEWEAPON;
    w.short(bits & 0xffff);
    w.byte(bits >> 16);
    w.byte(30); // view height
    w.short(-5); // health
    w.long(0x12345);
    w.short(9); // weapon frame
    w.short(100); // armor
    w.short(300); // weapon model
    w.short(50); // ammo
    w.short(1);
    w.short(2);
    w.short(3);
    w.short(4);
    w.byte(8); // active weapon
    w.byte(protocol.svc_packetentities);
    w.short(0);
    parse(w.b);
  });
  const d = required(
    readDemo(demo.data).find((m) => m.clientdata)?.clientdata,
  );
  assertEqual(d.viewheight, 30, "view height");
  assertEqual(d.items, 0x12345, "items");
  assertEqual(d.weaponframe, 9, "weapon frame");
  assertEqual(d.armor, 100, "armor");
  assertEqual(d.weapon, 300, "weapon model, with SU_WEAPON2");
  assertEqual(d.health, -5, "health");
  assertEqual(d.ammo, 50, "ammo");
  assertEqual(
    [d.shells, d.nails, d.rockets, d.cells].join(),
    "1,2,3,4",
    "ammo",
  );
  assertEqual(d.activeweapon, 8, "active weapon");
  assertEqual(d.onground, true, "on ground");
});

Deno.test("svc_clientdata with 300 shells records as what 999 holds: its high byte, and 65535 at most", () => {
  const demo = withRecording(() => {
    const send = (time: number, ...build: Write[]) => {
      const w = writer();
      w.byte(protocol.svc_time);
      w.float(time);
      w.byte(protocol.svc_serversequence);
      w.long(++sequence);
      w.byte(0); // no base
      for (const b of build) b(w);
      w.byte(protocol.svc_packetentities);
      w.short(0);
      parse(w.b);
    };
    const bits = SU_HEALTH | SU_ARMOR | SU_EXTEND1 | SU_SHELLS;
    const clientdata: Write = (w) => {
      w.byte(protocol.svc_clientdata);
      w.short(bits & 0xffff);
      w.byte(bits >> 16);
      w.short(100); // health
      w.short(250); // armor
      w.short(300); // shells
    };
    send(3, clientdata);
    // a stat the progs set past 16 bits, as svc_updatestat can
    send(4, clientdata, (w) => {
      w.byte(protocol.svc_updatestat);
      w.byte(6); // STAT_SHELLS
      w.long(70000);
    });
  });
  const all = readDemo(demo.data).flatMap((m) => m.clientdata ?? []);
  assertEqual(all[0].shells, 300, "300 shells");
  assertEqual(all[0].armor, 250, "250 armor");
  assertEqual(all.at(-1)?.shells, 65535, "70000 shells stop at what 999 holds");
});

Deno.test("svc_clientdata with a weapon frame past 255 and a weapon alpha reads in step", () => {
  const demo = withRecording(() => {
    const w = writer();
    w.byte(protocol.svc_time);
    w.float(3);
    w.byte(protocol.svc_serversequence);
    w.long(++sequence);
    w.byte(0); // no base
    w.byte(protocol.svc_clientdata);
    const bits = SU_HEALTH | SU_ITEMS | SU_WEAPONFRAME | SU_WEAPON |
      SU_EXTEND1 | SU_ICARO_WEAPONALPHA;
    w.short(bits & 0xffff);
    w.byte(bits >> 16);
    w.short(100);
    w.long(0x12345);
    w.short(0x12c); // weapon frame
    w.short(5);
    w.byte(77); // SU_ICARO_WEAPONALPHA
    w.byte(protocol.svc_packetentities);
    w.short(0);
    parse(w.b);
  });
  // readDemo stops at a message that isn't read to its end
  const d = required(
    readDemo(demo.data).find((m) => m.clientdata)?.clientdata,
  );
  assertEqual(d.weaponframe, 0x12c, "weapon frame");
  assertEqual(d.weaponalpha, 77, "weapon alpha");
  assertEqual(d.health, 100, "health, after the bits");
  assertEqual(d.weapon, 5, "weapon");
});

Deno.test("only what both engines read is written, with coordinates in sixteenths", () => {
  const demo = withRecording(() => {
    const send = (...build: Write[]) => {
      const w = writer();
      for (const f of build) f(w);
      parse(w.b);
    };
    // a temporary entity of each kind: 14 is DarkPlaces' and stops both engines
    for (const type of [0, 3, 5, 12, 13, 14, 20]) {
      send((w) => {
        w.byte(protocol.svc_temp_entity);
        w.byte(type);
        if (type === 5 || type === 13) w.short(1);
        const n = type === 5 || type === 13 ? 6 : 3;
        for (let i = 0; i < n; i++) w.coord(i + 0.5);
        if (type === 12) {
          w.byte(1);
          w.byte(2);
        }
      });
    }
    // a light style past 63 and one within; a stat past 31, the ping, a stat
    send((w) => {
      w.byte(protocol.svc_lightstyle);
      w.byte(70);
      w.str("a");
    });
    send((w) => {
      w.byte(protocol.svc_lightstyle);
      w.byte(3);
      w.str("abc");
    });
    send((w) => {
      w.byte(protocol.svc_updatestat);
      w.byte(40);
      w.long(7);
    });
    send((w) => {
      w.byte(protocol.svc_updatestat);
      w.byte(15); // STAT_PING
      w.long(30);
    });
    send((w) => {
      w.byte(protocol.svc_updatestat);
      w.byte(14);
      w.long(2);
    });
    // a setangle (shorts, copied as they are); a bad sound; a good one
    send((w) => {
      w.byte(protocol.svc_setangle);
      w.short(16384);
      w.short(32768);
      w.short(0);
    });
    send((w) => {
      w.byte(protocol.svc_sound);
      w.byte(4); // SND_LOOPING, which 999 doesn't have
      w.short(8);
      w.byte(1);
      for (let i = 0; i < 3; i++) w.coord(1);
    });
    send((w) => {
      w.byte(protocol.svc_sound);
      w.byte(1);
      w.byte(200);
      w.short(8);
      w.byte(1);
      for (let i = 0; i < 3; i++) w.coord(-2.5);
    });
    // stuffed text: a comment and a view command stay, the rest goes
    send((w) => {
      w.byte(protocol.svc_stufftext);
      w.str("quit\nbf\n//st 3 1\nname x\n");
    });
    // a message the other engines don't know: Icaro's svc_icaro_ext
    send((w) => {
      w.byte(protocol.svc_icaro_ext);
      w.short(0x7777);
      w.short(2);
      w.short(0);
    });
  });
  const msgs = readDemo(demo.data); // throws at any command not in BOTH_READ
  const all = msgs.flatMap((m) => m.cmds);
  for (const c of all) assert(c === 128 || BOTH_READ.has(c), "command " + c);
  assertEqual(
    msgs.flatMap((m) => m.tes).join(),
    "0,3,5,12,13",
    "temporary entities that both read",
  );
  for (const t of msgs.flatMap((m) => m.tes)) assert(TE_BOTH_READ.has(t));
  assertEqual(
    msgs.filter((m) => m.lightstyle !== undefined).length,
    1,
    "light styles",
  );
  assertEqual(msgs.filter((m) => m.stat).length, 1, "only the stat below 32");
  assertEqual(
    msgs.flatMap((m) => m.stuff ?? []).join("|"),
    "//st 40 7\n|bf\n//st 3 1\n",
    "stat 40 as a line, the comment and bf kept",
  );
  assertEqual(
    msgs.find((m) => m.setangle)?.setangle?.map(norm).join(),
    [90, 180, 0].join(),
    "angles copied unchanged",
  );
  const sounds = msgs.filter((m) => m.cmds.includes(6)).length;
  assertEqual(sounds, 1, "the sound 999 has no flag for is left out");
  assertEqual(
    msgs.find((m) => m.soundOrigin)?.soundOrigin?.join(),
    "-2.5,-2.5,-2.5",
    "a sound's origin, in the 1/16 units 999 reads",
  );
});

Deno.test("stuffed text keeps only whole lines of allowed statements", () => {
  const lines = [
    "bf ;quit",
    "v_cshift 0 0 0 0;exec x",
    "//x;quit",
    "//x",
    "//st 1 2;quit",
    "quit;bf",
    "fog 0.5 1 1 1",
    "sky bluesky",
    "BF",
    'v_cshift 1 2 3 4;fog 0 "a;b"',
    '//sts 3 "a;b"',
    "r_skyfog 1",
    "disconnect",
    "bf;;",
    'quit "',
    'bind w "quit',
    'bf;quit "x',
    'bf "x;quit',
    'fog 0 "a',
  ];
  const demo = withRecording(() => {
    const w = writer();
    w.byte(protocol.svc_stufftext);
    w.str(lines.join("\n") + "\n");
    parse(w.b);
  });
  assertEqual(
    readDemo(demo.data).flatMap((m) => m.stuff ?? []).join(""),
    [
      "fog 0.5 1 1 1",
      "sky bluesky",
      "BF",
      'v_cshift 1 2 3 4;fog 0 "a;b"',
      '//sts 3 "a;b"',
      "r_skyfog 1",
      "bf;;",
      'bf "x;quit',
      'fog 0 "a',
    ].join("\n") + "\n",
  );
});

Deno.test("the serverinfo lines are kept, the longest a server sends whole", () => {
  // SV_SERVERINFO_SIZE allows 979 characters: a 999-byte line with its "\n"
  const info = "\\k\\" + "v".repeat(SV_SERVERINFO_SIZE - 2 - 3);
  const full = '//fullserverinfo "' + info + '"\n';
  assertEqual(full.length, 999, "the longest line");
  const demo = withRecording(() => {
    const w = writer();
    w.byte(protocol.svc_stufftext);
    w.str('//svi "dq" "a;b"\n' + full);
    parse(w.b);
  });
  assertEqual(
    readDemo(demo.data).flatMap((m) => m.stuff ?? []).join(""),
    '//svi "dq" "a;b"\n' + full,
  );
});

Deno.test("sounds, local sounds and static entities past what the engines hold are dropped", () => {
  const savedStatics = cl.numStatics;
  const demo = withRecording(() => {
    rec.recServerInfo(2, 1, "t", ["m"], ["", "a.wav", "b.wav"]);
    rec.recEndMessage();
    const send = (...build: Write[]) => {
      const w = writer();
      for (const f of build) f(w);
      parse(w.b);
    };
    const sound = (mask: number, ent: number, sound: number) =>
      send((w) => {
        w.byte(protocol.svc_sound);
        w.byte(mask);
        if (mask & 8) {
          w.short(ent);
          w.byte(1);
        } else {
          w.short(ent << 3);
        }
        if (mask & 16) w.short(sound);
        else w.byte(sound);
        for (let i = 0; i < 3; i++) w.coord(1);
      });
    sound(8, 7, 1); // kept
    sound(8, 9000, 1); // an entity past max_edicts
    sound(8 | 16, 7, 3000); // a sound past MAX_SOUNDS
    sound(16, 7, 2047); // the last one that fits
    for (const index of [0, 1, 2, 3, 200]) {
      send((w) => {
        w.byte(protocol.svc_localsound);
        w.byte(0);
        w.byte(index);
      });
    }
    // 4098 static entities: the engines stop at the 4097th
    cl.numStatics = 0;
    for (let i = 0; i < 4098; i++) {
      send((w) => {
        w.byte(protocol.svc_spawnstatic);
        w.byte(3);
        w.byte(0);
        w.byte(0);
        w.byte(0);
        for (let i = 0; i < 3; i++) {
          w.coord(i);
          w.short(0);
        }
      });
    }
  });
  cl.numStatics = savedStatics;
  const msgs = readDemo(demo.data);
  assertEqual(msgs.filter((m) => m.cmds.includes(6)).length, 2, "sounds");
  assertEqual(
    msgs.filter((m) => m.cmds.includes(56)).length,
    2,
    "local sounds, of 1 and 2",
  );
  assertEqual(
    msgs.reduce((n, m) => n + (m.statics ?? 0), 0),
    4096,
    "static entities",
  );
});

Deno.test("svc_icaro_stopsound becomes 999's packed short, and a channel or entity it can't hold is dropped; svc_stopsound is copied", () => {
  const demo = withRecording(() => {
    rec.recServerInfo(2, 1, "t", ["m"], ["", "a.wav"]);
    rec.recEndMessage();
    for (const [entity, channel] of [[7, 2], [7, 200], [5000, 1], [4095, 7]]) {
      const w = writer();
      w.byte(protocol.svc_icaro_stopsound);
      w.short(entity);
      w.byte(channel);
      parse(w.b);
    }
    const w = writer();
    w.byte(protocol.svc_stopsound);
    w.short(19);
    parse(w.b);
  });
  assertEqual(
    readDemo(demo.data).flatMap((m) => m.stopsounds ?? []).join(),
    "58,32767,19",
    "stopsounds",
  );
});

Deno.test("a static entity carries the scale B_SCALE gave it", () => {
  const demo = withRecording(() => {
    const send = (scale: number) => {
      const w = writer();
      w.byte(protocol.svc_icaro_static);
      w.b.push(...delta({
        model: 3,
        frame: 0,
        colormap: 0,
        skin: 0,
        scale,
        origin: [0, 1, 2],
        angles: [0, 0, 0],
      }));
      parse(w.b);
    };
    send(40);
    send(0);
  });
  assertEqual(
    readDemo(demo.data).flatMap((m) => m.staticScales ?? []).join(),
    "40,16",
    "static scales",
  );
});

Deno.test("a mid-game recording starts with the state, and a level change stays in it", () => {
  const savedScores = cl.scores;
  const models = ["maps/a.bsp", "progs/p.mdl"];
  const demo = withRecording(() => {
    // a new level: the same recording gets a second svc_serverinfo, and an
    // entity then has no baseline of the old level
    rec.recServerInfo(2, 1, "second", ["maps/b.bsp"], ["b.wav"]);
    rec.recEndMessage();
    snapshot(5, [], [{
      num: 5,
      write: (w) => {
        w.byte(PE_MOREBITS | PE_ORIGIN1);
        w.byte(PE_MODEL >> 8);
        w.short(1);
        w.coord(3);
      },
    }]);
  }, () => {
    cl.scores = [
      { name: "Ranger", entertime: 0, frags: 12, colors: 0x12 },
      { name: "Bot", entertime: 0, frags: -3, colors: 0x34 },
    ];
    cl.maxclients = 2;
    cls.signon = 0; // the signon, as a client connecting sees it
    rec.recServerInfo(2, 1, "first", models, ["a.wav"]);
    rec.recEndMessage(); // the message that held it ends
    cls.signon = SIGNONS;
  });
  cl.scores = savedScores;
  const msgs = readDemo(demo.data);
  const first = msgs[0];
  assertEqual(first.cmds[0], 11, "begins with svc_serverinfo");
  assertEqual(first.serverinfo?.protocol, 999, "protocol 999");
  assertEqual(
    first.serverinfo?.flags,
    0x80 | 0x02, /* INT32COORD, SHORTANGLE */
    "flags",
  );
  assertEqual(
    msgs.filter((m) => m.serverinfo).length,
    2,
    "one for the level change",
  );
  assertEqual(
    msgs.flatMap((m) => m.names ?? []).join(),
    "Ranger,Bot",
    "player names",
  );
  assertEqual(msgs.flatMap((m) => m.frags ?? []).join(), "12,-3", "frags");
  assert(msgs.some((m) => m.signon === 3), "ends its state with signon 3");
  const last = required(msgs.findLast((m) => m.time !== null));
  assertEqual(last.time, 5, "a snapshot after the level change");
  assertEqual(last.entities.get(5)?.origin[0], 3, "its entity");
  assertEqual(last.entities.get(5)?.model, 1, "its model");
  assertEqual(msgs[msgs.length - 1].cmds.join(), "2", "ends with a disconnect");
});

Deno.test("the commands written are a subset of what both engines read", () => {
  for (const c of rec.REC_WRITES) assert(BOTH_READ.has(c), "command " + c);
});

Deno.test("a game of more than 16 players can't be recorded", () => {
  const saved = cl.maxclients;
  try {
    cl.maxclients = 24; // a full dedicated room
    assertEqual(rec.recCanRecord(), false, "24 players");
    cl.maxclients = 17;
    assertEqual(rec.recCanRecord(), false, "17 players");
    cl.maxclients = 16;
    assertEqual(rec.recCanRecord(), true, "16 players");
  } finally {
    cl.maxclients = saved;
  }
});

// ---- the recording played back through Icaro's own 999 reader, against the
// live client that parsed the same game

const { clGetEntityFrame, clGetServerSequence, clGetPredictedPlayer } =
  await import("../../../src/client/predict/prediction.ts");
const { clEntities } = await import("../../../src/client/session.ts");
const { clEntityScale } = await import(
  "../../../src/client/net/parse/entity_ext.ts"
);
const { clSetProtocol } = await import(
  "../../../src/client/net/parse/message.ts"
);
const net_framing = await import("../../../src/net/framing.ts");
const { msgState } = await import("../../../src/net/msg_read.ts");
const { szAlloc, szClear, szWrite } = await import(
  "../../../src/net/sizebuf.ts"
);
const { EntityState } = await import("../../../src/sim/entity_types.ts");
const { SizeBuf } = await import("../../../src/net/sizebuf.ts");
const { SV_DELTA_MAX_BYTES, svWriteDeltaFromNull } = await import(
  "../../../src/server/entity_delta.ts"
);

/** An entity or a player, as the client draws it */
interface Shown {
  origin: number[];
  angles: number[];
  frame: number;
  model: number;
  skin: number;
  effects: number;
  alpha: number;
}

/** What the client holds of one snapshot */
interface Capture {
  time: number;
  ents: Map<number, Shown & { scale: number }>;
  /** By slot; null for a player the snapshot lacks */
  players: (Shown & { colormap: number } | null)[];
  stats: number[];
  tes: number;
}

/** What the live client held after each snapshot (null: not capturing) */
let liveCaps: Capture[] | null = null;
let lastCapTime: number | null = null;

/** What the client holds of one snapshot, as Icaro's two readers differ in */
function captureLive(time: number) {
  if (liveCaps === null || time === lastCapTime) return;
  lastCapTime = time;
  const pak = clGetEntityFrame(clGetServerSequence()).packetEntities;
  const ents: Capture["ents"] = new Map();
  for (let i = 0; i < pak.numEntities; i++) {
    const n = pak.number[i];
    if (n <= cl.maxclients || pak.modelindex[i] === 0) continue;
    ents.set(n, {
      origin: Array.from(pak.origin.subarray(3 * i, 3 * i + 3)),
      angles: Array.from(pak.angles.subarray(3 * i, 3 * i + 3)),
      frame: pak.frame[i],
      model: pak.modelindex[i],
      skin: pak.skin[i],
      effects: pak.effects[i] & 255,
      alpha: pak.alpha[i],
      scale: clEntityScale(n),
    });
  }
  const players: Capture["players"] = [];
  for (let slot = 0; slot < cl.maxclients; slot++) {
    const p = clGetPredictedPlayer(slot);
    // a player is in the snapshot only if this datagram named it (QuakeWorld's
    // rule, and clSetUpPlayerPrediction's)
    if (
      p === null || p.modelindex === 0 ||
      p.serverSequence !== clGetServerSequence()
    ) {
      players.push(null);
      continue;
    }
    // the angles clLinkPlayers draws, from the server's command rather than
    // the lerp of the frame: a third of the pitch, the view's for the local player
    const local = slot + 1 === cl.playerentity;
    players.push({
      origin: Array.from(p.stateOrigin),
      angles: local ?
        [-cl.viewangles[0] / 3, cl.viewangles[1]] :
        [-p.cmd.angles[0] / 3, p.cmd.angles[1]],
      frame: p.frame,
      model: p.modelindex,
      skin: p.skin,
      effects: p.effects & 255,
      alpha: p.alpha,
      colormap: slot + 1,
    });
  }
  liveCaps.push({
    time,
    ents,
    players,
    stats: Array.from(cl.stats.slice(0, 64)),
    tes: teLog.length,
  });
}

function resetEntities() {
  for (const e of clEntities) {
    e.msgtime = -1;
    e.model = null;
    e.baseline = new EntityState();
  }
  cl.mtime[0] = cl.mtime[1] = 0;
}

/** The same, from what the 999 reader left in the entities */
function capturePlayed(models: (Model | null)[]): Capture {
  const ents: Capture["ents"] = new Map();
  const at = (e: Entity) => e.msgtime === cl.mtime[0] && e.model !== null;
  for (let n = cl.maxclients + 1; n < cl.numEntities; n++) {
    const e = clEntities[n];
    if (!at(e)) continue;
    ents.set(n, {
      origin: Array.from(e.msgOrigins[0]),
      angles: Array.from(e.msgAngles[0]),
      frame: e.frame,
      model: models.indexOf(e.model),
      skin: e.skinnum,
      effects: e.effects,
      alpha: e.alpha,
      scale: e.scale,
    });
  }
  const players: Capture["players"] = [];
  for (let slot = 0; slot < cl.maxclients; slot++) {
    const e = clEntities[slot + 1];
    players.push(
      at(e) ?
        {
          origin: Array.from(e.msgOrigins[0]),
          angles: Array.from(e.msgAngles[0]),
          frame: e.frame,
          model: models.indexOf(e.model),
          skin: e.skinnum,
          effects: e.effects,
          alpha: e.alpha,
          colormap: e.colormap,
        } :
        null,
    );
  }
  return {
    time: cl.mtime[0],
    ents,
    players,
    stats: Array.from(cl.stats.slice(0, 64)),
    tes: teLog.length,
  };
}

/** Plays the recording's messages through the 999 reader, a snapshot at a time */
function playRecording(
  demo: Recording,
  models: (Model | null)[],
): Capture[] {
  const bytes = demo.data;
  const caps: Capture[] = [];
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    playback: cls.demoplayback,
    models: cl.modelPrecache,
    maxclients: cl.maxclients,
    scores: cl.scores,
    view: cl.viewentity,
    message: { ...cls.message },
    netcon: cls.netcon,
  };
  try {
    // the replies of a signon go nowhere
    szAlloc(cls.message, 1024);
    cls.netcon = null;
    cl.maxclients = 2;
    cl.viewentity = 1;
    cl.scores = Array.from(
      { length: 2 },
      () => ({ name: "", entertime: 0, frags: 0, colors: 0 }),
    );
    cls.demoplayback = true;
    cls.signon = 0;
    cl.modelPrecache = models;
    cl.stats.fill(0);
    resetEntities();
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(65536);
    net_framing.netMessage.maxsize = 65536;
    // 999 with PRFL_INT32COORD | PRFL_SHORTANGLE, as the serverinfo names
    assert(clSetProtocol(999, 0x82), "999 reader");
    let at = bytes.indexOf(10) + 1;
    while (at < bytes.length) {
      const size = new DataView(bytes.buffer, bytes.byteOffset + at).getInt32(
        0,
        true,
      );
      const body = bytes.subarray(at + 16, at + 16 + size);
      at += 16 + size;
      if (body[0] === 11) {
        // svc_serverinfo: a new level; the map isn't loaded here
        resetEntities();
        cl.stats.fill(0);
        cls.signon = 0;
        continue;
      }
      if (body[0] === 2) break; // svc_disconnect ends the demo
      szClear(net_framing.netMessage);
      szWrite(net_framing.netMessage, body, size);
      const before = cl.mtime[0];
      clParseServerMessage();
      assertEqual(
        msgState.msgReadCount,
        net_framing.netMessage.cursize,
        "the 999 reader read the whole message",
      );
      if (body.includes(7) && cl.mtime[0] !== before || body[0] === 7) {
        caps.push(capturePlayed(models));
      }
    }
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    cls.demoplayback = saved.playback;
    cl.modelPrecache = saved.models;
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
    cl.viewentity = saved.view;
    Object.assign(cls.message, saved.message);
    cls.netcon = saved.netcon;
    clSetProtocol(PROTOCOL_ICARO, 0);
    resetEntities();
  }
  return caps;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
// a short angle holds 360 / 65536 of a turn
const sameAngle = (a: number, b: number) =>
  Math.abs(((a - b) % 360 + 540) % 360 - 180) < 0.006;

function compareCaps(live: Capture[], played: Capture[], label: string) {
  assertEqual(played.length, live.length, label + ": snapshots played");
  for (let k = 0; k < live.length; k++) {
    const l = live[k];
    const p = played[k];
    const at = label + " at " + l.time + ": ";
    assert(near(p.time, l.time), at + "time");
    assertEqual(
      [...p.ents.keys()].join(),
      [...l.ents.keys()].join(),
      at + "entities present",
    );
    const same = (a: Shown, b: Shown, what: string) => {
      for (const f of ["frame", "model", "skin", "effects", "alpha"] as const) {
        assertEqual(a[f], b[f], at + what + " " + f);
      }
      for (let i = 0; i < 3; i++) {
        assert(near(a.origin[i], b.origin[i]), at + what + " origin " + i);
      }
      for (let i = 0; i < (a.angles.length < 3 ? 2 : 3); i++) {
        assert(
          sameAngle(a.angles[i], b.angles[i]),
          at + what + " angle " + i + ": " + a.angles[i] + " and " +
            b.angles[i],
        );
      }
    };
    for (const [n, e] of l.ents) {
      const shown = required(p.ents.get(n));
      same(e, shown, "entity " + n);
      assertEqual(shown.scale, e.scale, at + "entity " + n + " scale");
    }
    for (let i = 0; i < l.players.length; i++) {
      const was = l.players[i];
      const shown = p.players[i];
      assertEqual(shown === null, was === null, at + "player");
      if (was === null || shown === null) continue;
      same(was, shown, "player " + i);
      assertEqual(shown.colormap, i + 1, at + "player colour");
    }
    assertEqual(p.stats.join(), l.stats.join(), at + "stats");
  }
}

function fakeModels(): (Model | null)[] {
  // model 0 is no model
  return Array.from(
    { length: 400 },
    (_, i) => i === 0 ? null : makeModel(),
  );
}

function roundTrip(run: () => void, pre: (() => void) | null = null) {
  const models = fakeModels();
  const savedModels = cl.modelPrecache;
  cl.modelPrecache = models;
  teLog.length = 0;
  cl.stats.fill(0);
  resetEntities();
  liveCaps = null;
  lastCapTime = null;
  const live: Capture[] = [];
  let demo: Recording;
  try {
    demo = withRecording(() => {
      liveCaps = live;
      run();
    }, pre);
  } finally {
    cl.modelPrecache = savedModels;
  }
  liveCaps = null;
  const liveTes = teLog.slice();
  teLog.length = 0;
  const played = playRecording(demo, models);
  const playedTes = teLog.slice();
  teLog.length = 0;
  return { live, played, liveTes, playedTes };
}

const ent5: Write = (w) => {
  w.byte(PE_FRAME | PE_ORIGIN1 | PE_MOREBITS);
  w.byte((PE_MODEL | PE_SKIN | PE_EFFECTS | PE_ALPHA) >> 8);
  w.short(300);
  w.byte(3);
  w.byte(1);
  w.long(0x0c);
  w.coord(12.5);
  w.byte(77);
};

const player0 = (extra: Partial<PlayerInfo> = {}): PlayerInfo => ({
  slot: 0,
  origin: [100, 200, 300.125],
  frame: 7,
  cmdangles: [0, 0, 0],
  model: 9,
  skin: 1,
  effects: 4,
  alpha: 0,
  ...extra,
});
const player1 = (extra: Partial<PlayerInfo> = {}): PlayerInfo => ({
  slot: 1,
  origin: [-50, 60, 70],
  frame: 300,
  cmdangles: [-45, 270, 0],
  model: 9,
  skin: 2,
  effects: 4,
  alpha: 128,
  ...extra,
});

function sendTe(type: number, coords = 3, extra = false) {
  const w = writer();
  w.byte(protocol.svc_temp_entity);
  w.byte(type);
  if (coords === 6) w.short(1);
  for (let i = 0; i < coords; i++) w.coord(i * 3 + 0.5);
  if (extra) {
    w.byte(1);
    w.byte(2);
  }
  parse(w.b);
}

function sendStat(index: number, value: number) {
  const w = writer();
  w.byte(protocol.svc_updatestat);
  w.byte(index);
  w.long(value);
  parse(w.b);
}

const BASE5: Baseline = {
  model: 3,
  frame: 1,
  colormap: 0,
  skin: 0,
  origin: [8, 16, 24],
  angles: [0, 90, 0],
  alpha: 0,
};

Deno.test("a recording played back in Icaro matches the live client, across a level change", () => {
  const { live, played, liveTes, playedTes } = roundTrip(() => {
    baseline(5, BASE5);
    baseline(300, { ...BASE5, model: 4, origin: [-8, 0, 40] });
    sendStat(14, 55);
    sendStat(40, 7);
    snapshot(1, [player0(), player1()], [
      {
        num: 5,
        write: (w) => {
          w.byte(PE_FRAME | PE_ORIGIN1 | PE_MOREBITS);
          w.byte(
            (PE_MODEL | PE_SKIN | PE_EFFECTS | PE_ALPHA | PE_EXTEND2) >> 8,
          );
          w.byte(PE_SCALE >> 16);
          w.short(300);
          w.byte(3);
          w.byte(1);
          w.long(0x0c);
          w.coord(12.5);
          w.byte(77);
          w.byte(32); // scale 2
        },
      },
      {
        num: 300,
        write: (w) => {
          w.byte(PE_MOREBITS);
          w.byte(0);
        },
      },
    ]);
    sendTe(3);
    sendTe(5, 6);
    sendTe(12, 3, true);
    snapshot(1, [], []); // the same time: not recorded
    snapshot(2, [player0({ origin: [101, 200, 300], frame: 8 })], [
      { num: 5, write: ent5 },
    ]);
    sendTe(0);
    // a level change: a new serverinfo, the entities of the old one gone
    rec.recServerInfo(2, 1, "second", ["maps/b.bsp"], ["b.wav"]);
    rec.recEndMessage();
    clResetPrediction();
    resetEntities();
    cl.stats.fill(0);
    lastCapTime = null;
    baseline(7, { ...BASE5, model: 5, origin: [1, 2, 3] });
    snapshot(0.5, [player0({ origin: [-1, -2, -3] })], [
      {
        num: 7,
        write: (w) => {
          w.byte(PE_MOREBITS | PE_ORIGIN1);
          w.byte(0);
          w.coord(9);
        },
      },
    ]);
    sendTe(13, 6);
    snapshot(0.6, [player0(), player1()], [{
      num: 7,
      write: (w) => {
        w.byte(PE_MOREBITS);
        w.byte(0);
      },
    }]);
  });
  assertEqual(live.length, 4, "live snapshots");
  assertEqual(live[0].stats[14], 55, "a stat the live client holds");
  assertEqual(live[0].stats[40], 7, "a stat past 31");
  compareCaps(live, played, "level change");
  assertEqual(playedTes.join("|"), liveTes.join("|"), "temporary entities");
});

Deno.test("the view goes to each camera of a recorded cutscene, as its player has no model", () => {
  const { intermission } = cl;
  const setangles = new Float32Array(cl.setangles);
  try {
    const cameras = [[1000, 0, 64], [-500, 250, 32], [8, -900, 128]];
    // played to each length, as the cameras are looked at where a demo ends
    for (let n = 1; n <= cameras.length; n++) {
      roundTrip(() => {
        snapshot(1, [player0()], []);
        for (let k = 0; k < n; k++) {
          const hidden = player0({ model: 0, origin: cameras[k] });
          snapshot(2 + 2 * k, [hidden], []);
          snapshot(3 + 2 * k, [hidden], []);
        }
      });
      assertEqual(
        clEntities[1].origin.join(),
        cameras[n - 1].join(),
        "camera " + n,
      );
    }
  } finally {
    cl.intermission = intermission;
    cl.setangles.set(setangles);
  }
});

Deno.test("a recording begun in the middle of a game plays back as the live client sees it", () => {
  const { live, played } = roundTrip(() => {
    snapshot(3, [player0(), player1()], [{ num: 5, write: ent5 }]);
    snapshot(3.1, [player0({ origin: [102, 200, 300] })], [
      { num: 5, write: ent5 },
    ]);
  }, () => {
    cls.signon = 0; // the signon, as a client connecting sees it
    rec.recServerInfo(2, 1, "first", ["maps/a.bsp"], ["a.wav"]);
    rec.recEndMessage();
    baseline(5, BASE5);
    cls.signon = SIGNONS;
    cl.scores = [
      { name: "Ranger", entertime: 0, frags: 12, colors: 0x12 },
      { name: "Bot", entertime: 0, frags: -3, colors: 0x34 },
    ];
    cl.stats[40] = cl.statsf[40] = 7;
    cl.stats[14] = 55;
  });
  assertEqual(live.length, 2, "live snapshots");
  compareCaps(live, played, "mid-game");
  assertEqual(played[0].stats[40], 7, "a stat past 31 carried to the start");
});

Deno.test("a recording made over a lossy link, of deltas and a refused snapshot, plays to its end as the live client saw it", () => {
  // revision 21: a datagram whose players are deltas from the snapshot
  // `age` before it, with its packet entities unchanged from that one
  type Delta = [slot: number, flags: number, write: Write];
  const deltaSnapshot = (
    time: number,
    age: number,
    players: Delta[],
    capture = true,
  ) => {
    const w = writer();
    w.byte(protocol.svc_time);
    w.float(time);
    w.byte(protocol.svc_serversequence);
    w.long(++sequence);
    w.byte(age);
    for (const [slot, flags, write] of players) {
      w.byte(protocol.svc_playerinfo);
      w.byte(slot);
      w.short(flags);
      write(w);
    }
    w.byte(protocol.svc_deltapacketentities);
    w.byte((sequence - age) & 255);
    w.short(0);
    parse(w.b);
    if (capture) captureLive(time);
  };
  const same = (slot: number): Delta => [slot, 0, () => {}];
  const { live, played } = roundTrip(() => {
    snapshot(1, [player0(), player1()], [{ num: 5, write: ent5 }]);
    deltaSnapshot(1.1, 1, [[0, PF_ORIGIN1, (w) => w.float(101)], same(1)]);
    ++sequence; // lost
    // a delta from the lost one: refused, so neither applied nor recorded
    deltaSnapshot(
      1.2,
      1,
      [[0, PF_ORIGIN1, (w) => w.float(500)], same(1)],
      false,
    );
    snapshot(1.3, [player0({ origin: [102, 200, 300.125] }), player1()], [
      { num: 5, write: ent5 },
    ]);
    deltaSnapshot(1.4, 1, [same(0), [1, PF_FRAME, (w) => w.short(301)]]);
    // the server hasn't heard 1.4 acknowledged: from 1.3 again
    deltaSnapshot(1.5, 2, [same(0), [1, PF_FRAME, (w) => w.short(302)]]);
  });
  assertEqual(live.length, 5, "live snapshots, the refused one left out");
  assertEqual(live[1].players[0]?.origin[0], 101, "the delta's origin");
  assertEqual(live[2].players[0]?.origin[0], 102, "the refused one dropped");
  assertEqual(live[4].players[1]?.frame, 302, "a delta from an older base");
  compareCaps(live, played, "lossy link");
});
