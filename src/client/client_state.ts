// Origin: WinQuake/cl_main.c; WinQuake/client.h; QW/client/cl_parse.c
// The client globals the client modules share: cl_numvisedicts (cl_main.c,
// extern'd in client.h) and QuakeWorld's cl_playerindex (QW cl_parse.c), plus
// two Icaro prediction flags, the renderer the client was registered with, and
// the three cl_main.c functions the client's lower modules call.
// In C each is a plain global; here they are the fields of one object the
// client owns, under the C names, so the code still reads against the
// reference.
//
// This module imports only a type, so any client module can import it without
// making an import cycle or changing which modules load, or in which order.
// The object is plain data, every field initialised here in a fixed order and
// none behind an accessor: the entity loops read clNumvisedicts for every
// entity they add.

import type { Entity } from "../sim/entity_types.ts";
import type { Renderer } from "../platform/ports/view_port.ts";
import type { ParticleSink } from "./particle_sink.ts";
import type { InputCmd } from "./csqc/input.ts";

interface ClState {
  /**
   * Entities in cl_visedicts this frame (cl_main.c). CL_RelinkEntities,
   * clUpdateTEnts and rStoreEfrags append to it, so callers read it afresh.
   * @see WinQuake/cl_main.c cl_numvisedicts
   */
  clNumvisedicts: number;
  /**
   * QW cl_parse.c (extern'd in cl_ents.c): the precache index of
   * the game's player model, or -1
   * @see QW/client/cl_parse.c cl_playerindex
   */
  clPlayerindex: number;
  /**
   * Not in C (QW keeps onground in the predicted player_state_t): the
   * predicted onground, -1 in the air, >= 0 on the ground
   */
  clSimonground: number;
  /** Not in C: touch_autofire is holding attack for this move (auto_fire.ts) */
  clAutoFire: boolean;
  /** Not in C: true once CL_PredictMove has produced valid output */
  clPredictionActive: boolean;
  /**
   * Not in C: the renderer the client was registered with (CL_Host_Register),
   * or null for a host that draws nothing (the headless host, decision 4).
   */
  clRenderer: Renderer | null;
  /**
   * Not in C: where the client's particle effects go (fx/'s sink), or null
   * for a host that draws nothing, which spawns none.
   */
  clParticleSink: ParticleSink | null;
  /**
   * cl_main.c CL_Disconnect (extern'd in client.h), for input.ts,
   * demo.ts and parse/, which don't import connection.ts (it imports
   * them). clInit sets it; before that it does nothing.
   */
  clDisconnect: () => void;
  /** cl_main.c CL_ClearState, for parse/; set by CL_Init */
  clClearState: () => void;
  /** cl_main.c CL_SignonReply, for parse/; set by CL_Init */
  clSignonReply: () => void;
  /**
   * Not in C: the client program's CSQC_Parse_Print, while one is loaded. It
   * takes a server's print and returns true when the program has it (program.ts
   * flushes text it held before a program unloaded).
   * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParsePrint
   */
  csqcParsePrint: ((msg: string) => boolean) | null;
  /**
   * Not in C: CSQC_PlayerInfoChanged(slot), after a player's name or colours
   * changed (info.ts).
   * @see FTEQW engine/client/cl_parse.c CL_ProcessUserInfo
   */
  csqcPlayerInfoChanged: ((slot: number) => void) | null;
  /** Not in C: CSQC_ServerInfoChanged, once the signon is done */
  csqcServerInfoChanged: (() => void) | null;
  /**
   * Not in C: CSQC_Parse_SetAngles(angles, wasdelta); true when the program
   * set the view itself.
   * @see FTEQW engine/client/cl_parse.c CL_ParseSetAngle
   */
  csqcParseSetAngles:
    | ((angles: ArrayLike<number>, wasdelta: boolean) => boolean)
    | null;
  /**
   * Not in C: CSQC_Parse_CenterPrint; true when the program took the text.
   * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseCenterPrint
   */
  csqcParseCenterPrint: ((msg: string) => boolean) | null;
  /**
   * Not in C: CSQC_Parse_Damage (armor, blood, the origin's x, y and z); true
   * when the program took the hit and the engine's view kick is skipped.
   * @see Quakespasm-Spiked Quake/view.c V_ParseDamage
   */
  csqcParseDamage:
    | ((
      armor: number,
      blood: number,
      x: number,
      y: number,
      z: number,
    ) => boolean)
    | null;
  /**
   * Not in C: CSQC_Input_Frame, which sees the move about to be sent and may
   * change it (input.ts clSendMove).
   * @see Quakespasm-Spiked Quake/cl_input.c CL_SendMove
   */
  csqcInputFrame: ((cmd: InputCmd) => void) | null;
  /**
   * Not in C: CSQC_Event_Sound (entity, channel, sample, volume 0 to 255,
   * attenuation, origin, flags); true when the program swallowed the sound.
   * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStartSoundPacket
   */
  csqcEventSound:
    | ((
      entnum: number,
      channel: number,
      sample: string,
      volume: number,
      attenuation: number,
      origin: Float32Array,
      flags: number,
    ) => boolean)
    | null;
  /**
   * Not in C: CSQC_Parse_StuffCmd, only for a program that is the server's
   * own (program.ts). Takes one stuffed line, newline included, that no
   * command, cvar or alias answers to; true when the program has it.
   * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStuffText
   */
  csqcParseStuffCmd: ((line: string) => boolean) | null;
  /**
   * Not in C: CSQC_Ent_Update for the server's entity `entnum`, set when the
   * program (the server's own) has it. The program reads the update's bytes; the
   * caller reads on from their end whatever it read.
   * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseCSQCEntitiesUpdate
   */
  csqcEntUpdate: ((entnum: number) => void) | null;
  /** Not in C: CSQC_Ent_Remove (or the free it stands for), with csqcEntUpdate */
  csqcEntRemove: ((entnum: number) => void) | null;
  /**
   * Not in C: the frame's engine entities offered to the program's
   * `deltalisten` listeners (delta.ts): the start, each entity about
   * to be added to the scene (0, or the DELTA_ bits: the program draws it),
   * the end.
   * Set for a full program.
   * @see FTEQW engine/client/pr_csqc.c CSQC_DeltaStart
   */
  csqcDeltaStart: (() => void) | null;
  csqcDeltaUpdate: ((ent: Entity, entnum: number) => number) | null;
  csqcDeltaEnd: (() => void) | null;
  /**
   * Not in C: CSQC_Parse_Event, which reads the rest of its svcfte_cgamepacket
   * itself
   * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseServerMessage
   */
  csqcParseEvent: (() => void) | null;
  /**
   * Not in C: CSQC_Parse_TempEntity, set when the program has it. True when
   * the program took the message; false leaves it to the engine.
   * @see Quakespasm-Spiked Quake/cl_tent.c CL_ParseTEnt
   */
  csqcParseTempEntity: (() => boolean) | null;
  /** Not in C: svc_setpause arrived, so `setpause`'s request has its answer */
  csqcSetpause: ((paused: number) => void) | null;
  /**
   * scrUpdateScreen's view, in the program (CSQC_UpdateView): draws the frame's
   * view and returns true, or returns false when the engine has to
   */
  csqcUpdateView: (() => boolean) | null;
}

