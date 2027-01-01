import { tool } from "ai";
import { z } from "zod";
import type { ToolExecutor } from "./tool.executor";
import { globalSpinner } from "../../tui/spinner";

async function withSpinner<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  globalSpinner.update(label);
  try {
    return await fn();
  } finally {
    globalSpinner.update("Thinking…");
  }
}

export function createAgentTools(executor: ToolExecutor) {
  return {
    read_file: tool({
      description:
        "Read a text file from the workspace (shows your staged changes). Large files come back in pages: use offset to continue.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
        offset: z.number().int().nullish().describe("First line to read, 1-based (default 1)"),
        limit: z.number().int().nullish().describe("Max lines to return"),
      }),
      execute: async ({ path: p, offset, limit }) =>
        withSpinner("Reading file…", () => executor.readFile(p, offset, limit)),
    }),

    create_file: tool({
      description:
        "Stage creation of a new file (not written until the user approves).",
      inputSchema: z.object({
        path: z.string(),
        content: z.string(),
      }),
      execute: async ({ path: p, content }) => withSpinner("Staging file…", () => executor.createFile(p, content)),
    }),

    edit_file: tool({
      description:
        "Change part of an existing file (pending approval). old_text must match the file exactly, copied from read_file, with enough surrounding lines to be unique. Preferred way to change existing files.",
      inputSchema: z.object({
        path: z.string(),
        old_text: z.string().describe("Exact text to replace, including indentation"),
        new_text: z.string().describe("Replacement text"),
        replace_all: z.boolean().nullish().describe("Replace every occurrence instead of exactly one"),
      }),
      execute: async ({ path: p, old_text, new_text, replace_all }) =>
        withSpinner("Editing file…", () => executor.editFile(p, old_text, new_text, Boolean(replace_all))),
    }),

    modify_file: tool({
      description:
        "Replace the entire contents of a small existing file (pending approval). For larger files or partial changes use edit_file.",
      inputSchema: z.object({
        path: z.string(),
        content: z.string().describe("Complete new file contents"),
      }),
      execute: async ({ path: p, content }) => withSpinner("Editing file…", () => executor.modifyFile(p, content)),
    }),

    delete_file: tool({
      description: "Stage deletion of a file (pending approval).",
      inputSchema: z.object({
        path: z.string(),
      }),
      execute: async ({ path: p }) => withSpinner("Staging deletion…", () => executor.deleteFile(p)),
    }),

    create_folder: tool({
      description:
        "Stage creation of a directory tree (pending approval). Uses mkdir -p on apply.",
      inputSchema: z.object({
        path: z.string().describe("Relative directory path"),
      }),
      execute: async ({ path: p }) => withSpinner("Staging folder…", () => executor.createFolder(p)),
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

    execute_shell: tool({
      description:
        "Queue a shell command to run in the workspace after user approval. Use for mutations (npm install, rm, git reset, etc).",
      inputSchema: z.object({
        command: z.string().describe("Single command; runs with shell: true"),
      }),
      execute: async ({ command }) => withSpinner("Queuing command…", () => executor.queueShell(command)),
    }),

    execute_shell_autonomous: tool({
      description:
        "Run a READ-ONLY shell command immediately to debug or explore (e.g. ls, git status, npm test). Returns stdout/stderr instantly.",
      inputSchema: z.object({
        command: z.string().describe("Single read-only command; runs with shell: true"),
      }),
      execute: async ({ command }) => withSpinner("Running command…", () => executor.runShellAutonomous(command)),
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