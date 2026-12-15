// Origin: Icaro
// The client's side of the Renderer port (docs/design/engine-interfaces.md
// 2.1, 2.2, 2.4): the one RenderFrame, RenderWorld and SoundListener the
// client owns, allocated once at import and bound by clHostRegister. The
// clock, replaceable client state and world model are getters over the
// canonical client state, so they never go stale and the frame needs no
// per-frame copy; vRenderView writes the view fields before renderView.
// The clock getters return doubles, so each read allocates a heap number:
// hot readers (rReadFrameClock) read it once a frame
// into a scratch (surface_anim.ts rReadFrameClock), not per surface. cl.time has
// writers in cl_main, cl_demo, tests and benches (clLerpPoint moves it
// mid-frame), so a per-frame copy here would go stale. The arrays and the
// refdef and fog objects are fixed at import and plain fields: Phase 5 removed
// the import cycle that once made them getters.

import {
  cl,
  clDlights,
  clEntities,
  clLightstyle,
  cls,
  clStaticEntities,
  clTempEntities,
  clVisedicts,
} from "./session.ts";
import { ca_connected, SIGNONS } from "../host/client_port.ts";
import { sv_gravity } from "../sim/phys_cvars.ts";
import { rRefdef } from "../render/frontend/refdef.ts";
import { clFog } from "../render/frontend/fog.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { clState } from "./client_state.ts";
import type { ParticleSink } from "./particle_sink.ts";
import type { SoundListener } from "../audio/sound_listener.ts";
import type { RenderFrame, RenderWorld } from "../platform/ports/view_port.ts";

/**
 * RGBA screen blend (view.c v_blend): V_CalcBlend writes it.
 * @see WinQuake/view.c v_blend
 */
export const vBlend = new Float32Array(4);

export const clFrame: RenderFrame = {
  get time() {
    return cl.time;
  },
  get oldtime() {
    return cl.oldtime;
  },
  get realtime() {
    return hostTiming.realtime;
  },
  get frametime() {
    return hostTiming.hostFrametime;
  },
  refdef: rRefdef,
  get viewentity() {
    return cl.viewentity;
  },
  get maxclients() {
    return cl.maxclients;
  },
  get forceunderwater() {
    return cl.forceunderwater;
  },
  get viewent() {
    return cl.viewent;
  },
  get signon() {
    return cls.state === ca_connected && cls.signon === SIGNONS;
  },
  get sv_gravity() {
    return sv_gravity.value;
  },
  drawviewmodel: false,
  drawworld: true,
  viewsdrawn: 0,
  viewtarget: null,
  skycamera: new Float32Array(3),
  skyspin: new Float32Array(4),
  skycameraon: false,
  vrbaseangles: new Float32Array(3),
  vrbaseorigin: new Float32Array(3),
  vrbaseknown: false,
  vBlend,
  v_gamma: 1,
  v_contrast: 1,
  visedicts: clVisedicts,
  get numvisedicts() {
    return clState.clNumvisedicts;
  },
  set numvisedicts(n) {
    clState.clNumvisedicts = n;
  },
  dlights: clDlights,
  lightstyles: clLightstyle,
  fog: clFog,
};

export const clWorld: RenderWorld = {
  get worldmodel() {
    return cl.worldmodel;
  },
  get modelPrecache() {
    return cl.modelPrecache;
  },
  entities: clEntities,
  staticEntities: clStaticEntities,
  tempEntities: clTempEntities,
};

/**
 * The sound listener (2.4). updateAudio copies the vectors from the
 * renderer's feedback; with no renderer (headless) they stay zero, as the
 * stub renderer left rOrigin, vpn, vright and vup before.
 */
export const clListener: SoundListener = {
  origin: new Float32Array(3),
  forward: new Float32Array(3),
  right: new Float32Array(3),
  up: new Float32Array(3),
  get viewentity() {
    return cl.viewentity;
  },
  get worldmodel() {
    // C: S_UpdateAmbientSounds does nothing unless cls.state == ca_connected
    return cls.state === ca_connected ? cl.worldmodel : null;
  },
  get frametime() {
    return hostTiming.hostFrametime;
  },
  get forceunderwater() {
    return cl.forceunderwater;
  },
};

/**
 * The client's particle calls (ParticleSink), forwarded to the sink the host
 * installed (fx/). With none (headless) they do nothing, as particles with no
 * frame bound did before the port.
 */
export const clParticles: ParticleSink = {
  runParticleEffect(org, dir, color, count) {
    const r = clState.clParticleSink;
    if (r !== null) {
      r.runParticleEffect(org, dir, color, count);
    }
  },
  rocketTrail(start, end, type) {
    const r = clState.clParticleSink;
    if (r !== null) {
      r.rocketTrail(start, end, type);
    }
  },
  entityParticles(ent) {
    const r = clState.clParticleSink;
    if (r !== null) r.entityParticles(ent);
  },
  particleExplosion(org) {
    const r = clState.clParticleSink;
    if (r !== null) r.particleExplosion(org);
  },
  particleExplosion2(org, colorStart, colorLength) {
    const r = clState.clParticleSink;
    if (r !== null) {
      r.particleExplosion2(org, colorStart, colorLength);
    }
  },
  blobExplosion(org) {
    const r = clState.clParticleSink;
    if (r !== null) r.blobExplosion(org);
  },
  lavaSplash(org) {
    const r = clState.clParticleSink;
    if (r !== null) r.lavaSplash(org);
  },
  teleportSplash(org) {
    const r = clState.clParticleSink;
    if (r !== null) r.teleportSplash(org);
  },
  particleWeather(mins, maxs, dir, count, colour, effect) {
    const r = clState.clParticleSink;
    if (r !== null) {
      r.particleWeather(mins, maxs, dir, count, colour, effect);
    }
  },
  clear() {
    const r = clState.clParticleSink;
    if (r !== null) r.clear();
  },
};
