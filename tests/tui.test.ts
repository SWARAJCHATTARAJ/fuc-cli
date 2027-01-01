import { describe, it, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelMessage } from "ai";
import { PassThrough } from "node:stream";
import { CANCELLED, completeInput, readInput } from "../tui/input.ts";
import { formatToolCall } from "../tui/render.ts";
import { getAIErrorMessage } from "../ai/errors.ts";
import { compactMessages, needsCompaction, splitPoint, transcriptOf, SUMMARY_PREFIX } from "../modes/session/compact.ts";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("tab completion", () => {
  const commands = ["help", "model", "memory", "compact"];

  it("completes slash commands", () => {
    expect(completeInput("/m", commands, ".")).toEqual([["/model", "/memory"], "/m"]);
    expect(completeInput("/comp", commands, ".")[0]).toEqual(["/compact"]);
  });

  it("completes @file paths inside the workspace only", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fuc-complete-"));
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "app.ts"), "");
    fs.writeFileSync(path.join(root, "readme.md"), "");
    fs.mkdirSync(path.join(root, "node_modules"));

    expect(completeInput("fix @sr", commands, root)).toEqual([["@src/"], "@sr"]);
    expect(completeInput("look at @src/a", commands, root)).toEqual([["@src/app.ts"], "@src/a"]);
    expect(completeInput("@", commands, root)[0]).not.toContain("@node_modules/");
    expect(completeInput("@../", commands, root)[0]).toEqual([]);
    expect(completeInput("plain text", commands, root)).toEqual([[], "plain text"]);
  });
});

describe("tool call line", () => {
  it("never shows raw JSON", () => {
    expect(strip(formatToolCall("search_files", { pattern: "*.py" }))).toContain("Search  *.py");
    expect(strip(formatToolCall("list_skills", {}))).not.toContain("{");
    // Models often send blank strings; those must not leave an empty target.
    expect(strip(formatToolCall("list_files", { path: "" }))).toMatch(/List\s+\.$/);
    expect(strip(formatToolCall("search_files", { root: "", pattern: "**/*.py" }))).toMatch(/Search\s+\*\*\/\*\.py$/);
    expect(strip(formatToolCall("search_files", { root: "src", pattern: "" , content_contains: "TODO" }))).toContain('src "TODO"');
    expect(strip(formatToolCall("edit_file", { path: "a.ts", old_text: "x", new_text: "y\nz" }))).toContain("-1 +2 lines");
  });
});

describe("friendly errors", () => {
  it("explains malformed tool calls and long conversations", () => {
    const tool = Object.assign(new Error("Failed to parse tool call arguments as JSON"), { statusCode: 400 });
    expect(getAIErrorMessage(tool)).toContain("/model");
    const long = Object.assign(new Error("This model's maximum context length is 8192 tokens"), { statusCode: 400 });
    expect(getAIErrorMessage(long)).toContain("/compact");
  });
});

describe("context compaction", () => {
  const turn = (i: number): ModelMessage[] => [
    { role: "user", content: `question ${i}` },
    {
      role: "assistant",
      content: [
        { type: "text", text: `answer ${i}` },
        { type: "tool-call", toolCallId: `c${i}`, toolName: "read_file", input: { path: `f${i}.ts` } },
      ],
    } as ModelMessage,
    {
      role: "tool",
      content: [{ type: "tool-result", toolCallId: `c${i}`, toolName: "read_file", output: { type: "text", value: "x".repeat(1000) } }],
    } as ModelMessage,
  ];
  const history = Array.from({ length: 10 }, (_, i) => turn(i)).flat();

  it("summarises the old part and keeps recent messages verbatim, starting at a user message", async () => {
    let seen = "";
    const { messages, compacted } = await compactMessages(history, async (t) => {
      seen = t;
      return "- user asked 8 questions";
    });
    expect(compacted).toBeGreaterThan(0);
    expect(String(messages[0]!.content)).toStartWith(SUMMARY_PREFIX);
    expect(messages[2]!.role).toBe("user");
    expect(messages.slice(2)).toEqual(history.slice(compacted));
    expect(seen).toContain("used read_file on f0.ts");
    expect(seen).toContain("(result: xxx"); // real output shape is read…
    expect(seen).not.toContain("x".repeat(400)); // …and shortened
    expect(seen).not.toContain('"type"');
  });

  it("leaves short or un-summarisable histories alone", async () => {
    expect((await compactMessages(history.slice(0, 3), async () => "s")).compacted).toBe(0);
    expect((await compactMessages(history, async () => "  ")).compacted).toBe(0);
  });

  it("triggers on size as well as message count", () => {
    expect(needsCompaction(history.slice(0, 3))).toBe(false);
    expect(needsCompaction([{ role: "user", content: "y".repeat(70_000) }])).toBe(true);
    expect(splitPoint(history)).toBeLessThan(history.length);
    expect(transcriptOf([{ role: "user", content: "hi" }])).toBe("USER: hi");
  });
});

describe("input box", () => {
  async function type(keys: string[], historyFile: string) {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const pending = readInput({ header: "h", commands: ["help"], root: ".", io: { input, output, historyFile } });
    for (const k of keys) {
      input.write(k);
      await new Promise((r) => setTimeout(r, k.startsWith("@pause") ? 80 : 5));
    }
    return pending;
  }
  const freshHistory = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fuc-hist-")), "history");

  it("submits on enter", async () => {
    expect(await type(["hello world\r"], freshHistory())).toBe("hello world");
  });

  it("keeps a pasted block together as one message", async () => {
    expect(await type(["line one\rline two\rline three\r"], freshHistory())).toBe("line one\nline two\nline three");
  });

  it("continues on a new line after a trailing backslash", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const pending = readInput({ header: "h", commands: [], root: ".", io: { input, output, historyFile: freshHistory() } });
    input.write("first\\\r");
    await new Promise((r) => setTimeout(r, 80)); // longer than the paste window
    input.write("second\r");
    expect(await pending).toBe("first\nsecond");
  });

  it("recalls the previous message with the up arrow, across sessions", async () => {
    const file = freshHistory();
    await type(["remember me\r"], file);
    expect(fs.readFileSync(file, "utf8")).toContain("remember me");
    expect(await type(["\x1b[A", "\r"], file)).toBe("remember me");
  });

  it("returns CANCELLED on ctrl+c", async () => {
    expect(await type(["half typed", "\x03"], freshHistory())).toBe(CANCELLED);
  });
});

describe("voice", () => {
  it("is cheeky by default and plain with FUC_PLAIN=1", async () => {
    const { failLine, winLine } = await import("../core/voice.ts");
    const prev = process.env.FUC_PLAIN;
    try {
      delete process.env.FUC_PLAIN;
      expect(failLine("key rejected")).toBe("Really fuced up. key rejected");
      expect(winLine()).toContain("You damn good fucer");
      process.env.FUC_PLAIN = "1";
      expect(failLine("key rejected")).toBe("key rejected");
      expect(winLine()).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.FUC_PLAIN;
      else process.env.FUC_PLAIN = prev;
    }
  });
});
