// One agent_mcp.ts session on the test's own process and its engine, for the
// agent's tests that play a game and read engine state. A process runs one host,
// so the session opens on first use and every test of the file shares it.
// Origin: Icaro

import { assert, assertExists } from "./assert.ts";
import { local_open, mcp_session } from "./agent_mcp_client.ts";

/** Test options for the engine, which outlives the test that started it */
export const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

type ToolArguments = Record<string, unknown>;

/** The parts of a tools/call result the tests read */
interface ToolResult {
  content: { text: string }[];
  isError?: boolean;
}

/** The parts of an argument's JSON schema the tests read */
interface ArgumentSchema {
  type?: string;
  maximum?: number;
  description?: string;
}

/** The parts of a tools/list result the tests read */
interface ToolList {
  tools: {
    name: string;
    inputSchema: { properties: Record<string, ArgumentSchema> };
  }[];
}

let session_p: ReturnType<typeof mcp_session> | null = null;

function session(): ReturnType<typeof mcp_session> {
  return session_p ??= mcp_session({ open: local_open });
}

/** A tool's result, which may be an error */
export async function raw(
  name: string,
  args: ToolArguments = {},
): Promise<ToolResult> {
  return await (await session()).raw(name, args);
}

/** A tool's text; the test fails when the tool answers with an error */
export async function call(
  name: string,
  args: ToolArguments = {},
): Promise<string> {
  const r = await raw(name, args);
  assert(r.isError !== true, name + " failed: " + r.content[0].text);
  return r.content[0].text;
}

/** The schema of one of a tool's arguments, as the server lists it */
export async function argument_schema(
  tool: string,
  argument: string,
): Promise<ArgumentSchema> {
  const reply = await (await session()).request("tools/list", {});
  const { tools } = (reply as { result: ToolList }).result;
  const schema = tools.find((t) => t.name === tool)
    ?.inputSchema.properties[argument];
  assertExists(schema, tool + " has no argument " + argument);
  return schema;
}
