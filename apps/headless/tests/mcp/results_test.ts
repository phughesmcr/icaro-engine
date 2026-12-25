// apps/headless/mcp/results.ts: the pages of cmd's and log's output.

import { assert } from "../../../../tests/support/assert.ts";
import { cmd_page, op_answer, OUTPUTS, PAGE_CHARS } from "../../mcp/results.ts";

/** The parts of cmd's and log's data that the tests read */
type CmdPage = { output: string; next: number | null };
type LogPage = {
  entries: { seq: number; text: string }[];
  next: number;
  more: number;
};

Deno.test("results: cmd's pages end at lines, and join to the whole", () => {
  const lines = Array.from({ length: 900 }, (_, i) => "line " + i + " of it");
  for (const all of [lines.join("\n"), "x".repeat(PAGE_CHARS * 2 + 5)]) {
    let from: number | null = 0, joined = "", pages = 0;
    while (from !== null) {
      const page = cmd_page(all, from);
      const text = page.text, data = page.data as CmdPage;
      assert(data.output.length <= PAGE_CHARS, "a page over the cap");
      assert(text.startsWith(data.output), "the text has the page");
      if (data.next !== null) {
        assert(
          text.endsWith("cmd {from: " + data.next + "})"),
          text.slice(-80),
        );
        assert(all.includes("\n") === false || data.output.endsWith("\n"));
      }
      joined += data.output;
      from = data.next;
      pages++;
    }
    assert(joined === all && pages > 1, pages + " pages");
  }
  assert(cmd_page("short", 0).text === "short", "a short output is itself");
});

Deno.test("results: log's pages hold whole entries, and next reads on", () => {
  const log = Array.from({ length: 300 }, (_, seq) => ({
    seq,
    kind: "console",
    // one entry alone is over the cap
    text: seq === 200 ? "y".repeat(PAGE_CHARS * 2) : "entry " + seq,
  }));
  const seen = [];
  let since = 0, more = 1;
  while (more > 0) {
    const reply = { next: log.length, entries: log.slice(since) };
    const page = op_answer("log", {}, {
      text: JSON.stringify(reply),
      tic: 0,
      hash: "",
    });
    const text = page.text, data = page.data as LogPage;
    assert(text.length < PAGE_CHARS + 100, "a page of " + text.length);
    assert(text === JSON.stringify(data), "the text has the page");
    OUTPUTS.log.parse({ schema: "icaro.log/1", ...data, tic: 0 });
    seen.push(...data.entries.map((e) => e.seq));
    ({ next: since, more } = data);
  }
  assert(since === log.length && seen.length === log.length, "every entry");
  assert(seen.every((seq, i) => seq === i), "in order, once");
});

Deno.test("results: no page ends within a character", () => {
  const face = "\u{1f600}";
  const all = "a".repeat(PAGE_CHARS - 1) + face + "b";
  const first = cmd_page(all, 0).data as CmdPage;
  assert(first.output.isWellFormed(), "cmd's first page");
  assert(first.next === PAGE_CHARS - 1, "it stops before: " + first.next);
  assert(
    cmd_page(all, PAGE_CHARS - 1).data.output === face + "b",
    "cmd's next",
  );

  const text = "a".repeat(PAGE_CHARS / 2 - 1) + face + "b".repeat(PAGE_CHARS);
  const { data } = op_answer("log", {}, {
    text: JSON.stringify({
      next: 1,
      entries: [{ seq: 0, kind: "console", text }],
    }),
    tic: 0,
    hash: "",
  });
  assert((data as LogPage).entries[0].text.isWellFormed(), "log's cut entry");
});
