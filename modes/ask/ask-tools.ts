import { tool } from "ai";
import { z } from "zod";
import type { ToolExecutor } from "../agent/tool.executor.ts";
import { globalSpinner } from "../../tui/spinner.ts";

/** Read-only tools for ask mode (terminal session and Telegram). */
async function withSpinner<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  globalSpinner.update(label);
  try {
    return await fn();
  } finally {
    globalSpinner.update("Thinking…");
  }
}

export function createAskTools(executor: ToolExecutor) {
  return {
    read_file: tool({
      description:
        "Read a text file from the workspace. Large files come back in pages: use offset to continue.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
        offset: z.number().int().nullish().describe("First line to read, 1-based (default 1)"),
        limit: z.number().int().nullish().describe("Max lines to return"),
      }),
      execute: async ({ path: p, offset, limit }) =>
        withSpinner("Reading file…", () => executor.readFile(p, offset, limit)),
    }),

    list_files: tool({
      description: "List files and directories under a path.",
      inputSchema: z.object({
        path: z.string().nullish().describe("Directory, relative to root (default: .)"),
        recursive: z.boolean().nullish(),
      }),
      execute: async ({ path: p, recursive }) =>
        withSpinner("Listing files…", () => executor.listFiles(p || ".", Boolean(recursive))),
    }),

    search_files: tool({
      description:
        'Find files matching a glob pattern (e.g. "*.ts", "**/*.md"). Optional content substring filter.',
      inputSchema: z.object({
        root: z.string().nullish().describe("Directory to search, relative to root (default: .)"),
        path: z.string().nullish().describe("Alias of root"),
        pattern: z
          .string()
          .nullish()
          .describe("Glob-like pattern using * and ** (forward slashes), default **/*"),
        content_contains: z.string().nullish(),
      }),
      execute: async ({ root, path: alias, pattern, content_contains }) => {
        if (!pattern?.trim() && !content_contains?.trim()) {
          return "search_files needs a glob pattern (e.g. \"**/*.ts\") or content_contains. To see a folder, use list_files. Files attached in the user's message are already in context.";
        }
        return withSpinner("Searching…", () =>
          executor.searchFiles(root || alias || ".", pattern?.trim() || "**/*", content_contains ?? undefined),
        );
      },
    }),

    analyze_codebase: tool({
      description:
        "Summarize structure: file counts, size, extensions. Read-only.",
      inputSchema: z.object({
        path: z.string().nullish(),
      }),
      execute: async ({ path: p }) => withSpinner("Analyzing codebase…", () => executor.analyzeCodebase(p || ".")),
    }),

    list_skills: tool({
      description:
        "List absolute paths to SKILL.md files under configured skill directories (Cursor / Claude).",
      inputSchema: z.object({}),
      execute: async () => withSpinner("Listing skills…", () => executor.listSkills()),
    }),

    read_skill: tool({
      description:
        "Read a SKILL.md file. Path must be absolute and under skill roots, or use a path returned by list_skills.",
      inputSchema: z.object({
        path: z.string(),
      }),
      execute: async ({ path: p }) => withSpinner("Reading skill…", () => executor.readSkill(p)),
    }),
  };
}
