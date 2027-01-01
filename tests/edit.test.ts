import { describe, it, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActionTracker } from "../modes/agent/action.tracker.ts";
import { ToolExecutor } from "../modes/agent/tool.executor.ts";
import { defaultAgentConfig } from "../modes/agent/types.ts";
import { replaceText } from "../modes/agent/text-edit.ts";

function workspace(files: Record<string, string>, maxToolOutputChars = 6000) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fuc-edit-"));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  const config = { ...defaultAgentConfig(), codebasePath: root, maxToolOutputChars };
  const tracker = new ActionTracker();
  const ex = new ToolExecutor(tracker, config);
  const apply = () => {
    for (const a of tracker.getPendingMutations()) tracker.updateStatus(a.id, "approved", true);
    return ex.applyApprovedFromTracker();
  };
  const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8");
  return { root, ex, tracker, apply, read };
}

describe("replaceText", () => {
  it("replaces one exact match", () => {
    expect(replaceText("a\nb\nc\n", "b", "B", false)).toBe("a\nB\nc\n");
  });

  it("refuses an ambiguous match unless replace_all is set", () => {
    expect(() => replaceText("x = 1\nx = 1\n", "x = 1", "x = 2", false)).toThrow("appears 2 times");
    expect(replaceText("x = 1\nx = 1\n", "x = 1", "x = 2", true)).toBe("x = 2\nx = 2\n");
  });

  it("keeps Windows line endings when the model sends Unix ones", () => {
    const out = replaceText("one\r\ntwo\r\nthree\r\n", "two\nthree", "2\n3", false);
    expect(out).toBe("one\r\n2\r\n3\r\n");
  });

  it("tolerates trailing-whitespace differences, nothing more", () => {
    expect(replaceText("if (a) {   \n  go();\n}\n", "if (a) {\n  go();", "if (b) {\n  go();", false)).toBe(
      "if (b) {\n  go();\n}\n",
    );
    // Indentation is meaningful: no silent fuzzy match.
    expect(() => replaceText("  go();\n", "go();\nstop();", "x", false)).toThrow("not found");
  });

  it("treats $ patterns in code literally", () => {
    expect(replaceText("price = 1", "1", "$& + $1", false)).toBe("price = $& + $1");
  });

  it("points the model at the right line when context is off", () => {
    const file = "function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n";
    expect(() => replaceText(file, "function b() {\n  return 3;", "x", false)).toThrow("at line 5");
  });
});

describe("edit_file", () => {
  it("edits part of a file without touching the rest", () => {
    const big = Array.from({ length: 2000 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    const w = workspace({ "big.txt": big });
    expect(w.ex.editFile("big.txt", "line 1500\n", "LINE 1500\n")).toContain("Staged edit");
    expect(w.apply().errors).toEqual([]);
    const after = w.read("big.txt");
    expect(after).toBe(big.replace("line 1500\n", "LINE 1500\n"));
    expect(after.split("\n").length).toBe(big.split("\n").length);
  });

  it("stacks several edits to one file, and /undo restores the original", () => {
    const w = workspace({ "app.ts": "const a = 1;\nconst b = 2;\n" });
    w.ex.editFile("app.ts", "const a = 1;", "const a = 10;");
    w.ex.editFile("app.ts", "const b = 2;", "const b = 20;");
    w.apply();
    expect(w.read("app.ts")).toBe("const a = 10;\nconst b = 20;\n");
    w.ex.undoLastApply();
    expect(w.read("app.ts")).toBe("const a = 1;\nconst b = 2;\n");
  });

  it("can edit a file created earlier in the same turn", () => {
    const w = workspace({});
    w.ex.createFile("new.ts", "export const x = 1;\n");
    w.ex.editFile("new.ts", "x = 1", "x = 2");
    w.apply();
    expect(w.read("new.ts")).toBe("export const x = 2;\n");
  });
});

describe("read_file", () => {
  it("shows staged changes, not the stale file on disk", async () => {
    const w = workspace({ "a.txt": "old\n" });
    w.ex.editFile("a.txt", "old", "new");
    expect(await w.ex.readFile("a.txt")).toBe("new\n");
  });

  it("pages large files by whole lines and says how to continue", async () => {
    const text = Array.from({ length: 300 }, (_, i) => `row ${i + 1}`).join("\n");
    const w = workspace({ "rows.txt": text }, 1000);
    const first = await w.ex.readFile("rows.txt");
    expect(first).toMatch(/^\[Lines 1-\d+ of 300\. Call read_file with offset=\d+ to continue\.\]/);
    const next = Number(first.match(/offset=(\d+)/)![1]);
    expect(first.trimEnd().endsWith(`row ${next - 1}`)).toBe(true); // never cut mid-line
    const second = await w.ex.readFile("rows.txt", next, 5);
    expect(second).toContain(`[Lines ${next}-${next + 4} of 300.`);
    expect(second.split("\n").slice(1)).toEqual([0, 1, 2, 3, 4].map((k) => `row ${next + k}`));
  });

  it("returns small files unchanged, with no header", async () => {
    const w = workspace({ "s.txt": "hi\nthere\n" });
    expect(await w.ex.readFile("s.txt")).toBe("hi\nthere\n");
  });
});

describe("modify_file", () => {
  it("refuses to rewrite a file too large to have been read whole", () => {
    const w = workspace({ "huge.txt": "x".repeat(5000) }, 1000);
    expect(() => w.ex.modifyFile("huge.txt", "tiny")).toThrow("Use edit_file");
    expect(fs.readFileSync(path.join(w.root, "huge.txt"), "utf8").length).toBe(5000);
  });
});

describe("unapplied edit detection", () => {
  it("flags code shown as a change when nothing was staged", async () => {
    const { looksLikeUnappliedEdit } = await import("../modes/session/engine.ts");
    const claimed = "Here is the updated implementation:\n```ts\nreturn total * 0.9;\n```";
    expect(looksLikeUnappliedEdit(claimed, 0)).toBe(true);
    expect(looksLikeUnappliedEdit(claimed, 1)).toBe(false); // it did stage something
    expect(looksLikeUnappliedEdit("I updated inventory.ts.", 0)).toBe(false); // no code shown
    expect(looksLikeUnappliedEdit("Run this:\n```sh\nnpm test\n```", 0)).toBe(false); // no change claimed
  });
});
