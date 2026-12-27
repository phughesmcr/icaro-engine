/**
 * The session operations both backends run where the engine is: in the headless
 * child itself (headless_child.ts), and in the browser child's page
 * (browser_backend.ts). Web-only: no C counterpart.
 *
 * It lives here and not in apps/headless/dev/ because a browser session may serve an
 * older checkout (ref), whose src/ would not have it.
 */

import type {
  AgentAction,
  AgentObserveOpts,
  AgentReport,
} from "../../apps/headless/agent/types.ts";

type AgentApi = typeof import("../../apps/headless/agent/api.ts");

/** The parts of the agent API that an older checkout (ref) may lack */
type NewerAgentApi =
  | "agentCancel"
  | "agentServerWorker"
  | "agentStateHashNow"
  | "agentTics";

type SessionAgentApi =
  & Omit<AgentApi, NewerAgentApi>
  & Partial<Pick<AgentApi, NewerAgentApi>>;

/** step's and observe's answer: the text, and its facts as fields */
export interface SessionObservation {
  text: string;
  data: AgentReport;
}

/** The operations, as globalThis.__icaroDev. They check what a script sent. */
export interface SessionOps {
  /** Takes the engine console's hook: agentAttach and agentDetach do too */
  hook(): void;
  attach(): void;
  /** "ok", "missing", or "failed" if the level did not start */
  map(name: unknown): Promise<"ok" | "missing" | "failed">;
  /** Runs console text and returns what the engine console printed */
  cmd(text: unknown): Promise<string>;
  /**
   * A result's tics and state hash (sessions.ts DevResult): the tics since
   * the page attached, and "" with no server Worker to hash, as in an
   * older checkout (ref)
   */
  stamp(): Promise<{ tic: number; hash: string }>;
  /** Stops a running step at its next tic; false clears the request */
  cancel(on?: boolean): void;
  /** The observation text by cursor (session_child.ts observe) */
  observe(
    opts: Pick<AgentObserveOpts, "ents" | "map" | "since">,
  ): SessionObservation;
  /**
   * The observation text, or with format "json" its object, and data: the
   * text's facts as fields, empty from an older checkout (ref)
   */
  step(
    action: AgentAction,
    tics: number,
    opts?: Pick<AgentObserveOpts, "ents" | "map" | "format">,
  ): Promise<SessionObservation>;
  // dev and eval answer with the JSON of their result, made here, so that
  // both backends turn values into JSON alike
  dev(module: unknown, fn: unknown, rest: unknown[]): Promise<string>;
  eval(source: unknown, rest: unknown[]): Promise<string>;
  /** eval where the server runs: in its Worker, or with none as eval */
  serverEval(source: unknown, rest: unknown[]): Promise<string>;
}

declare global {
  /** Missing until Dev_SessionOps has run, and again in a reloaded page */
  var __icaroDev: SessionOps | undefined;
}

/**
 * Makes the operations and keeps them as globalThis.__icaroDev. The browser
 * child sends this function's source to the page, so it may use nothing from
 * outside its own body.
 *
 * src and repo are the URLs of the engine's src/ and of the repository root,
 * each ending in "/". line gets every line the engine console prints.
 */
