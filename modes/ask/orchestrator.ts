import chalk from "chalk";
import { confirm, isCancel, text, intro, outro, note } from "@clack/prompts";
import { ToolLoopAgent, stepCountIs, tool } from "ai";
import { z } from "zod";
import { getAgentModel, SHARED_SYSTEM_PROMPT } from "../../ai/index.ts";
import { ActionTracker } from "../agent/action.tracker.ts";
import { ToolExecutor } from "../agent/tool.executor.ts";
import { defaultAgentConfig } from "../agent/types.ts";
import { renderTerminalMarkdown } from "../../tui/terminal-md.ts";
import { runApprovalFlow } from "../agent/approval.ts";
import { createWebTools } from "../plan/web-tools.ts";

import { globalSpinner } from "../../tui/spinner.ts";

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
        "Read a text file from the workspace. Use a path relative to the project root.",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
      }),
      execute: async ({ path: p }) => withSpinner("Reading file…", () => executor.readFile(p)),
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

function asMd(question: string, answer: string): string {
  return `# Ask Mode\n\n## Question\n\n${question.trim()}\n\n## Answer\n\n${answer.trim()}\n`;
}

export async function runAskMode() {
  console.log(chalk.bold("\n❓ Ask Mode\n"));

  const question = await text({ message: "What do you want to ask?" });
  if (isCancel(question) || !question.trim()) return;

  const config = defaultAgentConfig();
  config.tools.allowFileCreation = true;
  config.tools.allowFileModification = false;
  config.tools.allowFolderCreation = false;
  config.tools.allowShellExecution = false;

  const tracker = new ActionTracker();
  const executor = new ToolExecutor(tracker, config);


  const tools = {
    ...createAskTools(executor),
    ...createWebTools(tracker)
  };

  const agent = new ToolLoopAgent({
    model: getAgentModel(),
    stopWhen: stepCountIs(20),
    instructions: [
      "You are an Ask-Mode assistant. Your job is to answer questions about the codebase.",
      "1. Answer the specific question asked without unnecessary preamble.",
      "2. Cite the actual file and line number when referencing code.",
      "3. Say plainly when something isn't found rather than guessing.",
      SHARED_SYSTEM_PROMPT
    ].join("\n"),
    tools,
  });

  globalSpinner.start("Thinking…");
  let result;
  try {
    result = await agent.generate({
      prompt: question.trim(),
      onStepFinish: ({ toolCalls }) => {
        globalSpinner.stop();
        for (const tc of toolCalls) {
          const preview = JSON.stringify(tc.input).slice(0, 160);
          console.log(
            chalk.green("  ✓"),
            chalk.bold(String(tc.toolName)),
            chalk.dim(preview + (preview.length >= 160 ? "..." : "")),
          );
        }
        globalSpinner.start("Thinking…");
      },
    });
  } finally {
    globalSpinner.stop();
  }
  
  const answer = result.text?.trim() || "(no answer)";
  console.log("\n" + renderTerminalMarkdown(answer) + "\n");

  try {
    const usage = await (result as any).usage;
    if (usage) {
      const prompt = usage.promptTokens ?? 0;
      const comp = usage.completionTokens ?? 0;
      const total = usage.totalTokens ?? (prompt + comp);
      if (total > 0) {
        note(`Prompt: ${prompt}\nCompletion: ${comp}\nTotal: ${total}`, `📊 Token Consumption`);
      }
    }
  } catch (e) {}

  const wantsSave = await confirm({
    message:"Save this answer to a .md file in the current directory?",
    initialValue:false,
  });
  if (isCancel(wantsSave) || !wantsSave) return;

  const filename = await text({
    message:"Filename",
    initialValue:"ask.md",
     validate: (v) => {
      const s = (v ?? '').trim();
      if (!s) return 'Required';
      if (s.includes('..') || s.includes('/') || s.includes('\\')) return 'No paths';
      if (!s.toLowerCase().endsWith('.md')) return 'Must end with .md';
    },
  })

  if(isCancel(filename)) return;

  executor.createFile(filename , asMd(question , answer));
  const ok = await runApprovalFlow(tracker);
  if(!ok) return executor.clearStaging();

  executor.applyApprovedFromTracker();
  executor.clearStaging();
}
