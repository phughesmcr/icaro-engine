// apps/headless/agent/guide.ts: the MCP server's instructions and guide keep
// to each profile's tools and to the lengths clients cut at.

import { assert } from "../../../../tests/support/assert.ts";
import {
  agent_guide,
  agent_guide_topics,
  agent_instructions,
  GUIDE_BUTTONS,
  type GuideProfile,
} from "../../agent/guide.ts";
import { AGENT_BUTTONS } from "../../agent/types.ts";
import { DEV_INSTRUCTIONS } from "../../mcp/dev_tools.ts";

const PROFILES: readonly GuideProfile[] = ["play", "benchmark"];

Deno.test("guide: each profile's text names only its own tools", () => {
  const DEV = /\b(dev_read|dev_write|screenshot)\b/;
  const PLAY = /\b(goto|use \{|turn_to|attack \{|cmd|truth|map: N)\b/;
  for (const profile of PROFILES) {
    for (
      const text of [
        agent_instructions(profile),
        ...agent_guide_topics(profile).map((topic) =>
          agent_guide(topic, profile)
        ),
      ]
    ) {
      assert(DEV.test(text) === false, profile + ": " + text);
      assert(text.includes("undefined") === false, text);
      if (profile === "benchmark") {
        assert(PLAY.test(text) === false, "benchmark: " + text);
      }
    }
  }
});

Deno.test("guide: the instructions fit where clients cut them", () => {
  for (const profile of PROFILES) {
    const text = agent_instructions(profile);
    assert(text.length < 4096, profile + ": " + text.length);
    const head = text.slice(0, 512);
    for (const word of ["open", "start {session", "guide {topic}", "close"]) {
      assert(head.includes(word), profile + "'s first 512 lack " + word);
    }
    const rules = text.slice(0, 2000);
    assert(
      rules.includes("Repeatable runs") && rules.includes("Fair play"),
      profile + "'s rules come late",
    );
  }
  assert(DEV_INSTRUCTIONS.length < 4096, "dev: " + DEV_INSTRUCTIONS.length);
});

Deno.test("guide: its buttons are the agent's", () => {
  assert(GUIDE_BUTTONS === Object.keys(AGENT_BUTTONS).join(" "), GUIDE_BUTTONS);
});
