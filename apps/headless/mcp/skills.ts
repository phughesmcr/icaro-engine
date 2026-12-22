// Origin: Icaro
//
// The guide, as agent-mcp serves it: the text the guide tool answers, and the
// same text as one MCP skill (the Skills extension, SEP-2640, through the
// SDK's ext/skills), readable as skill:// resources. One source:
// agent/guide.ts's topics, and the dev profile's building topic. A client
// without the extension never sees the skill and has the tool. Web-only: no
// C counterpart.
//
// Leaf: imports the guide and the SDK, never the dev tools (a profile's
// extra topic is passed in), so every profile may load it.

import {
  memorySkillFiles,
  type Skill,
  SkillCatalog,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import {
  agent_guide,
  agent_guide_topics,
  type GuideProfile,
  type GuideTopic,
} from "../agent/guide.ts";

/** A topic that only one profile has (the dev profile's building) */
export interface GuideExtra {
  topic: string;
  text: string;
}

/** The skill's name and folder: skill://icaro/SKILL.md */
export const GUIDE_SKILL = "icaro";

/** The topics a profile's guide answers, overview first: benchmark has no exec */
export function guide_topics(
  profile: GuideProfile,
  extra: GuideExtra | null,
): string[] {
  return [
    ...agent_guide_topics(profile),
    ...(extra !== null ? [extra.topic] : []),
  ];
}

/** One topic's text: what the guide tool answers, and the skill's file */
export function guide_text(
  topic: string,
  profile: GuideProfile,
  extra: GuideExtra | null,
): string {
  if (extra !== null && topic === extra.topic) return extra.text;
  return agent_guide(topic as GuideTopic, profile) +
    (topic === "overview" ?
      "\nTopics: " + guide_topics(profile, extra).join(", ") + "." :
      "");
}

/** The skill's files, by path under its folder: SKILL.md, references/<topic>.md */
export function guide_skill_files(
  profile: GuideProfile,
  extra: GuideExtra | null,
): Record<string, string> {
  const others = guide_topics(profile, extra).filter((topic) =>
    topic !== "overview"
  );
  const description =
    "How to play Quake and games like it with the icaro tools, " +
    "with no screen: opening a session, starting a fair and repeatable run, " +
    "and reading the text observations. Read this first, then " +
    others.map((topic) => `references/${topic}.md`).join(", ") + ".";
  const files: Record<string, string> = {
    "SKILL.md": `---\nname: ${GUIDE_SKILL}\ndescription: ${
      JSON.stringify(description)
    }\n---\n${guide_text("overview", profile, extra)}`,
  };
  for (const topic of others) {
    files[`references/${topic}.md`] = guide_text(topic, profile, extra);
  }
  return files;
}

/**
 * The guide as the Skills extension, for McpServer's extensions. Lists
 * nothing in resources/list, so a client without the extension sees the
 * server as it was: the skill is found through skills/list, or read by URI.
 * A URI the skill doesn't have is an error that names no path. Built from
 * memory, so nothing on the disk is read.
 */
export function guide_skills(
  profile: GuideProfile,
  extra: GuideExtra | null,
): SkillsExtension {
  const files = guide_skill_files(profile, extra);
  let catalog: Promise<SkillCatalog> | null = null;
  const load = () =>
    catalog ??= SkillsExtension.load(
      // the adapter's root holds skill folders
      memorySkillFiles(Object.fromEntries(
        Object.entries(files).map(([path, text]) => [
          `${GUIDE_SKILL}/${path}`,
          text,
        ]),
      )),
      // a warning goes to stderr, which is the log: it should never fire
      { strict: true },
    );
  return new SkillsExtension({
    source: {
      async list() {
        return { skills: [...(await load()).entries] };
      },
      async get(uri) {
        return (await load()).entries.find((skill: Skill) => skill.uri === uri);
      },
      read(uri) {
        const prefix = `skill://${GUIDE_SKILL}/`;
        const path = uri.startsWith(prefix) ? uri.slice(prefix.length) : null;
        const text = path !== null && Object.hasOwn(files, path) ?
          files[path] :
          undefined;
        return Promise.resolve(
          text === undefined ? undefined : { text, mimeType: "text/markdown" },
        );
      },
    },
  });
}
