import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GLOBAL_DIR } from "../../core/env.ts";
import type { McpDecision } from "../../core/mcp.ts";
import path from "node:path";
import chalk from "chalk";
import { confirm, isCancel, note, select, text } from "@clack/prompts";
import type { ModelMessage } from "ai";
import { getAIErrorMessage } from "../../ai/errors.ts";
import { failLine, winLine } from "../../core/voice.ts";
import { getAIProvider } from "../../ai/ai.config.ts";
import { PROVIDERS, isProviderReady, type AIProvider } from "../../ai/providers.ts";
import { expandMentions, loadProjectMemory } from "../../core/context.ts";
import { checkForUpdate } from "../../core/update.ts";
import pkg from "../../package.json" with { type: "json" };
import { runDoctor } from "../../diagnostics/doctor.ts";
import { runApprovalFlow } from "../agent/approval.ts";
import { printBanner } from "../../tui/banner.ts";
import { CANCELLED, readInput } from "../../tui/input.ts";
import { globalSpinner } from "../../tui/spinner.ts";
import { compactMessages, historySize, needsCompaction, SUMMARY_INSTRUCTIONS } from "./compact.ts";
import { runSetup } from "../../tui/setup.ts";
import { formatTokens, formatDuration, theme, usageLine, rule } from "../../tui/render.ts";
import {
  createSession,
  describeModel,
  looksLikeUnappliedEdit,
  UNAPPLIED_EDIT_NUDGE,
  recordUsage,
  resetStaging,
  streamAgent,
  trimHistory,
  type Mode,
  type SessionState,
} from "./engine.ts";

const MODE_INFO: Record<Mode, { label: string; blurb: string }> = {
  agent: { label: "agent", blurb: "reads, edits and builds — every change waits for your OK" },
  plan: { label: "plan", blurb: "drafts a step-by-step plan, you pick steps, then it executes" },
  ask: { label: "ask", blurb: "read-only Q&A about your codebase, never touches files" },
};

interface Command {
  name: string;
  aliases?: string[];
  args?: string;
  help: string;
  run: (s: SessionState, arg: string) => Promise<void | "exit">;
}

function badge(mode: Mode): string {
  return theme.mode[mode]!(` ${MODE_INFO[mode].label} `);
}

function errorText(error: unknown): string {
  return getAIErrorMessage(error) ?? (error as Error)?.message ?? String(error);
}

// ── Turn execution ──────────────────────────────────────────────────────────

async function withInterrupt<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let last = 0;
  const onSigint = () => {
    const now = Date.now();
    if (controller.signal.aborted && now - last < 1500) process.exit(130);
    last = now;
    controller.abort();
  };
  process.on("SIGINT", onSigint);
  try {
    return await fn(controller.signal);
  } finally {
    process.off("SIGINT", onSigint);
  }
}

/** Review, apply, and report staged changes. Returns a note for the model's next turn. */
async function settleChanges(s: SessionState): Promise<string | undefined> {
  const pending = s.tracker.getPendingMutations();
  if (pending.length === 0) return undefined;

  const ok = await runApprovalFlow(s.tracker, { autoApproveFiles: s.autoApproveFiles });
  if (!ok) {
    resetStaging(s);
    console.log(theme.dim("  Discarded. Nothing was written.\n"));
    return "The user rejected all of your proposed changes; nothing was written.";
  }

  const approved = s.tracker.getActions().filter((a) => a.status === "approved");
  const rejected = pending.length - approved.length;
  const { errors, appliedCount } = s.executor.applyApprovedFromTracker();
  for (const a of approved) s.tracker.updateStatus(a.id, "executed");
  resetStaging(s);

  if (errors.length) {
    note(errors.map((e) => `• ${e}`).join("\n"), theme.err(failLine("Some changes failed")));
  }
  if (appliedCount === 0) {
    console.log(theme.err("  ✗ Nothing was applied.") + "\n");
  } else {
    const undo = s.executor.undoablePaths().length ? theme.dim(" · /undo to revert") : "";
    console.log(theme.ok(`  ✓ Applied ${appliedCount} change${appliedCount === 1 ? "" : "s"}`) + undo);
    const win = errors.length ? undefined : winLine();
    console.log(win ? chalk.bold.hex("#ac9cc1")(`  ${win}`) + "\n" : "");
  }

  return [
    `The user approved and applied ${appliedCount} change(s)`,
    rejected > 0 ? `and rejected ${rejected}` : "",
    errors.length ? `. Errors: ${errors.join("; ").slice(0, 800)}` : ".",
  ].join(" ");
}

