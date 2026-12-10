// Origin: Icaro
// The client's side of the Renderer port (docs/design/engine-interfaces.md
// 2.1, 2.2, 2.4): the one RenderFrame, RenderWorld and SoundListener the
// client owns, allocated once at import and bound by CL_Host_Register. The
// clock, replaceable client state and world model are getters over the
// canonical client state, so they never go stale and the frame needs no
// per-frame copy; V_RenderView writes the view fields before renderView.
// The clock getters return doubles, so each read allocates a heap number:
// hot readers (R_TextureAnimation, R_DrawTurbSurface) read it once a frame
// into a scratch (gl_surf_anim.ts R_ReadFrameClock), not per surface. cl.time has
// writers in cl_main, cl_demo, tests and benches (CL_LerpPoint moves it
// mid-frame), so a per-frame copy here would go stale. The arrays and the
// refdef and fog objects are fixed at import and plain fields: Phase 5 removed
// the import cycle that once made them getters.

import {
  ca_connected,
  cl,
  cl_dlights,
  cl_entities,
  cl_lightstyle,
  cl_static_entities,
  cl_temp_entities,
  cl_visedicts,
  cls,
  SIGNONS,
} from "./client.ts";
import { sv_gravity } from "../common/phys_cvars.ts";
import { r_refdef } from "../draw/render.ts";
import { cl_fog } from "../draw/gl_fog.ts";
import { host_timing } from "../host/host_state.ts";
import { cl_state } from "./cl_state.ts";
import type {
  ParticleSink,
  RenderFrame,
  RenderWorld,
  SoundListener,
} from "../draw/render_port.ts";

/** RGBA screen blend (view.c v_blend): V_CalcBlend writes it. */
export const v_blend = new Float32Array(4);

export const cl_frame: RenderFrame = {
  get time() {
    return cl.time;
  },
  get oldtime() {
    return cl.oldtime;
  },
  get realtime() {
    return host_timing.realtime;
  },
  get frametime() {
    return host_timing.host_frametime;
  },
  refdef: r_refdef,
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
  v_blend: v_blend,
  v_gamma: 1,
  v_contrast: 1,
  visedicts: cl_visedicts,
  get numvisedicts() {
    return cl_state.cl_numvisedicts;
  },
  set numvisedicts(n) {
    cl_state.cl_numvisedicts = n;
  },
  dlights: cl_dlights,
  lightstyles: cl_lightstyle,
  fog: cl_fog,
};

export const cl_world: RenderWorld = {
  get worldmodel() {
    return cl.worldmodel;
  },
  get model_precache() {
    return cl.model_precache;
  },
  entities: cl_entities,
  static_entities: cl_static_entities,
  temp_entities: cl_temp_entities,
};

/**
 * The sound listener (2.4). updateAudio copies the vectors from the
 * renderer's feedback; with no renderer (headless) they stay zero, as the
 * stub renderer left r_origin, vpn, vright and vup before.
 */
export const cl_listener: SoundListener = {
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
    return host_timing.host_frametime;
  },
  get forceunderwater() {
    return cl.forceunderwater;
  },
};

/**
 * The client's particle calls (ParticleSink), forwarded to the renderer's
 * sink. With no renderer (headless) they do nothing, as particles with no
 * frame bound did before the port.
 */
export const cl_particles: ParticleSink = {
  runParticleEffect(org, dir, color, count) {
    const r = cl_state.cl_renderer;
    if (r !== null) {
      r.particles.runParticleEffect(org, dir, color, count);
    }
  },
  rocketTrail(start, end, type) {
    const r = cl_state.cl_renderer;
    if (r !== null) {
      r.particles.rocketTrail(start, end, type);
    }
  },
  entityParticles(ent) {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.entityParticles(ent);
  },
  particleExplosion(org) {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.particleExplosion(org);
  },
  particleExplosion2(org, colorStart, colorLength) {
    const r = cl_state.cl_renderer;
    if (r !== null) {
      r.particles.particleExplosion2(org, colorStart, colorLength);
    }
  },
  blobExplosion(org) {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.blobExplosion(org);
  },
  lavaSplash(org) {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.lavaSplash(org);
  },
  teleportSplash(org) {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.teleportSplash(org);
  },
  particleWeather(mins, maxs, dir, count, colour, effect) {
    const r = cl_state.cl_renderer;
    if (r !== null) {
      r.particles.particleWeather(mins, maxs, dir, count, colour, effect);
    }
  },
  clear() {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.clear();
  },
};
