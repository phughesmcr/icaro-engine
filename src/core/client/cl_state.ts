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

export interface cl_state_t {
  /**
   * Entities in cl_visedicts this frame (cl_main.c). CL_RelinkEntities,
   * CL_UpdateTEnts and R_StoreEfrags append to it, so callers read it afresh.
   */
  cl_numvisedicts: number;
  /**
   * QW cl_parse.c (extern'd in cl_ents.c): the precache index of
   * the game's player model, or -1
   */
  cl_playerindex: number;
  /**
   * Not in C (QW keeps onground in the predicted player_state_t): the
   * predicted onground, -1 in the air, >= 0 on the ground
   */
  cl_simonground: number;
  /** Not in C: true once CL_PredictMove has produced valid output */
  cl_prediction_active: boolean;
  /**
   * Not in C: the renderer the client was registered with (CL_Host_Register),
   * or null for a host that draws nothing (the headless host, decision 4).
   */
  cl_renderer: Renderer | null;
  /**
   * cl_main.c CL_Disconnect (extern'd in client.h), for cl_input.ts,
   * cl_demo.ts and cl_parse.ts, which don't import cl_main.ts (it imports
   * them). CL_Init sets it; before that it does nothing.
   */
  CL_Disconnect: () => void;
  /** cl_main.c CL_ClearState, for cl_parse.ts; set by CL_Init */
  CL_ClearState: () => void;
  /** cl_main.c CL_SignonReply, for cl_parse.ts; set by CL_Init */
  CL_SignonReply: () => void;
}

function CL_NotInitialised(): void {}

/** The client state (WinQuake cl_main.c and QW cl_parse.c globals). */
export const cl_state: cl_state_t = {
  cl_numvisedicts: 0,
  cl_playerindex: -1,
  cl_simonground: -1,
  cl_prediction_active: false,
  cl_renderer: null,
  CL_Disconnect: CL_NotInitialised,
  CL_ClearState: CL_NotInitialised,
  CL_SignonReply: CL_NotInitialised,
};
