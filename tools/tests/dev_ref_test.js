/**
 * tools/dev/ref.ts on made-up sources and a made-up git: no clone, no network.
 */

import {
  ensureReference,
  findInC,
  findInTs,
  formatFound,
  REFERENCES,
  searchIcaro,
  searchReference,
} from "../dev/ref.ts";
import { assert, assertEqual, assertJson } from "../../tests/support/assert.ts";

const SCREEN_C = [
  "/*",
  "==================",
  "SCR_CalcFov",
  "==================",
  "*/",
  'cvar_t\t\tscr_zoomfov = {"zoom_fov","30",CVAR_ARCHIVE};\t// 10 - 170',
  'static cvar_t host_speeds = {"host_speeds", DEFAULT_SPEEDS};',
  '// cvar_t old = {"zoom_fov","90"};',
  "float SCR_CalcFov (float fov);",
  "float SCR_CalcFov (float fov)",
  "{",
  "\treturn SCR_CalcFov (fov);",
  "}",
  "static void",
  "SCR_Init (void /* nothing */)",
  "{",
  '\tCmd_AddCommand ("sizeup",SCR_SizeUp_f);',
  '\tCmd_AddCommand_ClientCommand("ping", Host_Ping_f);',
  '//\tCmd_AddCommand ("sizeup",Old_f);',
  "}",
  "",
].join("\r\n");

/** The fields of each definition that say what and where. */
function brief(definitions) {
  return definitions.map(({ kind, line, value }) =>
    value === undefined ? [kind, line] : [kind, line, value]
  );
}

const inC = (name) => brief(findInC("Quake/gl_screen.c", SCREEN_C, name));

Deno.test("a C cvar is found by its name or its identifier", () => {
  assertJson(inC("zoom_fov"), [["cvar", 6, "30"]]);
  assertJson(inC("scr_zoomfov"), [["cvar", 6, "30"]]);
  assertJson(inC("host_speeds"), [["cvar", 7, "DEFAULT_SPEEDS"]]);
});

Deno.test("a C function is where its body is, not its prototype or calls", () => {
  assertJson(inC("SCR_CalcFov"), [["function", 10]]);
  assertJson(inC("SCR_Init"), [["function", 15]]);
  assertJson(inC("SCR_SizeUp_f"), []);
});

Deno.test("C commands are found, and commented-out ones aren't", () => {
  assertJson(inC("sizeup"), [["command", 17]]);
  assertJson(inC("ping"), [["command", 18]]);
});

Deno.test("builtins are read from both table forms of the pr_ files", () => {
  const table = [
    "static builtin_t pr_builtin[] = {",
    "\tPF_setorigin,\t// void(entity e, vector o) setorigin\t= #2",
    '\t{"sin",\t\tPF_BOTH(PF_Sin),\t60,\tDP_QC_SINCOS},\t// float(float a)',
    '\t{"setmodel",\tPF_SSQC(PF_setmodel),\t3},\t// void() setmodel = #3',
    "};",
  ].join("\n");
  const find = (name, path = "Quake/pr_cmds.c") =>
    brief(findInC(path, table, name));
  assertJson(find("setorigin"), [["builtin", 2, "2"]]);
  assertJson(find("sin"), [["builtin", 3, "60"]]);
  assertJson(find("setmodel"), [["builtin", 4, "3"]]);
  assertJson(find("sin", "Quake/gl_screen.c"), []);
});

const SCREEN_TS = [
  '/** new Cvar("zoom_fov", "1") */',
  'export const sv_gravity = new Cvar("sv_gravity", "800", false, true);',
  "export const cl_rollspeed = new Cvar(",
  '  "cl_rollspeed",',
  '  "200",',
  ");",
  "const scr_zoomfov = {",
  '  name: "zoom_fov",',
  '  string: "30",',
  "  value: 30,",
  "};",
  'const url = "http://example.test/*";',
  "export async function SCR_Init<T>(): void {",
  '  cmdAddCommand("sizeup", SCR_SizeUp_f);',
  "}",
  "const SCR_SizeUp_f = (): void => {};",
].join("\n");

Deno.test("Icaro's cvar, command and function forms are found", () => {
  const find = (name) =>
    brief(findInTs("src/core/gl_screen.ts", SCREEN_TS, name));
  assertJson(find("sv_gravity"), [["cvar", 2, "800"]]);
  assertJson(find("cl_rollspeed"), [["cvar", 3, "200"]]);
  assertJson(find("zoom_fov"), [["cvar", 7, "30"]]);
  assertJson(find("scr_zoomfov"), [["cvar", 7, "30"]]);
  assertJson(find("SCR_Init"), [["function", 13]]);
  assertJson(find("sizeup"), [["command", 14]]);
  assertJson(find("SCR_SizeUp_f"), [["function", 16]]);
});

Deno.test("a C function renamed here is found by the @see that cites it", () => {
  const source = [
    "/**",
    " * @see WinQuake/sv_phys.c SV_Physics_Toss",
    " */",
    "function svPhysicsToss(ent: Edict): void {} // not SV_Physics_Toss",
    "// @see WinQuake/sv_phys.c SV_Physics_TossAll",
  ].join("\n");
  assertJson(
    brief(findInTs("src/server/physics.ts", source, "SV_Physics_Toss")),
    [["port", 2]],
  );
});