/** Ask before an untrusted MCP tool runs. Pauses the spinner while the question is open. */
async function approveMcp(server: string, tool: string, input: unknown): Promise<McpDecision> {
  const spinning = globalSpinner.active;
  globalSpinner.stop();
  const args = JSON.stringify(input ?? {});
  const choice = await select<McpDecision>({
    message: `Allow MCP tool ${theme.accent(`${server} › ${tool}`)}?  ${theme.dim(args.length > 120 ? args.slice(0, 117) + "…" : args)}`,
    options: [
      { value: "once", label: "Yes, this time" },
      { value: "always", label: `Yes, and don't ask again for ${tool} this session` },
      { value: "deny", label: "No" },
    ],
  });
  if (spinning) globalSpinner.start("Working…");
  return isCancel(choice) ? "deny" : choice;
}

/** Summarise older messages so long sessions keep their context within model limits. */
async function compactSession(s: SessionState, auto: boolean): Promise<void> {
  if (s.messages.length < 4) {
    if (!auto) console.log(theme.dim("  Nothing to compact yet.\n"));
    return;
  }
  const before = historySize(s.messages);
  globalSpinner.setHint("");
  globalSpinner.start(auto ? "Conversation is long, summarising older messages…" : "Summarising the conversation…");
  try {
    const [{ generateText }, { getAgentModel }] = await Promise.all([import("ai"), import("../../ai/ai.config.ts")]);
    const result = await withInterrupt((signal) =>
      compactMessages(s.messages, async (transcript) => {
        // Very long transcripts: keep the start (the goal) and the most recent part.
        const clipped = transcript.length > 100_000 ? `${transcript.slice(0, 30_000)}\n\n[…]\n\n${transcript.slice(-70_000)}` : transcript;
        const { text } = await generateText({
          model: getAgentModel(),
          prompt: `${SUMMARY_INSTRUCTIONS}\n\n<conversation>\n${clipped}\n</conversation>`,
          maxOutputTokens: 1500,
          maxRetries: 1,
          abortSignal: signal,
        });
        return text;
      }),
    );
    globalSpinner.stop();
    if (!result.compacted) {
      if (!auto) console.log(theme.dim("  Nothing to compact yet.\n"));
      return;
    }
    s.messages = result.messages;
    const after = historySize(s.messages);
    console.log(
      theme.ok(`  ✓ Summarised ${result.compacted} earlier messages`) +
        theme.dim(` (~${formatTokens(Math.round(before / 4))} → ~${formatTokens(Math.round(after / 4))} tokens)\n`),
    );
  } catch (error) {
    globalSpinner.stop();
    if (auto) {
      s.messages = trimHistory(s.messages, 20);
      console.log(theme.warn(`  ⚠ Couldn't summarise (${errorText(error)}); dropped the oldest messages instead.\n`));
    } else {
      console.log(theme.err(`  ✗ ${failLine(errorText(error))}\n`));
    }
  }
}

