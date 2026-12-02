// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Not in C. The client's side of the Renderer port (docs/engine-interfaces.md
// 2.1, 2.2, 2.4): the one RenderFrame, RenderWorld and SoundListener the
// client owns, allocated once at import and bound by CL_Host_Register. The
// clock, view entity and world are getters over the canonical client state,
// so they never go stale and the frame needs no per-frame copy (Golden Rule
// #4); V_RenderView writes the view fields before renderView. The arrays are
// getters too: this module sits inside the client's import cycle, and a
// top-level read of client.ts's exports could run before client.ts has.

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
import { sv_gravity } from "../phys_cvars.ts";
import { r_refdef } from "../render.ts";
import { cl_fog } from "../gl_fog.ts";
import { host_timing } from "../host_state.ts";
import { cl_state } from "./cl_state.ts";

/** RGBA screen blend (view.c v_blend): V_CalcBlend writes it. */
export const v_blend = new Float32Array(4);

/** @type {import("../render_port.ts").RenderFrame} */
export const cl_frame = {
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
  get refdef() {
    return r_refdef;
  },
  get viewentity() {
    return cl.viewentity;
  },
  get maxclients() {
    return cl.maxclients;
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
  get visedicts() {
    return cl_visedicts;
  },
  get numvisedicts() {
    return cl_state.cl_numvisedicts;
  },
  set numvisedicts(n) {
    cl_state.cl_numvisedicts = n;
  },
  get dlights() {
    return cl_dlights;
  },
  get lightstyles() {
    return cl_lightstyle;
  },
  get fog() {
    return cl_fog;
  },
};

/** @type {import("../render_port.ts").RenderWorld} */
export const cl_world = {
  get worldmodel() {
    return cl.worldmodel;
  },
  get model_precache() {
    return cl.model_precache;
  },
  get entities() {
    return cl_entities;
  },
  get static_entities() {
    return cl_static_entities;
  },
  get temp_entities() {
    return cl_temp_entities;
  },
};

/**
 * The sound listener (2.4). updateAudio copies the vectors from the
 * renderer's feedback; with no renderer (headless) they stay zero, as the
 * stub renderer left r_origin, vpn, vright and vup before.
 * @type {import("../render_port.ts").SoundListener}
 */
export const cl_listener = {
  origin: new Float32Array(3),
  forward: new Float32Array(3),
  right: new Float32Array(3),
  up: new Float32Array(3),
  get viewentity() {
    return cl.viewentity;
  },
  get worldmodel() {
    return cl.worldmodel;
  },
  get frametime() {
    return host_timing.host_frametime;
  },
};

/**
 * The client's particle calls (ParticleSink), forwarded to the renderer's
 * sink. With no renderer (headless) they do nothing, as particles with no
 * frame bound did before the port.
 * @type {import("../render_port.ts").ParticleSink}
 */
export const cl_particles = {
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
  clear() {
    const r = cl_state.cl_renderer;
    if (r !== null) r.particles.clear();
  },
};
