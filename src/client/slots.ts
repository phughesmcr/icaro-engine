// Origin: WinQuake/cl_main.c; WinQuake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c; Ironwail Quake/cl_parse.c
// The client's entity and light slots, below the modules that fill them:
// parse/, fte.ts and particle_script.ts need these and are themselves
// imported by connection.ts and parse/.

import {
  LERP_RESETANIM,
  LERP_RESETMOVE,
  MAX_DLIGHTS,
  MAX_EDICTS,
} from "../sim/limits.ts";
import { DLight, Entity } from "../sim/entity_types.ts";
import { cl, clDlights, clEnsureEntities, clEntities } from "./session.ts";
import { clState } from "./client_state.ts";
import { clientHostCalls } from "./host_calls.ts";

/** @see WinQuake/cl_main.c CL_AllocDlight */
export function clAllocDlight(key: number): DLight {
  // first look for an exact key match
  if (key !== 0) {
    for (let i = 0; i < MAX_DLIGHTS; i++) {
      if (clDlights[i].key === key) {
        const dl = clDlights[i];
        dl.origin.fill(0);
        dl.radius = 0;
        dl.die = 0;
        dl.decay = 0;
        dl.minlight = 0;
        dl.key = key;
        dl.color.fill(1); //johnfitz -- lit support via lordhavoc
        return dl;
      }
    }
  }

  // then look for anything else
  for (let i = 0; i < MAX_DLIGHTS; i++) {
    if (clDlights[i].die < cl.time) {
      const dl = clDlights[i];
      dl.origin.fill(0);
      dl.radius = 0;
      dl.die = 0;
      dl.decay = 0;
      dl.minlight = 0;
      dl.key = key;
      dl.color.fill(1); //johnfitz -- lit support via lordhavoc
      return dl;
    }
  }

  const dl = clDlights[0];
  dl.origin.fill(0);
  dl.radius = 0;
  dl.die = 0;
  dl.decay = 0;
  dl.minlight = 0;
  dl.key = key;
  dl.color.fill(1); //johnfitz -- lit support via lordhavoc
  return dl;
}

/**
 * This error checks and tracks the total number of entities
 * @see WinQuake/cl_parse.c CL_EntityNum
 */
export function clEntityNum(num: number): Entity {
  //johnfitz -- check minimum number too (Ironwail cl_parse.c)
  if (num < 0) {
    clientHostCalls.hostError("CL_EntityNum: " + num + " is an invalid number");
  }

  if (num >= cl.numEntities) {
    if (num >= MAX_EDICTS) {
      clientHostCalls.hostError(
        "CL_EntityNum: " + num + " is an invalid number",
      );
    }
    clEnsureEntities(num + 1); // clEntities grows on demand (client.ts)
    while (cl.numEntities <= num) {
      clEntities[cl.numEntities].colormap = 0; // vid.colormap
      clEntities[cl.numEntities].lerpflags |= LERP_RESETMOVE | LERP_RESETANIM; //johnfitz
      cl.numEntities++;
    }
  }

  return clEntities[num];
}

/**
 * rTranslatePlayerSkin through the port (RenderSession.translatePlayerSkin):
 * the client hands over the slot's colours, which the renderer used to read
 * from cl.scores itself.
 */
export function clTranslatePlayerSkin(slot: number): void {
  if (clState.clRenderer !== null) {
    clState.clRenderer.session.translatePlayerSkin(
      slot,
      // svc_serverinfo allocates cl.scores; C reads it unchecked
      cl.scores[slot].colors,
    );
  }
}

// Particle effects: each entity number's trail and emit effect for the latest
// datagram, kept as entity scale is. entity_ext.ts fills it from PROTOCOL_ICARO
// (ICARO_EXT_ENTEFFECTS), fte.ts from FTE deltas, and clLinkPacketEntities
// draws them (connection.ts).
const clTrailnum = new Uint16Array(MAX_EDICTS);
const clEmitnum = new Uint16Array(MAX_EDICTS);
const clEffectsNums = new Uint16Array(MAX_EDICTS);
let clEffectsCount = 0;
/** @see Quakespasm-Spiked Quake/quakedef.h entity_state_t.traileffectnum */
export function clEntityTrailEffect(num: number): number {
  return num < MAX_EDICTS ? clTrailnum[num] : 0;
}

/** @see Quakespasm-Spiked Quake/quakedef.h entity_state_t.emiteffectnum */
export function clEntityEmitEffect(num: number): number {
  return num < MAX_EDICTS ? clEmitnum[num] : 0;
}

/** Forgets every entity's effects. */
export function clResetEntEffects(): void {
  for (let i = 0; i < clEffectsCount; i++) {
    clTrailnum[clEffectsNums[i]] = 0;
    clEmitnum[clEffectsNums[i]] = 0;
  }
  clEffectsCount = 0;
}

/**
 * One entity's effects, appended unchecked: for a list that follows
 * clResetEntEffects. `num` is below MAX_EDICTS.
 */
export function clAddEntityEffects(
  num: number,
  trail: number,
  emit: number,
): void {
  clEffectsNums[clEffectsCount++] = num;
  clTrailnum[num] = trail;
  clEmitnum[num] = emit;
}

/**
 * One entity's particle effects from an FTE delta (fte.ts), which keeps
 * them in netstate. clResetEntEffects forgets them at the next serverinfo.
 */
export function clSetEntityEffects(
  num: number,
  trail: number,
  emit: number,
): void {
  if (num >= MAX_EDICTS) return;
  if (clTrailnum[num] === 0 && clEmitnum[num] === 0) {
    if (trail === 0 && emit === 0) return;
    clEffectsNums[clEffectsCount++] = num;
  }
  clTrailnum[num] = trail;
  clEmitnum[num] = emit;
}
