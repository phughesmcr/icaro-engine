// Not in C. The client's side of the Renderer port (docs/engine-interfaces.md
// 2.1, 2.2, 2.4): the one RenderFrame, RenderWorld and SoundListener the
// client owns, allocated once at import and bound by CL_Host_Register. The
// clock, view entity and world are getters over the canonical client state,
// so they never go stale and the frame needs no per-frame copy (Golden Rule
// #4); V_RenderView writes the view fields before renderView. The arrays are
// getters too: this module sits inside the client's import cycle, and a
// top-level read of client.js's exports could run before client.js has.

import {
  ca_connected,
  cl,
  cl_dlights,
  cl_entities,
  cl_lightstyle,
  cl_numvisedicts,
  cl_static_entities,
  cl_temp_entities,
  cl_visedicts,
  cls,
  set_cl_numvisedicts,
  SIGNONS,
} from "./client.js";
import { sv_gravity } from "./sv_phys.js";
import { r_refdef } from "../../core/render.js";
import { cl_fog } from "../../core/gl_fog.js";
import { host_timing } from "./host_state.ts";

/** RGBA screen blend (view.c v_blend): V_CalcBlend writes it. */
export const v_blend = new Float32Array(4);

/** @type {import("../../core/render_port.ts").RenderFrame} */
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
    return cl_numvisedicts;
  },
  set numvisedicts(n) {
    set_cl_numvisedicts(n);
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

/** @type {import("../../core/render_port.ts").RenderWorld} */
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
 * @type {import("../../core/render_port.ts").SoundListener}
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
 * The renderer the client was registered with (CL_Host_Register), or null
 * for a host that draws nothing (the headless host, decision 4).
 * @type {import("../../core/render_port.ts").Renderer | null}
 */
export let cl_renderer = null;

export function set_cl_renderer(renderer) {
  cl_renderer = renderer;
}

/**
 * The client's particle calls (ParticleSink), forwarded to the renderer's
 * sink. With no renderer (headless) they do nothing, as particles with no
 * frame bound did before the port.
 * @type {import("../../core/render_port.ts").ParticleSink}
 */
export const cl_particles = {
  runParticleEffect(org, dir, color, count) {
    if (cl_renderer !== null) {
      cl_renderer.particles.runParticleEffect(org, dir, color, count);
    }
  },
  rocketTrail(start, end, type) {
    if (cl_renderer !== null) {
      cl_renderer.particles.rocketTrail(start, end, type);
    }
  },
  entityParticles(ent) {
    if (cl_renderer !== null) cl_renderer.particles.entityParticles(ent);
  },
  particleExplosion(org) {
    if (cl_renderer !== null) cl_renderer.particles.particleExplosion(org);
  },
  particleExplosion2(org, colorStart, colorLength) {
    if (cl_renderer !== null) {
      cl_renderer.particles.particleExplosion2(org, colorStart, colorLength);
    }
  },
  blobExplosion(org) {
    if (cl_renderer !== null) cl_renderer.particles.blobExplosion(org);
  },
  lavaSplash(org) {
    if (cl_renderer !== null) cl_renderer.particles.lavaSplash(org);
  },
  teleportSplash(org) {
    if (cl_renderer !== null) cl_renderer.particles.teleportSplash(org);
  },
  clear() {
    if (cl_renderer !== null) cl_renderer.particles.clear();
  },
};
