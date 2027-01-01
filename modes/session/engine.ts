import chalk from "chalk";
import { streamText, stepCountIs, type ModelMessage, type ToolSet } from "ai";
import { getAgentModel, SHARED_SYSTEM_PROMPT } from "../../ai/index.ts";
import { getAIProvider, getConfiguredModel, onModelFallback } from "../../ai/ai.config.ts";
import { PROVIDERS } from "../../ai/providers.ts";
import { ActionTracker } from "../agent/action.tracker.ts";
import { ToolExecutor } from "../agent/tool.executor.ts";
import { createAgentTools } from "../agent/agent-tool.ts";
import { createAskTools } from "../ask/ask-tools.ts";
import { defaultAgentConfig, type AgentConfig } from "../agent/types.ts";
import { globalSpinner } from "../../tui/spinner.ts";
import { createMarkdownStream, formatToolCall, formatTokens, readUsage, theme, type Usage } from "../../tui/render.ts";
import { loadProjectMemory } from "../../core/context.ts";
import { UNTRUSTED_WEB_RULE } from "../../core/net-guard.ts";
import { existsSync } from "node:fs";
import { GLOBAL_DIR } from "../../core/env.ts";
import { join } from "node:path";
import type { McpApprover } from "../../core/mcp.ts";

// Duplicated from core/mcp.ts so sessions without MCP never load that module.
const MCP_CONFIG_PATH = join(GLOBAL_DIR, "mcp.json");

export type Mode = "agent" | "ask" | "plan";

export interface SessionState {
  mode: Mode;
  messages: ModelMessage[];
  config: AgentConfig;
  tracker: ActionTracker;
  executor: ToolExecutor;
  autoApproveFiles: boolean;
  totals: Usage & { turns: number; ms: number };
  /** Context gathered with `!cmd` that rides along with the next prompt. */
  pendingContext: string[];
  /** Asks the user before an untrusted MCP tool runs. Without it, MCP tools aren't offered. */
  mcpApprover?: McpApprover;
}

export function createSession(mode: Mode = "agent"): SessionState {
  const config = defaultAgentConfig();
  const tracker = new ActionTracker();
  return {
    mode,
    messages: [],
    config,
    tracker,
    executor: new ToolExecutor(tracker, config),
    autoApproveFiles: false,
    totals: { inputTokens: 0, outputTokens: 0, turns: 0, ms: 0 },
    pendingContext: [],
  };
}

/** Fresh tracker/executor for the next turn while keeping undo history. */
export function resetStaging(s: SessionState): void {
  s.executor.clearStaging();
  for (const a of s.tracker.getPendingMutations()) s.tracker.updateStatus(a.id, "rejected", false);
}

const MODE_PROMPTS: Record<Mode, string> = {
  agent: [
    "You are fuc-code, an autonomous coding agent working in the user's terminal.",
    "Investigate with read-only tools, then make changes with the file tools.",
    "All file and shell mutations are staged and shown to the user for approval after you finish, so stage everything needed in one go.",
    "Be efficient: files attached in the message (<file> blocks) are already in context, so don't read or search for them again. Once your changes are staged, stop and summarize; the user reviews the diff. Don't re-verify with extra searches or listings.",
    "Finish with a short summary: what you changed, and anything the user should run or check.",
  ].join("\n"),
  ask: [
    "You are fuc-code in Ask mode: a read-only assistant that answers questions about this codebase.",
    "Answer the specific question directly, without preamble.",
    "Cite files as path:line when referencing code.",
    "Say plainly when something isn't found rather than guessing.",
  ].join("\n"),
  plan: [
    "You are fuc-code executing one step of an approved plan.",
    "Do only what this step requires. All mutations are staged for user approval.",
  ].join("\n"),
};

