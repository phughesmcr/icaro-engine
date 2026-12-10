// Origin: Icaro
// Host-hidden port: core and game hooks for browser host_hidden.ts
// (docs/archive/architecture-plan-2026-11.md step 11, P5).
// The registered hooks live on host_hidden_port, once.

import { Sys_Printf } from "../sys.ts";
import type { SizeBufLike } from "../net/net_framing.ts";
import { Port_Register } from "./port_register.ts";

/** The dynamic resolution controller's state (vid_dynres.ts DynRes_NewState) */
export interface DynResStateLike {
  /** index into DYNRES_STEPS */
  level: number;
  /** time of the previous sample, 0 = none */
  last: number;
  ema: number;
  /** estimated refresh interval, Infinity = none yet */
  vsync: number;
  /** seconds in the current block of frames */
  blockTime: number;
  blockFrames: number;
  /** blocks in a row shorter than vsync */
  held: number;
  /** the shortest and longest mean intervals among them */
  heldMin: number;
  heldMax: number;
  /** mean interval that started this run of slow steps, 0 = none */
  from: number;
  /** level that run started at */
  fromLevel: number;
  /** seconds slow in a row */
  slow: number;
  /** frames in them */
  slowFrames: number;
  /** seconds keeping up in a row */
  fast: number;
  /** seconds before the next decision */
  settle: number;
  upDelay: number;
  /** time of the last step up still on probation, 0 = none */
  probeAt: number;
}

/** What HostHidden_TellJoiners reads of a client_t (server.ts). */
export interface HostHiddenClientLike {
  active: boolean;
  spawned: boolean;
  netconnection: { driver: number } | null;
  message: SizeBufLike;
}

/** What HostHidden_TellJoiners reads of svs (server.ts server_static_t). */
export interface HostHiddenServerLike {
  maxclients: number;
  clients: HostHiddenClientLike[];
}

export interface HostHiddenPort {
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  msgWriteByte: (sb: SizeBufLike, c: number) => void;
  msgWriteString: (sb: SizeBufLike, s: string | null | undefined) => void;
  svcPrint: number;
  svs: HostHiddenServerLike | null;
  /**
   * The room's server runs in a Worker (server_worker_link.ts): its joiners
   * are told there, and `svs` has none
   */
  tellJoiners: ((msg: string) => void) | null;
  dynresResetTiming: (st: DynResStateLike) => void;
  dynresState: DynResStateLike;
  dynresSteps: readonly number[];
}

// HOST_HIDDEN PORT (core/game hooks for browser host_hidden.ts)

export const host_hidden_port: HostHiddenPort = {
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  msgWriteByte: (_sb: SizeBufLike, _c: number) => {},
  msgWriteString: (_sb: SizeBufLike, _s: string | null | undefined) => {},
  svcPrint: 8,
  svs: null,
  tellJoiners: null,
  dynresResetTiming: (_st: DynResStateLike) => {},
  dynresState: {
    level: 0,
    last: 0,
    ema: 0,
    vsync: Infinity,
    blockTime: 0,
    blockFrames: 0,
    held: 0,
    heldMin: 0,
    heldMax: 0,
    from: 0,
    fromLevel: 0,
    slow: 0,
    slowFrames: 0,
    fast: 0,
    settle: 0,
    upDelay: 0,
    probeAt: 0,
  },
  dynresSteps: [1],
};

export function HOSTHIDDEN_RegisterPort(hooks: Partial<HostHiddenPort>): void {
  Port_Register(host_hidden_port, hooks);
}
