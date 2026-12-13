// Origin: Icaro
// Icaro Engine: agent interface, limits
// Web-only: the agent API's argument limits. A leaf module
// with no engine state, so apps/headless/agent_mcp.ts builds its tool schemas from
// them before the engine loads.

/** goto: tics before it gives up, at most and by default. */
export const GOTO_MAX_TICS = 72 * 120;
export const GOTO_DEFAULT_TICS = 72 * 30;

/** attack: tics before it gives up, at most and by default. */
export const ATTACK_MAX_TICS = 72 * 60;
export const ATTACK_DEFAULT_TICS = 72 * 10;

/** The ASCII map's width in cells, by default and at most. */
export const MAP_DEFAULT_SIZE = 21;
export const MAP_MAX_SIZE = 41;

/** rl tier: entities, rays and tics per step, by default and at most. */
export const RL_DEFAULT_ENTS = 16;
export const RL_MAX_ENTS = 64;
export const RL_DEFAULT_RAYS = 32;
export const RL_MAX_RAYS = 128;
export const RL_DEFAULT_TICS = 4;
export const RL_MAX_TICS = 72 * 60;