Deno.test("Icaro's builtin tables are read", () => {
  const table = [
    "  PF_setorigin, // void(entity e, vector o) setorigin = #2;",
    '  ["sin", pfSin, 60, "DP_QC_SINCOSSQRTPOW"], // float(float angle)',
    '  ["stof", pf.pfStof, 81],',
  ].join("\n");
  const find = (name) =>
    brief(findInTs("src/server/builtins/server_builtins.ts", table, name));
  assertJson(find("setorigin"), [["builtin", 1, "2"]]);
  assertJson(find("sin"), [["builtin", 2, "60"]]);
  assertJson(find("stof"), [["builtin", 3, "81"]]);
});

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const exit = (code, stderr = "") => ({ code, stdout: "", stderr });

Deno.test("a reference is searched at its commit, not its checkout", async () => {
  const calls = [];
  const git = (args) => {
    calls.push(args.slice(2).join(" "));
    return Promise.resolve(
      args[2] === "grep" ?
        ok(
          'abc:Quake/gl_screen.c:6:cvar_t scr_zoomfov = {"zoom_fov"};\n' +
            "abc:Quake/gl_screen.c:8:// zoom_fov\n",
        ) :
        ok(SCREEN_C),
    );
  };
  const found = await searchReference(git, "/c/iw", "abc", "zoom_fov");
  assertJson(calls, [
    "grep -n -I -w -F -e zoom_fov abc -- *.c *.h",
    "show abc:Quake/gl_screen.c",
  ]);
  assertJson(found.mentions, ["Quake/gl_screen.c:6", "Quake/gl_screen.c:8"]);
  assertEqual(
    formatFound("Ironwail", found),
    "Ironwail\n  cvar     Quake/gl_screen.c:6  " +
      '"zoom_fov" default "30" (scr_zoomfov)',
  );
});

Deno.test("no match is an answer; a failed search is an error", async () => {
  const none = await searchReference(
    () => Promise.resolve(exit(1)),
    "/c/id",
    "abc",
    "zoom_fov",
  );
  assertEqual(
    formatFound("id Quake", none),
    "id Quake\n  not there: no line has the name",
  );
  let message = "";
  try {
    await searchIcaro(
      () => Promise.resolve(exit(128, "fatal: not a git repository")),
      "/nowhere",
      "zoom_fov",
      () => Promise.resolve(""),
    );
  } catch (error) {
    message = error.message;
  }
  assert(message.includes("not a git repository"), message);
});

Deno.test("a name that is only mentioned is not reported as absent", () => {
  const mentions = ["a.c:1", "a.c:2", "a.c:3", "b.c:4"];
  assertEqual(
    formatFound("QuakeSpasm", { definitions: [], mentions }),
    "QuakeSpasm\n  no definition found; 4 line(s) mention it: " +
      "a.c:1, a.c:2, a.c:3, ...",
  );
});

/** A git whose clones hold the commits in `held`. */
function fakeGit({ held = [], cloneFails = [], shallow = true } = {}) {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "clone") {
      const dir = args.at(-1);
      return Promise.resolve(
        cloneFails.includes(dir) ? exit(128, "read-only") : ok(),
      );
    }
    const command = args[2];
    if (command === "cat-file") {
      const sha = args.at(-1).replace("^{commit}", "");
      return Promise.resolve(held.includes(sha) ? ok() : exit(128));
    }
    if (command === "rev-parse") return Promise.resolve(ok(`${shallow}\n`));
    if (command === "fetch") held.push(args.at(-1));
    return Promise.resolve(ok());
  };
  return { git, calls };
}

const IRONWAIL = REFERENCES[2];
const { commit, url } = IRONWAIL;
const bases = ["/tmp", "/other"];

Deno.test("the skill's clone is reused as it is", async () => {
  const { git, calls } = fakeGit({ held: [commit] });
  const exists = (path) => Promise.resolve(path === "/other/ironwail/.git");
  assertEqual(
    await ensureReference(IRONWAIL, { git, exists, bases }),
    "/other/ironwail",
  );
  assertJson(calls, [`-C /other/ironwail cat-file -e ${commit}^{commit}`]);
});

Deno.test("a clone without the pinned commit fetches just that", async () => {
  for (const shallow of [true, false]) {
    const { git, calls } = fakeGit({ shallow });
    const exists = () => Promise.resolve(true);
    await ensureReference(IRONWAIL, { git, exists, bases });
    const depth = shallow ? " --depth 1" : "";
    assert(
      calls.includes(`-C /tmp/ironwail fetch -q${depth} ${url} ${commit}`),
      calls.join("\n"),
    );
  }
});

Deno.test("with no clone, one is made where the skill would", async () => {
  const exists = () => Promise.resolve(false);
  const { git, calls } = fakeGit({ cloneFails: ["/tmp/ironwail"] });
  assertEqual(
    await ensureReference(IRONWAIL, { git, exists, bases }),
    "/other/ironwail",
  );
  assertEqual(calls[1], `clone -q --depth 1 ${url} /other/ironwail`);

  const offline = fakeGit({
    cloneFails: ["/tmp/ironwail", "/other/ironwail"],
  });
  let message = "";
  try {
    await ensureReference(IRONWAIL, { git: offline.git, exists, bases });
  } catch (error) {
    message = error.message;
  }
  assert(message.startsWith("can't clone"), message);
});
