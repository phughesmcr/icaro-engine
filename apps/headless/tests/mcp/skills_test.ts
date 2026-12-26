// apps/headless/mcp/skills.ts: the guide's text for the guide tool and the
// skill alike, with each profile's own topics and no other's tools.

import { assert } from "../../../../tests/support/assert.ts";
import { agent_guide_topics } from "../../agent/guide.ts";
import {
  GUIDE_SKILL,
  guide_skill_files,
  guide_text,
  guide_topics,
} from "../../mcp/skills.ts";

const EXTRA = { topic: "building", text: "How to build." };

Deno.test("skills: one SKILL.md and a file for each other topic, per profile", () => {
  for (const profile of ["play", "benchmark"] as const) {
    for (const extra of [null, EXTRA]) {
      const files = guide_skill_files(profile, extra);
      const topics = guide_topics(profile, extra);
      assert(topics[0] === "overview", "overview first");
      assert(
        topics.length ===
          agent_guide_topics(profile).length + (extra !== null ? 1 : 0),
        topics + "",
      );
      const paths = Object.keys(files).sort();
      const want = ["SKILL.md"].concat(
        topics.filter((t) => t !== "overview").map((t) => `references/${t}.md`),
      ).sort();
      assert(paths.join() === want.join(), profile + ": " + paths);
      for (const topic of topics.filter((t) => t !== "overview")) {
        assert(
          files[`references/${topic}.md`] === guide_text(topic, profile, extra),
          topic + " differs from the guide's",
        );
      }
      const head = files["SKILL.md"].split("\n---\n")[0];
      assert(head.startsWith("---\nname: " + GUIDE_SKILL + "\ndescription: "));
      assert(head.length < 1024, "description is long: " + head.length);
      assert(
        files["SKILL.md"].endsWith(
          "\n---\n" + guide_text("overview", profile, extra),
        ),
        "SKILL.md is the overview",
      );
      assert(
        (extra === null) ===
          !Object.keys(files).some((p) => p.includes("building")),
        "building belongs to its profile",
      );
    }
  }
});

Deno.test("skills: only benchmark's lacks exec", () => {
  assert(guide_topics("play", null).includes("exec"), "play has exec");
  assert(guide_topics("benchmark", null).includes("exec") === false, "bench");
  const files = guide_skill_files("benchmark", null);
  assert(Object.keys(files).some((p) => p.includes("exec")) === false, "file");
  assert(/\bexec\b/.test(Object.values(files).join("\n")) === false, "text");
  assert("references/exec.md" in guide_skill_files("play", null), "play file");
});

Deno.test("skills: benchmark's skill names no tool benchmark lacks", () => {
  const PLAY = /\b(goto|use \{|turn_to|attack \{|cmd|truth|map: N)\b/;
  for (const text of Object.values(guide_skill_files("benchmark", null))) {
    assert(PLAY.test(text) === false, text);
  }
});
