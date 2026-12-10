/**
 * The session operations both backends run where the engine is: in the headless
 * child itself (headless_child.ts), and in the browser child's page
 * (browser_backend.js). Web-only: no C counterpart.
 *
 * It lives here and not in src/app/dev/ because a browser session may serve an
 * older checkout (ref), whose src/ would not have it.
 */

/**
 * Makes the operations and keeps them as globalThis.__icaroDev. The browser
 * child sends this function's source to the page, so it may use nothing from
 * outside its own body.
 *
 * src and repo are the URLs of the engine's src/ and of the repository root,
 * each ending in "/". line gets every line the engine console prints.
 */
export async function Dev_SessionOps(src, repo, line) {
  // Highest step in one call: Agent_Step clamps to it, this refuses instead
  const MAX_TICS = 72 * 60;
  const engine = (path) => import(src + path);
  const con = await engine("core/console/console.ts");
  const agent = await engine("core/agent/agent.ts");

  // The console has one hook. Every line goes to line() and to a running cmd,
  // and on to the agent's events once it is attached.
  let attached = false;
  let partial = "";
  let said = null; // the lines of the cmd that is running
  const tap = (text) => {
    if (attached === true) agent.Agent_ConsoleHook(text);
    partial += agent.Agent_CleanText(text);
    const end = partial.lastIndexOf("\n");
    if (end < 0) return;
    for (const each of partial.slice(0, end).split("\n")) {
      if (each.trim() === "") continue;
      said?.push(each.trimEnd());
      line(each);
    }
    partial = partial.slice(end + 1);
  };
  // again before each op: Agent_Detach and Agent_Attach take the hook
  const hook = () => con.conSetAgentHook(tap);

  /** eval's load: an engine module by its path from the repository root */
  const load = (path) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) === true) {
      throw new Error(
        "load takes a path in the repository, not a URL: " + path,
      );
    }
    const url = new URL(path.replace(/^[\\/]+/, ""), repo);
    if (url.href.startsWith(repo) === false) {
      throw new Error("load: " + path + " is outside the repository");
    }
    return import(url.href);
  };

  const ops = {
    hook,
    attach() {
      agent.Agent_Attach("lockstep");
      attached = true;
      hook();
    },
    /** "ok", "missing", or "failed" if the level did not start */
    async map(name) {
      if (typeof name !== "string" || /^[^"\s;]+$/.test(name) === false) {
        throw new Error("map: bad map name " + JSON.stringify(name));
      }
      const pak = await engine("core/pak/pak.ts");
      // checked before the running game ends
      if (await pak.COM_EnsureFile("maps/" + name + ".bsp") !== true) {
        return "missing";
      }
      const cmd = await engine("core/console/cmd.ts");
      // so that the level counts as loaded only once the new one is
      const { srcCommand } = await engine("core/console/cmd_state.ts");
      cmd.cmdExecuteString("disconnect", srcCommand);
      await agent.Agent_Command("map " + name);
      const { sv } = await engine("core/server/server.ts");
      const client = await engine("core/client/client.ts");
      const { SIGNONS } = await engine("core/host/client_host.ts");
      if (
        sv.active !== true || sv.name.toLowerCase() !== name.toLowerCase() ||
        client.cls.signon !== SIGNONS
      ) return "failed";
      // The disconnect left the console down over the screen, and it slides
      // up only as frames run, which lockstep doesn't: the first shots would
      // be of the console. Up at once, as the end of a loading plaque has it.
      const { scr_state } = await engine("core/draw/scr_state.ts");
      scr_state.scr_con_current = 0;
      return "ok";
    },
    /** Runs console text and returns what the engine console printed */
    async cmd(text) {
      said = [];
      try {
        await agent.Agent_Command(text);
        return said.join("\n");
      } finally {
        said = null;
      }
    },
    /** The observation text, or with format "json" its object */
    async step(action, tics, opts) {
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      // only the observation's options: render and the rest stay the engine's
      const { format, ents, map } = opts ?? {};
      if (format !== undefined && format !== "text" && format !== "json") {
        throw new Error("step: format is text or json");
      }
      const obs = await agent.Agent_Step(action, tics, { format, ents, map });
      // as JSON alike from both backends, as dev's results are
      return format === "json" ? JSON.parse(JSON.stringify(obs)) : obs;
    },
    // dev and eval answer with the JSON of their result, made here, so that
    // both backends turn values into JSON alike
    async dev(module, fn, rest) {
      if (typeof module !== "string" || /^[a-z0-9_]+$/.test(module) !== true) {
        throw new Error("dev: bad module name " + JSON.stringify(module));
      }
      const mod = await engine("app/dev/" + module + ".ts");
      if (
        typeof fn !== "string" || Object.hasOwn(mod, fn) === false ||
        typeof mod[fn] !== "function"
      ) {
        throw new Error(
          "dev: " + module + " exports no function " + JSON.stringify(fn),
        );
      }
      // a function that returns nothing answers "ok", so null is only ever a
      // value the function returned
      return JSON.stringify(await mod[fn](...rest)) ?? JSON.stringify("ok");
    },
    async eval(source, rest) {
      const guard = await engine("app/dev/guard.ts");
      guard.Dev_CheckWrite("eval");
      const fn = (0, eval)("(" + source + "\n)");
      if (typeof fn !== "function") throw new Error("eval takes a function");
      return JSON.stringify(await fn(load, ...rest)) ?? "null";
    },
  };
  globalThis.__icaroDev = ops;
  hook();
}
