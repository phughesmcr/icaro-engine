/**
 * The session operations both backends run where the engine is: in the headless
 * child itself (headless_child.ts), and in the browser child's page
 * (browser_backend.js). Web-only: no C counterpart.
 *
 * It lives here and not in apps/headless/dev/ because a browser session may serve an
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
  // Highest step in one call: agentStep clamps to it, this refuses instead
  const MAX_TICS = 72 * 60;
  const engine = (path) => import(src + path);
  const con = await engine("console/console.ts");
  const agent = await engine("../apps/headless/agent/api.ts");

  // The console has one hook. Every line goes to line() and to a running cmd,
  // and on to the agent's events once it is attached.
  let attached = false;
  let partial = "";
  let said = null; // the lines of the cmd that is running
  const tap = (text) => {
    if (attached === true) agent.agentConsoleHook(text);
    partial += agent.agentCleanText(text);
    const end = partial.lastIndexOf("\n");
    if (end < 0) return;
    for (const each of partial.slice(0, end).split("\n")) {
      if (each.trim() === "") continue;
      said?.push(each.trimEnd());
      line(each);
    }
    partial = partial.slice(end + 1);
  };
  // the server is in a Worker the agent steps and probes; an older checkout
  // (ref) has none
  const linked = () => (agent.agentServerWorker?.() ?? null) !== null;

  // again before each op: agentDetach and agentAttach take the hook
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
    // the server's modules on this thread are empty then
    if (linked() === true && url.href.startsWith(src + "server/") === true) {
      throw new Error(
        "load: " + path + " runs in the server Worker; use " +
          "serverEval",
      );
    }
    return import(url.href);
  };

  const ops = {
    hook,
    attach() {
      agent.agentAttach("lockstep");
      attached = true;
      hook();
    },
    /** "ok", "missing", or "failed" if the level did not start */
    async map(name) {
      if (typeof name !== "string" || /^[^"\s;]+$/.test(name) === false) {
        throw new Error("map: bad map name " + JSON.stringify(name));
      }
      const pak = await engine("fs/game_files.ts");
      // checked before the running game ends
      if (await pak.comEnsureFile("maps/" + name + ".bsp") !== true) {
        return "missing";
      }
      const cmd = await engine("console/cmd.ts");
      // so that the level counts as loaded only once the new one is
      const { srcCommand } = await engine("console/cmd_state.ts");
      cmd.cmdExecuteString("disconnect", srcCommand);
      await agent.agentCommand("map " + name);
      // the server as the page sees it, whichever thread it is on
      const sv = linked() === true ?
        (await engine("host/local_server.ts")).localServer() :
        (await engine("server/state.ts")).sv;
      const client = await engine("client/session.ts");
      const { SIGNONS } = await engine("host/client_port.ts");
      if (
        sv.active !== true || sv.name.toLowerCase() !== name.toLowerCase() ||
        client.cls.signon !== SIGNONS
      ) return "failed";
      // The disconnect left the console down over the screen, and it slides
      // up only as frames run, which lockstep doesn't: the first shots would
      // be of the console. Up at once, as the end of a loading plaque has it.
      const { scrState } = await engine("ui/screen_state.ts");
      scrState.scrConCurrent = 0;
      return "ok";
    },
    /** Runs console text and returns what the engine console printed */
    async cmd(text) {
      said = [];
      try {
        await agent.agentCommand(text);
        // as the headless child's cmd answers (session_child.ts)
        return said.length > 0 ? said.join("\n") : "(no output)";
      } finally {
        said = null;
      }
    },
    /**
     * A result's tics and state hash (sessions.ts DevResult): the tics since
     * the page attached, and "" with no server Worker to hash, as in an
     * older checkout (ref)
     */
    async stamp() {
      return {
        tic: agent.agentTics?.() ?? 0,
        hash: (await agent.agentStateHashNow?.()) ?? "",
      };
    },
    /** Stops a running step at its next tic; false clears the request */
    cancel(on) {
      agent.agentCancel?.(on);
    },
    /** The observation text by cursor (session_child.ts observe) */
    observe({ ents, map, since = "unread" }) {
      const data = {};
      const text = agent.agentObserve({ ents, map, since, report: data });
      return { text, data };
    },
    /**
     * The observation text, or with format "json" its object, and data: the
     * text's facts as fields, empty from an older checkout (ref)
     */
    async step(action, tics, opts) {
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      // only the observation's options: render and the rest stay the engine's
      const { format, ents, map } = opts ?? {};
      if (format !== undefined && format !== "text" && format !== "json") {
        throw new Error("step: format is text or json");
      }
      const data = {};
      const obs = await agent.agentStep(action, tics, {
        format,
        ents,
        map,
        report: data,
      });
      return { text: format === "json" ? JSON.stringify(obs) : obs, data };
    },
    // dev and eval answer with the JSON of their result, made here, so that
    // both backends turn values into JSON alike
    async dev(module, fn, rest) {
      if (typeof module !== "string" || /^[a-z0-9_]+$/.test(module) !== true) {
        throw new Error("dev: bad module name " + JSON.stringify(module));
      }
      const mod = await engine("../apps/headless/dev/" + module + ".ts");
      if (
        typeof fn !== "string" || Object.hasOwn(mod, fn) === false ||
        typeof mod[fn] !== "function"
      ) {
        throw new Error(
          "dev: " + module + " exports no function " + JSON.stringify(fn),
        );
      }
      // a call on the server's state runs in its Worker (dev/remote.ts)
      const remote = linked() === true ?
        await (await engine("../apps/headless/dev/remote.ts"))
          .devRemote(module, fn, rest) :
        null;
      const value = remote === null ? await mod[fn](...rest) : remote.value;
      // a function that returns nothing answers "ok", so null is only ever a
      // value the function returned
      return JSON.stringify(value) ?? JSON.stringify("ok");
    },
    async eval(source, rest) {
      const guard = await engine("../apps/headless/dev/guard.ts");
      guard.devCheckWrite("eval");
      // the page can't see a Worker's clients
      if (linked() === true) {
        await agent.agentServerWorker().probe("dev", [
          "guard",
          "devCheckWrite",
          ["eval"],
        ]);
      }
      const fn = (0, eval)("(" + source + "\n)");
      if (typeof fn !== "function") throw new Error("eval takes a function");
      return JSON.stringify(await fn(load, ...rest)) ?? "null";
    },
    // eval where the server runs: in its Worker, or with none as eval
    async serverEval(source, rest) {
      if (linked() !== true) return await ops.eval(source, rest);
      const value = await agent.agentServerWorker()
        .probe("eval", [source, ...rest]);
      return JSON.stringify(value) ?? "null";
    },
  };
  globalThis.__icaroDev = ops;
  hook();
}