async function runChatTurn(s: SessionState, input: string, mode: Mode = s.mode): Promise<void> {
  const { prompt, attached, missing } = expandMentions(input, s.config.codebasePath);
  if (attached.length) console.log(theme.dim(`  ⧉ attached ${attached.join(", ")}`));
  if (missing.length) console.log(theme.warn(`  ⚠ not found: ${missing.map((m) => "@" + m).join(", ")}`));

  const content = [...s.pendingContext, prompt].join("\n\n");
  s.pendingContext = [];
  const userMessage: ModelMessage = { role: "user", content };
  if (needsCompaction(s.messages)) await compactSession(s, true);
  // Hard cap in case summarising was skipped or failed.
  const messages = trimHistory([...s.messages, userMessage], 80);

  try {
    const result = await withInterrupt((signal) =>
      streamAgent({ mode, session: s, messages, signal }),
    );
    recordUsage(s, result);

    if (result.aborted) {
      console.log(theme.warn("\n  ■ Stopped.") + theme.dim(" Staged changes from this turn were discarded.\n"));
      resetStaging(s);
      s.messages = [...messages, { role: "assistant", content: result.text || "(interrupted by user)" }];
      return;
    }

    s.messages = [...messages, ...result.responseMessages];
    if (!result.text.trim() && s.tracker.getPendingMutations().length === 0) {
      console.log(theme.dim("  (no response)"));
    }
    console.log(usageLine(result.usage, result.ms));

    if (mode === "agent" && looksLikeUnappliedEdit(result.text, s.tracker.getPendingMutations().length)) {
      console.log(theme.warn("  ⚠ The model showed code but didn't save it. Asking it to apply the change…"));
      const nudge: ModelMessage = { role: "user", content: UNAPPLIED_EDIT_NUDGE };
      const retry = await withInterrupt((signal) =>
        streamAgent({ mode, session: s, messages: [...s.messages, nudge], signal }),
      );
      recordUsage(s, retry);
      if (retry.aborted) {
        resetStaging(s);
        return;
      }
      s.messages = [...s.messages, nudge, ...retry.responseMessages];
      console.log(usageLine(retry.usage, retry.ms));
    }

    const outcome = await settleChanges(s);
    if (outcome) s.pendingContext.push(`[Note: ${outcome}]`);
  } catch (error) {
    resetStaging(s);
    console.log(theme.err(`\n  ✗ ${failLine(errorText(error))}\n`));
  }
}

async function runPlanTurn(s: SessionState, goal: string): Promise<void> {
  // Plan mode pulls in the markdown renderer and syntax highlighter (~1.4 MB),
  // so load it on first use instead of at startup.
  const [{ generatePlan }, { printPlan, selectSteps }] = await Promise.all([
    import("../plan/planner.ts"),
    import("../plan/selection.ts"),
  ]);
  let plan;
  try {
    plan = await generatePlan(goal, { embedded: true });
  } catch (error) {
    console.log(theme.err(`\n  ✗ ${failLine(errorText(error))}\n`));
    return;
  }

  printPlan(plan);
  const selected = await selectSteps(plan);
  if (selected.length === 0) {
    console.log(theme.dim("  No steps selected.\n"));
    return;
  }

  for (const [i, step] of selected.entries()) {
    console.log("\n" + rule(`step ${i + 1}/${selected.length} · ${step.title}`));
    const messages: ModelMessage[] = [
      ...trimHistory(s.messages, 10),
      {
        role: "user",
        content: [`Overall goal: ${plan.goal}`, `Current step: ${step.title}`, step.description].join("\n"),
      },
    ];
    try {
      const result = await withInterrupt((signal) =>
        streamAgent({ mode: "plan", session: s, messages, signal, maxSteps: 30 }),
      );
      recordUsage(s, result);
      if (result.aborted) {
        console.log(theme.warn("\n  ■ Plan stopped."));
        break;
      }
      console.log(usageLine(result.usage, result.ms));
    } catch (error) {
      console.log(theme.err(`\n  ✗ ${failLine(errorText(error))}`));
      break;
    }
  }

  s.messages.push(
    { role: "user", content: `Plan for: ${goal}` },
    { role: "assistant", content: `Executed plan steps: ${selected.map((x) => x.title).join("; ")}` },
  );
  const outcome = await settleChanges(s);
  if (outcome) s.pendingContext.push(`[Note: ${outcome}]`);
}