export async function Dev_SessionOps(
  src: string,
  repo: string,
  line: (text: string) => void,
): Promise<void> {
  // Highest step in one call: agentStep clamps to it, this refuses instead
  const MAX_TICS = 72 * 60;
  // any: the path is made at run time, so TypeScript can't know the module.
  // Each caller gives the result its module's type.
  const engine = (path: string) => import(src + path);
  const con: typeof import("../../src/console/console.ts") = await engine(
    "console/console.ts",
  );
  const agent: SessionAgentApi = await engine("../apps/headless/agent/api.ts");

  // The console has one hook. Every line goes to line() and to a running cmd,
  // and on to the agent's events once it is attached.
  let attached = false;
  let partial = "";
  let said: string[] | null = null; // the lines of the cmd that is running
  const tap = (text: string) => {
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
  const serverWorker = () => agent.agentServerWorker?.() ?? null;
  const linked = () => serverWorker() !== null;

  // again before each op: agentDetach and agentAttach take the hook
  const hook = () => con.conSetAgentHook(tap);

  /** eval's load: an engine module by its path from the repository root */
  const load = (path: string): Promise<unknown> => {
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

  const ops: SessionOps = {
    hook,
    attach() {
      agent.agentAttach("lockstep");
      attached = true;
      hook();
    },
    async map(name) {
      if (typeof name !== "string" || /^[^"\s;]+$/.test(name) === false) {
        throw new Error("map: bad map name " + JSON.stringify(name));
      }
      const pak: typeof import("../../src/fs/game_files.ts") = await engine(
        "fs/game_files.ts",
      );
      // checked before the running game ends
      if (await pak.comEnsureFile("maps/" + name + ".bsp") !== true) {
        return "missing";
      }
      const cmd: typeof import("../../src/console/cmd.ts") = await engine(
        "console/cmd.ts",
      );
      // so that the level counts as loaded only once the new one is
      const { srcCommand }: typeof import("../../src/console/cmd_state.ts") =
        await engine("console/cmd_state.ts");
      cmd.cmdExecuteString("disconnect", srcCommand);
      await agent.agentCommand("map " + name);
      // the server as the page sees it, whichever thread it is on
      let sv: { active: boolean; name: string };
      if (linked() === true) {
        const { localServer }: typeof import("../../src/host/local_server.ts") =
          await engine("host/local_server.ts");
        sv = localServer();
      } else {
        const state: typeof import("../../src/server/state.ts") = await engine(
          "server/state.ts",
        );
        sv = state.sv;
      }
      const client: typeof import("../../src/client/session.ts") = await engine(
        "client/session.ts",
      );
      const { SIGNONS }: typeof import("../../src/host/client_port.ts") =
        await engine("host/client_port.ts");
      if (
        sv.active !== true || sv.name.toLowerCase() !== name.toLowerCase() ||
        client.cls.signon !== SIGNONS
      ) return "failed";
      // The disconnect left the console down over the screen, and it slides
      // up only as frames run, which lockstep doesn't: the first shots would
      // be of the console. Up at once, as the end of a loading plaque has it.
      const { scrState }: typeof import("../../src/ui/screen_state.ts") =
        await engine("ui/screen_state.ts");
      scrState.scrConCurrent = 0;
      return "ok";
    },
    async cmd(text) {
      const lines: string[] = [];
      said = lines;
      try {
        await agent.agentCommand(text);
        // as the headless child's cmd answers (session_child.ts)
        return lines.length > 0 ? lines.join("\n") : "(no output)";
      } finally {
        said = null;
      }
    },
    async stamp() {
      return {
        tic: agent.agentTics?.() ?? 0,
        hash: (await agent.agentStateHashNow?.()) ?? "",
      };
    },
    cancel(on) {
      agent.agentCancel?.(on);
    },
    observe({ ents, map, since = "unread" }) {
      const data: AgentReport = {};
      const text = agent.agentObserve({
        ents,
        map,
        since,
        report: data,
        format: "text",
      });
      return { text, data };
    },
    async step(action, tics, opts) {
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      // only the observation's options: render and the rest stay the engine's
      const { format, ents, map } = opts ?? {};
      if (format !== undefined && format !== "text" && format !== "json") {
        throw new Error("step: format is text or json");
      }
      const data: AgentReport = {};
      const obs = await agent.agentStep(action, tics, {
        format,
        ents,
        map,
        report: data,
      });
      return {
        text: typeof obs === "string" ? obs : JSON.stringify(obs),
        data,
      };
    },
    async dev(module, fn, rest) {
      if (typeof module !== "string" || /^[a-z0-9_]+$/.test(module) !== true) {
        throw new Error("dev: bad module name " + JSON.stringify(module));
      }
      const mod: Record<string, unknown> = await engine(
        "../apps/headless/dev/" + module + ".ts",
      );
      const call = typeof fn === "string" && Object.hasOwn(mod, fn) === true ?
        mod[fn] :
        undefined;
      if (typeof fn !== "string" || typeof call !== "function") {
        throw new Error(
          "dev: " + module + " exports no function " + JSON.stringify(fn),
        );
      }
      // a call on the server's state runs in its Worker (dev/remote.ts)
      let remote: { value: unknown } | null = null;
      if (linked() === true) {
        const { devRemote }:
          typeof import("../../apps/headless/dev/remote.ts") = await engine(
            "../apps/headless/dev/remote.ts",
          );
        remote = await devRemote(module, fn, rest);
      }
      const value: unknown = remote === null ?
        await call(...rest) :
        remote.value;
      // a function that returns nothing answers "ok", so null is only ever a
      // value the function returned
      return JSON.stringify(value) ?? JSON.stringify("ok");
    },
    async eval(source, rest) {
      const guard: typeof import("../../apps/headless/dev/guard.ts") =
        await engine("../apps/headless/dev/guard.ts");
      guard.devCheckWrite("eval");
      // the page can't see a Worker's clients
      await serverWorker()?.probe("dev", ["guard", "devCheckWrite", ["eval"]]);
      const fn: unknown = (0, eval)("(" + source + "\n)");
      if (typeof fn !== "function") throw new Error("eval takes a function");
      return JSON.stringify(await fn(load, ...rest)) ?? "null";
    },
    async serverEval(source, rest) {
      const worker = serverWorker();
      if (worker === null) return await ops.eval(source, rest);
      const value = await worker.probe("eval", [source, ...rest]);
      return JSON.stringify(value) ?? "null";
    },
  };
  globalThis.__icaroDev = ops;
  hook();
}
