import { ToolLoopAgent, stepCountIs, type ToolSet } from "ai";
import { getAgentModel } from "../../ai/ai.config.ts";
import { ActionTracker } from "../agent/action.tracker.ts";
import { ToolExecutor } from "../agent/tool.executor.ts";
import { defaultAgentConfig, type AgentConfig } from "../agent/types.ts";
import type { Plan, PlanStep } from "../plan/types.ts";
import { buildInstructions, createModeTools, type Mode } from "../session/engine.ts";
import { replyMd } from "./text.ts";
import { finishOrApprove } from "./approval-session.ts";
import { globalSpinner } from "../../tui/spinner.ts";

// Telegram uses the same instructions and tools as the terminal session
// (session/engine.ts), so behaviour and safety rules stay identical.

function readOnlyConfig(): AgentConfig {
  const c = defaultAgentConfig();
  c.tools.allowFileCreation = false;
  c.tools.allowFileModification = false;
  c.tools.allowFolderCreation = false;
  c.tools.allowShellExecution = false;
  return c;
}

function createAgent(mode: Mode, config: AgentConfig, tools: ToolSet, maxSteps: number) {
  return new ToolLoopAgent({
    model: getAgentModel(),
    stopWhen: stepCountIs(maxSteps),
    instructions: buildInstructions(mode, config),
    tools,
  });
}

async function withTelegramSpinner<T>(ctx: any, initialLabel: string, fn: () => Promise<T>): Promise<T> {
  const chatId = ctx.chat.id;
  const statusMsg = await ctx.reply(`⏳ ${initialLabel}...`);
  void ctx.sendChatAction("typing").catch(() => {});
  const typingInterval = setInterval(() => ctx.sendChatAction("typing").catch(() => {}), 4000);
  
  let currentLabel = initialLabel;
  let startTime = Date.now();
  
  const rmListener = globalSpinner.addListener((label) => {
    currentLabel = label;
  });

  const statusInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    const text = `⏳ ${currentLabel} (${elapsed}s)`;
    ctx.telegram.editMessageText(chatId, statusMsg.message_id, undefined, text).catch(() => {});
  }, 3500);

  try {
    return await fn();
  } finally {
    clearInterval(typingInterval);
    clearInterval(statusInterval);
    rmListener();
    ctx.telegram.editMessageText(chatId, statusMsg.message_id, undefined, `✅ Finished`).catch(() => {});
  }
}


export async function runAsk(ctx: any, question: string) {
  const config = readOnlyConfig();
  const tracker = new ActionTracker();
  const executor = new ToolExecutor(tracker, config);
  const agent = createAgent("ask", config, await createModeTools("ask", executor, tracker), 20);

  await withTelegramSpinner(ctx, "Researching", async () => {
    const { text } = await agent.generate({ prompt: question });
    await replyMd(ctx, text || "no answer");
  });
}

export async function runAgent(ctx: any, chatId: number, goal: string) {
  const config = defaultAgentConfig();
  const tracker = new ActionTracker();
  const executor = new ToolExecutor(tracker, config);
  const agent = createAgent("agent", config, await createModeTools("agent", executor, tracker), 40);

  await withTelegramSpinner(ctx, "Working", async () => {
    const { text } = await agent.generate({ prompt: goal });
    if (text?.trim()) await replyMd(ctx, text.trim());
  });
  await finishOrApprove(ctx, chatId, tracker, executor, '✅ Done. No file changes were needed.');
}

export async function runPlanSteps(
  ctx: any,
  chatId: number,
  plan: Plan,
  steps: PlanStep[],
) {
  const config = defaultAgentConfig();
  const tracker = new ActionTracker();
  const executor = new ToolExecutor(tracker, config);
  const tools = await createModeTools("plan", executor, tracker);

  await withTelegramSpinner(ctx, "Executing plan", async () => {
    for (const step of steps) {
      await ctx.reply(`🔧 Executing: *${step.title}*`, { parse_mode: 'Markdown' });
      const prompt = [`Goal: ${plan.goal}`, `Step: ${step.title}`, step.description].join('\n');
      const { text } = await createAgent("plan", config, tools, 30).generate({ prompt });
      if (text?.trim()) await replyMd(ctx, text.trim());
    }
  });

  await finishOrApprove(ctx, chatId, tracker, executor, '✅ All steps done. No file changes needed.');
}