function runUserShell(s: SessionState, command: string): void {
  if (!command) return;
  const r = spawnSync(command, {
    shell: true,
    cwd: s.config.codebasePath,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["inherit", "pipe", "pipe"],
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (out.trim()) process.stdout.write(out.endsWith("\n") ? out : out + "\n");
  const code = r.status ?? "killed";
  console.log(theme.dim(`  exit ${code}\n`));
  // Share the output with the model on the next turn, like pasting it in.
  s.pendingContext.push(`I ran \`${command}\` (exit ${code}). Output:\n\`\`\`\n${out.slice(-4000)}\n\`\`\``);
}

// ── Slash commands ──────────────────────────────────────────────────────────

const INIT_PROMPT = `Explore this repository and write an AGENTS.md file at the workspace root that will help an AI coding agent (and new contributors) work here effectively.
Include, concisely: a one-paragraph project overview; tech stack; exact commands to install, run, build, test and lint; directory layout with one line per important folder; code conventions you can observe (naming, imports, error handling, test style); and gotchas.
Only state things you verified in the files. Keep it under ~80 lines. If AGENTS.md already exists, improve it instead of starting over.`;

const commands: Command[] = [
  {
    name: "help",
    aliases: ["?", "h"],
    help: "Show commands and shortcuts",
    run: async () => printHelp(),
  },
  {
    name: "agent",
    help: "Switch to agent mode (edits files with approval)",
    run: async (s) => switchMode(s, "agent"),
  },
  {
    name: "plan",
    args: "[goal]",
    help: "Switch to plan mode, or plan a goal right away",
    run: async (s, arg) => (arg ? runPlanTurn(s, arg) : switchMode(s, "plan")),
  },
  {
    name: "ask",
    args: "[question]",
    help: "Switch to read-only ask mode, or ask once",
    run: async (s, arg) => (arg ? runChatTurn(s, arg, "ask") : switchMode(s, "ask")),
  },
  {
    name: "model",
    args: "[id]",
    help: "Show or change the model for the current provider",
    run: async (s, arg) => {
      const provider = getAIProvider();
      const info = PROVIDERS[provider];
      let id = arg;
      if (!id) {
        const answer = await text({
          message: `Model for ${info.label}`,
          initialValue: process.env[info.modelEnv] || info.defaultModel,
        });
        if (isCancel(answer)) return;
        id = answer.trim();
      }
      process.env[info.modelEnv] = id;
      console.log(theme.ok(`  ✓ Now using ${describeModel()}`) + theme.dim(" (this session; /setup to save)\n"));
    },
  },
  {
    name: "provider",
    help: "Switch AI provider for this session",
    run: async () => {
      const choice = await select<AIProvider>({
        message: "Provider",
        initialValue: getAIProvider(),
        options: (Object.keys(PROVIDERS) as AIProvider[]).map((id) => ({
          value: id,
          label: PROVIDERS[id].label,
          hint: isProviderReady(id) ? "ready" : "needs setup",
        })),
      });
      if (isCancel(choice)) return;
      if (!isProviderReady(choice)) {
        process.env.AI_PROVIDER = choice;
        await runSetup();
        return;
      }
      process.env.AI_PROVIDER = choice;
      console.log(theme.ok(`  ✓ Now using ${describeModel()}\n`));
    },
  },
  {
    name: "setup",
    aliases: ["login", "config"],
    help: "Configure provider, API key and model (saved globally)",
    run: async () => void (await runSetup()),
  },
  {
    name: "init",
    help: "Generate an AGENTS.md describing this project",
    run: async (s) => runChatTurn(s, INIT_PROMPT, "agent"),
  },
  {
    name: "undo",
    help: "Revert the files changed by the last applied turn",
    run: async (s) => {
      const paths = s.executor.undoablePaths();
      if (!paths.length) {
        console.log(theme.dim("  Nothing to undo.\n"));
        return;
      }
      const ok = await confirm({ message: `Revert ${paths.length} file(s)? ${theme.dim(paths.join(", "))}` });
      if (isCancel(ok) || !ok) return;
      const { restored, errors } = s.executor.undoLastApply();
      for (const e of errors) console.log(theme.err(`  ✗ ${e}`));
      console.log(theme.ok(`  ↺ Reverted ${restored.length} file(s).`) + theme.dim(" Shell commands are not undone.\n"));
      s.pendingContext.push(`[Note: the user reverted your last changes to: ${restored.join(", ")}]`);
    },
  },
  {
    name: "compact",
    aliases: ["summarize", "summarise"],
    help: "Summarise the conversation so far to free up context",
    run: async (s) => compactSession(s, false),
  },
  {
    name: "clear",
    aliases: ["new", "reset"],
    help: "Start a fresh conversation",
    run: async (s) => {
      s.messages = [];
      s.pendingContext = [];
      console.clear();
      console.log(theme.dim("  Conversation cleared.\n"));
    },
  },
  {
    name: "cost",
    aliases: ["usage", "tokens"],
    help: "Token usage for this session",
    run: async (s) => {
      const t = s.totals;
      note(
        [
          `Input     ${formatTokens(t.inputTokens)} tokens`,
          `Output    ${formatTokens(t.outputTokens)} tokens`,
          `Turns     ${t.turns}`,
          `Time      ${formatDuration(t.ms)}`,
          `History   ${s.messages.length} messages (~${formatTokens(Math.round(historySize(s.messages) / 4))} tokens, /compact to shrink)`,
        ].join("\n"),
        "Session usage",
      );
    },
  },
  {
    name: "yes",
    aliases: ["auto"],
    help: "Toggle auto-approve for file edits (shell always asks)",
    run: async (s) => {
      s.autoApproveFiles = !s.autoApproveFiles;
      console.log(
        s.autoApproveFiles
          ? theme.warn("  Auto-approve ON: file edits apply without asking. /undo still works.\n")
          : theme.ok("  Auto-approve OFF: you review every change.\n"),
      );
    },
  },
  {
    name: "shell",
    help: "Toggle whether the agent may propose shell commands",
    run: async () => {
      const on = process.env.FUC_ALLOW_SHELL !== "1";
      process.env.FUC_ALLOW_SHELL = on ? "1" : "0";
      console.log(
        on
          ? theme.ok("  Agent shell commands ON (each mutating command still needs approval).\n")
          : theme.dim("  Agent shell commands OFF.\n"),
      );
    },
  },
  {
    name: "memory",
    help: "Show which project instruction files are loaded",
    run: async (s) => {
      const mem = loadProjectMemory(s.config.codebasePath);
      console.log(
        mem.files.length
          ? `  Loaded: ${mem.files.join(", ")}\n`
          : theme.dim("  No AGENTS.md / FUC.md found. Run /init to create one.\n"),
      );
    },
  },
  {
    name: "mcp",
    help: "Show connected MCP servers and their tools",
    run: async () => {
      const { MCP_CONFIG_PATH, getMcpStatus } = await import("../../core/mcp.ts");
      if (!existsSync(MCP_CONFIG_PATH)) {
        console.log(theme.dim(`  No MCP servers configured. Add them to ${MCP_CONFIG_PATH} (see the README's MCP section).\n`));
        return;
      }
      globalSpinner.start("Connecting to MCP servers…");
      const list = await getMcpStatus();
      globalSpinner.stop();
      if (!list.length) console.log(theme.dim(`  ${MCP_CONFIG_PATH} has no servers.\n`));
      for (const srv of list) {
        if (srv.ok) {
          const tools = srv.tools.length ? srv.tools.join(", ") : "no tools";
          console.log(`  ${theme.ok("✓")} ${srv.name}${srv.trusted ? theme.dim(" (trusted)") : ""} ${theme.dim(`· ${srv.tools.length} tools: ${tools}`)}`);
        } else {
          console.log(`  ${theme.err("✗")} ${srv.name} ${theme.dim(`· ${srv.error}`)}`);
        }
      }
      console.log(theme.dim("\n  MCP tools are available in agent mode. Untrusted servers ask before each call.\n"));
    },
  },
  {
    name: "doctor",
    help: "Check configuration",
    run: async () => void runDoctor(),
  },
  {
    name: "telegram",
    help: "Run the Telegram bot here until ctrl+c, then come back",
    run: async () => {
      // Loaded on demand so telegraf doesn't slow down session startup.
      const { runTelegramMode, telegramConfigError } = await import("../telegram/index.ts");
      const problem = telegramConfigError();
      if (problem) {
        console.log(theme.warn(`  ${problem}\n`));
        return;
      }
      console.log(theme.dim("  Starting the Telegram bot. The terminal session is paused until you press ctrl+c.\n"));
      await runTelegramMode();
      console.log(theme.ok("  ✓ Telegram bot stopped. Back in your session.\n"));
    },
  },
  {
    name: "exit",
    aliases: ["quit", "q"],
    help: "Leave fuc-code",
    run: async () => "exit",
  },
];

function findCommand(name: string): Command | undefined {
  return commands.find((c) => c.name === name || c.aliases?.includes(name));
}

/**
 * People often type a shell command like `fuc-code telegram` at the session
 * prompt. Point them at the slash command instead of sending it to the model.
 */
export function nestedCliHint(input: string): string | undefined {
  const words = input.trim().split(/\s+/);
  if (words[0]?.toLowerCase() === "npx") words.shift();
  // Only bare commands like `fuc-code telegram`; a sentence that mentions
  // fuc-code is a real request for the model.
  if (words[0]?.toLowerCase() !== "fuc-code" || words.length > 3) return undefined;
  const sub = words[1]?.toLowerCase();
  const slash: Record<string, string> = { telegram: "telegram", setup: "setup", login: "setup", doctor: "doctor", init: "init", fah: "telegram" };
  if (sub && slash[sub]) return `You're already inside fuc-code. Use /${slash[sub]} instead.`;
  return "You're already inside fuc-code. Type your request directly, or /help for commands.";
}

function switchMode(s: SessionState, mode: Mode): void {
  s.mode = mode;
  console.log(`  ${badge(mode)} ${theme.dim(MODE_INFO[mode].blurb)}\n`);
}

function printHelp(): void {
  const lines = commands.map(
    (c) => `  ${theme.accent(("/" + c.name + (c.args ? " " + c.args : "")).padEnd(18))} ${c.help}`,
  );
  console.log(
    [
      "",
      chalk.bold("  Commands"),
      ...lines,
      "",
      chalk.bold("  Shortcuts"),
      `  ${theme.accent("@path".padEnd(18))} attach a file or folder to your message`,
      `  ${theme.accent("!command".padEnd(18))} run a shell command yourself; output is shared with the AI`,
      `  ${theme.accent("/".padEnd(18))} pick a command from a menu`,
      `  ${theme.accent("↑ / ↓".padEnd(18))} scroll through earlier messages (kept between sessions)`,
      `  ${theme.accent("tab".padEnd(18))} complete /commands and @file paths`,
      `  ${theme.accent("\\ then enter".padEnd(18))} keep typing on a new line (pasting several lines works too)`,
      `  ${theme.accent("ctrl+c".padEnd(18))} stop the current task (twice to quit)`,
      "",
    ].join("\n"),
  );
}

function closest(name: string): string | undefined {
  const names = commands.flatMap((c) => [c.name, ...(c.aliases ?? [])]);
  return names.find((n) => n.startsWith(name.slice(0, 2)));
}

// ── Main loop ───────────────────────────────────────────────────────────────

/** Folder name for headers; a drive root like D:\ has no basename, so show it whole. */
function folderLabel(p: string): string {
  return path.basename(p) || p;
}

/** A whole drive or the home folder gives the agent (and the Telegram bot) far more than one project. */
export function isBroadWorkspace(p: string): boolean {
  const resolved = path.resolve(p);
  const home = homedir();
  return path.parse(resolved).root === resolved || (home !== "" && path.resolve(home) === resolved);
}

function printWelcome(s: SessionState): void {
  const mem = loadProjectMemory(s.config.codebasePath);
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const cwd = home && s.config.codebasePath.startsWith(home)
    ? "~" + s.config.codebasePath.slice(home.length)
    : s.config.codebasePath;
  const dot = theme.dim("  ·  ");
  // One line says where we are; extra lines only appear when something needs attention.
  console.log(`  ${theme.brandBold(`fuc-code v${pkg.version}`)}${dot}${describeModel()}${dot}${cwd}`);
  if (isBroadWorkspace(s.config.codebasePath)) {
    console.log(theme.warn("  careful: this is a whole drive or your home folder. Start fuc-code inside a project folder."));
  }
  const update = checkForUpdate(pkg.version);
  if (update) console.log(theme.warn(`  update ${update} available · npm i -g fuc-code`));
  const hints = ["/help", "@file", "!git status"].map((h) => theme.accent(h)).join(theme.dim(", "));
  const context = mem.files.length ? theme.dim(`  ·  context: ${mem.files.join(", ")}`) : theme.dim("  ·  /init adds project notes");
  console.log(theme.dim("  Describe a task, or try ") + hints + context);
}

export interface SessionOptions {
  mode?: Mode;
  initialPrompt?: string;
  autoApproveFiles?: boolean;
  showBanner?: boolean;
}

export async function ensureConfigured(): Promise<boolean> {
  let provider: AIProvider | undefined;
  try {
    provider = getAIProvider();
  } catch {
    provider = undefined;
  }
  if (provider && isProviderReady(provider)) return true;
  if (!process.stdin.isTTY) return false;
  return runSetup({ firstRun: true });
}

export async function startSession(opts: SessionOptions = {}): Promise<void> {
  if (opts.showBanner !== false) printBanner();
  if (!(await ensureConfigured())) return;

  const s = createSession(opts.mode ?? "agent");
  s.autoApproveFiles = Boolean(opts.autoApproveFiles);
  s.mcpApprover = approveMcp;
  printWelcome(s);

  let queued = opts.initialPrompt?.trim();
  let lastCancel = 0;
  let prompts = 0;

  while (true) {
    let input: string;
    if (queued) {
      input = queued;
      queued = undefined;
      console.log(`${badge(s.mode)} ${input}`);
    } else {
      const task = s.mode === "ask" ? "Ask about your code" : s.mode === "plan" ? "Describe a goal to plan" : "What should we build or fix?";
      // Full guidance on the first prompt only; after that the header is just mode + folder.
      const first = prompts++ === 0;
      const extra = first ? `  ${theme.dim(task)}${theme.dim("  ·  ↑ history · tab completes · end a line with \\ for more")}` : "";
      const answer = await readInput({
        header: `${badge(s.mode)} ${theme.dim(folderLabel(s.config.codebasePath))}${extra}`,
        commands: commands.flatMap((c) => [c.name, ...(c.aliases ?? [])]),
        root: s.config.codebasePath,
      });
      if (answer === null) break; // ctrl+d
      if (answer === CANCELLED) {
        if (Date.now() - lastCancel < 2000) break;
        lastCancel = Date.now();
        console.log(theme.dim("  Press ctrl+c again to exit, or type /exit."));
        continue;
      }
      input = answer;
    }
    if (!input) continue;

    if (input.startsWith("!")) {
      runUserShell(s, input.slice(1).trim());
      continue;
    }

    const cliHint = nestedCliHint(input);
    if (cliHint) {
      console.log(theme.warn(`  ${cliHint}\n`));
      continue;
    }

    if (input.startsWith("/")) {
      let [name = "", ...rest] = input.slice(1).split(/\s+/);
      name = name.toLowerCase();
      if (!name) {
        const picked = await select({
          message: "Command",
          options: commands.map((c) => ({ value: c.name, label: "/" + c.name, hint: c.help })),
        });
        if (isCancel(picked)) continue;
        name = picked;
      }
      const cmd = findCommand(name);
      if (!cmd) {
        const guess = closest(name);
        console.log(theme.warn(`  Unknown command /${name}.`) + (guess ? theme.dim(` Did you mean /${guess}?`) : "") + theme.dim(" /help lists all.\n"));
        continue;
      }
      try {
        if ((await cmd.run(s, rest.join(" ").trim())) === "exit") break;
      } catch (error) {
        console.log(theme.err(`  ✗ ${failLine(errorText(error))}\n`));
      }
      continue;
    }

    if (s.mode === "plan") await runPlanTurn(s, input);
    else await runChatTurn(s, input);
  }

  if (existsSync(join(GLOBAL_DIR, "mcp.json"))) await (await import("../../core/mcp.ts")).closeMcp();
  const t = s.totals;
  console.log(
    theme.dim(`\n  Bye! ${t.turns} turn${t.turns === 1 ? "" : "s"} · ${formatTokens(t.inputTokens + t.outputTokens)} tokens\n`),
  );
}