export function buildInstructions(mode: Mode, config: AgentConfig): string {
  const memory = loadProjectMemory(config.codebasePath);
  const shell =
    process.env.FUC_ALLOW_SHELL === "1"
      ? "Shell tools are enabled."
      : "Shell tools are disabled in this session; do not try to run commands. Tell the user the command instead.";
  return [
    MODE_PROMPTS[mode],
    `Workspace root: ${config.codebasePath}`,
    `Platform: ${process.platform}. Today: ${new Date().toISOString().slice(0, 10)}.`,
    shell,
    process.env.FIRECRAWL_API_KEY ? UNTRUSTED_WEB_RULE : "",
    memory.text,
    mode === "ask" ? "" : SHARED_SYSTEM_PROMPT,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The tools for a mode. Shared by the terminal session and the Telegram bot. */
export async function createModeTools(
  mode: Mode,
  executor: ToolExecutor,
  tracker: ActionTracker,
  mcpApprover?: McpApprover,
): Promise<ToolSet> {
  // Firecrawl's client is large; only load it for users who set a key.
  const web = process.env.FIRECRAWL_API_KEY
    ? (await import("../plan/web-tools.ts")).createWebTools(tracker)
    : {};
  if (mode === "ask") return { ...createAskTools(executor), ...web };
  // MCP tools can change things, so only agent mode gets them, and only with an approver.
  const mcp =
    mode === "agent" && mcpApprover && existsSync(MCP_CONFIG_PATH)
      ? await (await import("../../core/mcp.ts")).loadMcpTools(mcpApprover)
      : {};
  return { ...createAgentTools(executor), ...web, ...mcp };
}

export function toolsFor(mode: Mode, s: SessionState): Promise<ToolSet> {
  return createModeTools(mode, s.executor, s.tracker, s.mcpApprover);
}

/** Keep history bounded so long sessions don't blow through free-tier limits. */
export function trimHistory(messages: ModelMessage[], max = 30): ModelMessage[] {
  if (messages.length <= max) return messages;
  let start = messages.length - max;
  while (start < messages.length && messages[start]!.role !== "user") start++;
  return messages.slice(start);
}

export interface StreamOptions {
  mode: Mode;
  session: SessionState;
  messages: ModelMessage[];
  signal?: AbortSignal;
  maxSteps?: number;
  /** Write assistant text to this sink (default: stdout). */
  write?: (text: string) => void;
  /** Hide tool-call lines (used by --print). */
  quiet?: boolean;
}

export interface StreamResult {
  text: string;
  responseMessages: ModelMessage[];
  usage: Usage;
  ms: number;
  aborted: boolean;
}

export async function streamAgent(opts: StreamOptions): Promise<StreamResult> {
  const { session, mode } = opts;
  const write = opts.write ?? ((t: string) => process.stdout.write(t));
  const started = Date.now();


  let warnedFallback = false;
  const offFallback = onModelFallback(({ from, to, error }) => {
    if (warnedFallback) return;
    warnedFallback = true;
    globalSpinner.stop();
    const reason = (error as { statusCode?: number })?.statusCode === 429 ? "rate-limited" : "unavailable";
    process.stderr.write(theme.warn(`  ⚠ ${from} is ${reason}; answered with ${to}\n`));
    globalSpinner.start("Thinking…");
  });

  let text = "";
  let atLineStart = true;
  // Pretty-print for people; raw text for --print so pipes get clean markdown.
  const md = opts.quiet ? undefined : createMarkdownStream(write);
  const emit = (t: string) => (md ? md.push(t) : write(t));
  const flush = () => {
    if (md?.end()) atLineStart = true;
  };
  let aborted = false;
  let steps = 0;
  const live = { inputTokens: 0, outputTokens: 0 };
  globalSpinner.setHint(opts.quiet ? "" : "ctrl+c to stop");
  globalSpinner.start("Thinking…");

  try {
    const result = streamText({
      model: getAgentModel(),
      stopWhen: stepCountIs(opts.maxSteps ?? (mode === "ask" ? 20 : 40)),
      instructions: buildInstructions(mode, session.config),
      tools: await toolsFor(mode, session),
      messages: opts.messages,
      abortSignal: opts.signal,
      // Short retries only: a long provider retry-after would look like a hang.
      maxRetries: 2,
      // Errors surface through fullStream as "error" parts; don't dump stack traces.
      onError: () => {},
    });

    for await (const part of result.fullStream) {
      switch (part.type) {
        case "text-delta": {
          if (!part.text) break;
          globalSpinner.stop();
          if (!text && !opts.quiet) write("\n");
          emit(part.text);
          text += part.text;
          atLineStart = md ? true : part.text.endsWith("\n");
          break;
        }
        case "tool-call": {
          globalSpinner.stop();
          flush();
          if (!opts.quiet) {
            if (!atLineStart) write("\n");
            console.log(formatToolCall(part.toolName, part.input));
            atLineStart = true;
          }
          globalSpinner.start("Working…");
          break;
        }
        case "tool-error": {
          if (opts.quiet) break;
          globalSpinner.stop();
          const msg = String((part.error as Error)?.message ?? part.error).split("\n")[0];
          console.log(theme.err(`    ✗ ${msg}`));
          globalSpinner.start("Thinking…");
          break;
        }
        case "finish-step": {
          steps++;
          const u = readUsage((part as { usage?: unknown }).usage);
          live.inputTokens += u.inputTokens;
          live.outputTokens += u.outputTokens;
          if (!opts.quiet) {
            const tokens = live.inputTokens + live.outputTokens;
            globalSpinner.setHint(
              [`step ${steps}`, tokens ? `${formatTokens(tokens)} tokens` : "", "ctrl+c to stop"].filter(Boolean).join(" · "),
            );
          }
          flush();
          // Never let the spinner's carriage return overwrite a partial line of text.
          if (!atLineStart) {
            write("\n");
            atLineStart = true;
          }
          if (!globalSpinner.active) globalSpinner.start("Thinking…");
          break;
        }
        case "abort": {
          aborted = true;
          break;
        }
        case "error": {
          throw part.error;
        }
      }
    }

    globalSpinner.stop();
    flush();
    if (!atLineStart) write("\n");

    const [responseMessages, usage] = aborted
      ? [[], undefined]
      : await Promise.all([result.responseMessages, result.totalUsage]);
    return {
      text,
      responseMessages: responseMessages as ModelMessage[],
      usage: readUsage(usage),
      ms: Date.now() - started,
      aborted,
    };
  } catch (error) {
    if (opts.signal?.aborted || (error as Error)?.name === "AbortError") {
      return { text, responseMessages: [], usage: readUsage(undefined), ms: Date.now() - started, aborted: true };
    }
    throw error;
  } finally {
    globalSpinner.stop();
    globalSpinner.setHint("");
    offFallback();
  }
}

/**
 * Free models sometimes print the new code and say "updated" without calling
 * a file tool, so nothing is saved. Detect that in agent mode so the caller
 * can ask once more, instead of leaving the user believing it was done.
 */
export const UNAPPLIED_EDIT_NUDGE =
  "Nothing was saved: you showed code but did not call edit_file, create_file or modify_file. Apply the change now with those tools. Don't repeat the explanation.";

export function looksLikeUnappliedEdit(text: string, stagedChanges: number): boolean {
  if (stagedChanges > 0) return false;
  const hasCode = /```[\s\S]*?\n[\s\S]*?```/.test(text);
  const claimsChange = /\b(updated|replaced?|replaces|changed|modified|implementation|new version|here is the (?:fix|code|change))\b/i.test(text);
  return hasCode && claimsChange;
}

export function recordUsage(s: SessionState, r: StreamResult): void {
  s.totals.inputTokens += r.usage.inputTokens;
  s.totals.outputTokens += r.usage.outputTokens;
  s.totals.ms += r.ms;
  s.totals.turns += 1;
}

export function describeModel(): string {
  try {
    const provider = getAIProvider();
    return `${PROVIDERS[provider].label} · ${getConfiguredModel(provider)}`;
  } catch {
    return chalk.red("not configured");
  }
}