function clNotInitialised(): void {}

/** What `csqcDeltaUpdate` answers: the program draws the entity */
export const DELTA_TAKEN = 1;
/** The program draws it, and the engine draws no trail (RSES_NOTRAILS) */
export const DELTA_NOTRAILS = 2;

/** The client state (WinQuake cl_main.c and QW cl_parse.c globals). */
export const clState: ClState = {
  clNumvisedicts: 0,
  clPlayerindex: -1,
  clSimonground: -1,
  clAutoFire: false,
  clPredictionActive: false,
  clRenderer: null,
  clParticleSink: null,
  clDisconnect: clNotInitialised,
  clClearState: clNotInitialised,
  clSignonReply: clNotInitialised,
  csqcParsePrint: null,
  csqcPlayerInfoChanged: null,
  csqcServerInfoChanged: null,
  csqcParseSetAngles: null,
  csqcParseCenterPrint: null,
  csqcParseDamage: null,
  csqcInputFrame: null,
  csqcEventSound: null,
  csqcParseStuffCmd: null,
  csqcEntUpdate: null,
  csqcEntRemove: null,
  csqcDeltaStart: null,
  csqcDeltaUpdate: null,
  csqcDeltaEnd: null,
  csqcParseEvent: null,
  csqcParseTempEntity: null,
  csqcSetpause: null,
  csqcUpdateView: null,
};
