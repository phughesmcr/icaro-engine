// Origin: WinQuake/cl_main.c; WinQuake/client.h; QW/client/cl_parse.c
// The client globals the client modules share: cl_numvisedicts (cl_main.c,
// extern'd in client.h) and QuakeWorld's cl_playerindex (QW cl_parse.c), plus
// two Icaro prediction flags, the renderer the client was registered with, and
// the three cl_main.c functions the client's lower modules call.
// In C each is a plain global; here they are the fields of one object the
// client owns, under the C names, so the code still reads against the
// reference.
//
// This module imports only a type, so the client modules (ten of which import
// each other) can all import it without joining that cycle or changing which
// modules load, or in which order. The object is plain data, every field
// initialised here in a fixed order and none behind an accessor: the entity
// loops read cl_numvisedicts for every entity they add.

import type { Renderer } from "../draw/render_port.ts";

export interface ClState {
  /**
   * Entities in cl_visedicts this frame (cl_main.c). CL_RelinkEntities,
   * CL_UpdateTEnts and R_StoreEfrags append to it, so callers read it afresh.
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
  /** Not in C: true once CL_PredictMove has produced valid output */
  clPredictionActive: boolean;
  /**
   * Not in C: the renderer the client was registered with (CL_Host_Register),
   * or null for a host that draws nothing (the headless host, decision 4).
   */
  clRenderer: Renderer | null;
  /**
   * cl_main.c CL_Disconnect (extern'd in client.h), for cl_input.ts,
   * cl_demo.ts and cl_parse.ts, which don't import cl_main.ts (it imports
   * them). CL_Init sets it; before that it does nothing.
   */
  clDisconnect: () => void;
  /** cl_main.c CL_ClearState, for cl_parse.ts; set by CL_Init */
  clClearState: () => void;
  /** cl_main.c CL_SignonReply, for cl_parse.ts; set by CL_Init */
  clSignonReply: () => void;
}

function clNotInitialised(): void {}

/** The client state (WinQuake cl_main.c and QW cl_parse.c globals). */
export const clState: ClState = {
  clNumvisedicts: 0,
  clPlayerindex: -1,
  clSimonground: -1,
  clPredictionActive: false,
  clRenderer: null,
  clDisconnect: clNotInitialised,
  clClearState: clNotInitialised,
  clSignonReply: clNotInitialised,
};
