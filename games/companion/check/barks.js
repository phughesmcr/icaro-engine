// deno task dev-run games/companion/check/barks.js, with the companion game
// built into $ICARO_DATA/librequake/companion/ (README.md).
//
// Who says his canned lines. In a game with no server NPC code (browser-hosted
// or single-player) QuakeC prints them, one every 8 s at most. Once
// server/npc_tactics.ts is attached it says them instead, and QuakeC prints
// none. Once it stops, QuakeC prints them again. The monsters are removed, so
// each line is one the check asked for: "I'm hurt!" at 40 health, "I'm back."
// after a death.

async function setup(load) {
  const { sv } = await load("src/core/server/server.ts");
  const { PR_GetString } = await load("src/core/progs/progs.ts");
  const { ED_Free } = await load("src/core/progs/pr_edict.ts");
  const clock = await load("src/core/agent/agent_clock.ts");
  let grix = null;
  for (let i = 1; i < sv.num_edicts; i++) {
    const e = sv.edicts[i];
    if (e.free) continue;
    const cls = PR_GetString(e.v.classname);
    if (cls === "icaro_companion") grix = e;
    else if (cls.startsWith("monster_")) ED_Free(e);
  }
  const o = { npc: null, said: [] };
  o.run = (secs) => {
    for (let i = 0; i < secs * 72; i++) {
      clock.Agent_Tic();
      o.npc?.step();
    }
  };
  // well first, which arms the line again
  o.hurt = (secs) => {
    grix.v.health = 150;
    o.run(0.5);
    grix.v.health = 40;
    o.run(secs);
  };
  o.attach = async () => {
    const { startNpc } = await load("server/npc_tactics.ts");
    const npc = startNpc(null, "", { now: () => sv.time * 1000 });
    // what he decides for himself is initiative.js's, and would talk here
    const { Cvar_Set } = await load("src/core/cvar.ts");
    Cvar_Set("npc_initiative", "0");
    const step = npc.arbiter.step.bind(npc.arbiter);
    npc.arbiter.step = (now) => {
      const line = step(now);
      if (line !== null) o.said.push(line.key);
      return line;
    };
    o.npc = npc;
  };
  globalThis.__barks = o;
}

export default async function ({ open }) {
  const s = await open({
    base: "librequake",
    game: "companion",
    args: ["+coop", "1"],
    timeout: 600000,
  });
  await s.map("lq_e1m1");
  await s.cmd("god");
  await s.step(72 * 2);
  await s.eval(setup);

  const lines = async (from) =>
    (await s.log(from)).map((l) => l.text ?? "").filter((t) =>
      t.startsWith("Grix: ")
    );
  const phase = async (what) => {
    const from = await s.mark();
    await s.eval(what);
    return await lines(from);
  };

  const alone = await phase(() => {
    const o = globalThis.__barks;
    o.hurt(1);
  });
  // within 8 s of the last: not printed
  const soon = await phase(() => globalThis.__barks.hurt(1));
  const later = await phase(() => {
    const o = globalThis.__barks;
    o.run(8);
    o.hurt(1);
  });
  const attached = await phase(async () => {
    const o = globalThis.__barks;
    o.run(8);
    await o.attach();
    o.run(1);
    o.hurt(8);
  });
  const arbiter = await s.eval(() => [...globalThis.__barks.said]);
  const detached = await phase(() => {
    const o = globalThis.__barks;
    o.npc = null;
    o.run(10);
    o.hurt(1);
  });

  const hurt = (l) => l.length === 1 && l[0] === "Grix: I'm hurt!";
  const pass = {
    alone: hurt(alone),
    cooldown: soon.length === 0 && hurt(later),
    // the one line printed is the arbiter's: QuakeC added none
    attached: attached.length === 1 && arbiter.join() === "selfHurt",
    detached: hurt(detached),
  };
  return {
    pass: Object.values(pass).every(Boolean),
    steps: pass,
    alone,
    soon,
    later,
    attached,
    arbiter,
    detached,
  };
}
