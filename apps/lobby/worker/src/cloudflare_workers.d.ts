// The part of `cloudflare:workers` that worker.ts uses. Cloudflare's own types
// (npm:@cloudflare/workers-types) aren't used: even a type-only import adds
// their globals to every file checked with it.

/** The base class of a Durable Object */
export abstract class DurableObject<Context, Env> {
  protected readonly ctx: Context;
  protected readonly env: Env;
  constructor(ctx: Context, env: Env);
}
