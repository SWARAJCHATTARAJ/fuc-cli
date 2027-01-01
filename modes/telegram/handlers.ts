import type { Telegraf } from "telegraf";
import { isOwner } from "./auth";
import { WELCOME } from "./constants";
import { clip, commandArg } from "./text";
import { runAgent, runAsk, runPlanSteps } from "./agent-run";
import { generatePlan } from "../plan/planner";
import { planKeyboard, planMessage, planSessions, refreshPlanUi, type PlanSession } from "./plan-session";
import { approvalDiff, approvalSessions, clearApprovalSession } from "./approval-session";
import { getAIErrorMessage } from "../../ai/errors";
import { failLine, winLine } from "../../core/voice.ts";

export function registerHandlers(bot: Telegraf) {
  bot.command("start", async (ctx) => {
    if (!isOwner(ctx.chat.id)) return;
    await ctx.reply(WELCOME, { parse_mode: "Markdown" });
  });

  bot.command("ask", async (ctx) => {
    if (!isOwner(ctx.chat.id)) return;
    const q = commandArg(ctx.message.text, "ask");
    if (!q)
      return ctx.reply("Usage: `/ask <your question>`", {
        parse_mode: "Markdown",
      });

    await ctx.reply("🔍 Researching your question…");
    runAsk(ctx, q).catch(err => {
      const msg = getAIErrorMessage(err);
      if (msg) ctx.reply(`❌ ${failLine(msg)}`);
      else console.error(err);
    });
  });

  bot.command("agent", async (ctx) => {
    if (!isOwner(ctx.chat.id)) return;
    const goal = commandArg(ctx.message.text, "agent");
    if (!goal)
      return ctx.reply("Usage: `/agent <task description>`", {
        parse_mode: "Markdown",
      });
    await ctx.reply("🤖 Agent is working on your task…");
    runAgent(ctx, ctx.chat.id, goal).catch(err => {
      const msg = getAIErrorMessage(err);
      if (msg) ctx.reply(`❌ ${failLine(msg)}`);
      else console.error(err);
    });
  });

  bot.command("plan", async (ctx) => {
    if (!isOwner(ctx.chat.id)) return;
    const goal = commandArg(ctx.message.text, "plan");

    if (!goal)
      return ctx.reply("Usage: `/plan <your goal>`", {
        parse_mode: "Markdown",
      });

    await ctx.reply("🧭 Generating a plan…");

    void (async ()=>{
        const plan = await generatePlan(goal)
        const session:PlanSession = {plan , selected:new Set(plan.steps.map((s)=>s.id))}
        await ctx.reply(planMessage(session) , {parse_mode:"Markdown", ...planKeyboard(session)});
         planSessions.set(ctx.chat.id, session);
    })().catch(err => {
      const msg = getAIErrorMessage(err);
      if (msg) ctx.reply(`❌ ${failLine(msg)}`);
      else console.error(err);
    });
  });

    bot.action(/^plan_toggle:(.+)$/, async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = planSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();

    const id = ctx.match[1]!;
    if (s.selected.has(id)) s.selected.delete(id);
    else s.selected.add(id);

    await refreshPlanUi(ctx, s);
    await ctx.answerCbQuery();
  });

  
  bot.action('plan_all', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = planSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();
    for (const step of s.plan.steps) s.selected.add(step.id);
    await refreshPlanUi(ctx, s);
    await ctx.answerCbQuery();
  });

    bot.action('plan_none', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = planSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();
    s.selected.clear();
    await refreshPlanUi(ctx, s);
    await ctx.answerCbQuery();
  });

   bot.action('plan_proceed', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = planSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();

    const steps = s.plan.steps.filter((step) => s.selected.has(step.id));
    if (steps.length === 0) return ctx.answerCbQuery();

    const { plan } = s;
    planSessions.delete(ctx.chat!.id);
    const list = steps.map((step, i) => `${i + 1}. ${step.title}`).join('\n');
    await ctx.editMessageText(`🚀 Executing ${steps.length} step(s)…\n\n${list}`);
    await ctx.answerCbQuery();

    void runPlanSteps(ctx, ctx.chat!.id, plan, steps).catch(err => {
      const msg = getAIErrorMessage(err);
      if (msg) ctx.reply(`❌ ${failLine(msg)}`);
      else console.error(err);
    });
  });

  bot.command("cancel", async (ctx) => {
    if (!isOwner(ctx.chat.id)) return;
    let canceled = false;
    const s = approvalSessions.get(ctx.chat.id);
    if (s) {
      clearApprovalSession(ctx.chat.id);
      for (const a of s.pending) s.tracker.updateStatus(a.id, 'rejected', false);
      s.executor.clearStaging();
      if (s.messageId) {
        await ctx.telegram.editMessageText(ctx.chat.id, s.messageId, undefined, '❌ Session explicitly canceled.').catch(() => {});
      }
      canceled = true;
    }
    const ps = planSessions.get(ctx.chat.id);
    if (ps) {
      planSessions.delete(ctx.chat.id);
      canceled = true;
    }
    if (canceled) {
      await ctx.reply("✅ Active session canceled.");
    } else {
      await ctx.reply("No active session to cancel.");
    }
  });

  bot.action('approval_diff', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = approvalSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();
    await ctx.answerCbQuery();
    const rawDiff = clip(approvalDiff(s.pending), 3900); // Leave room for markdown
    await ctx.reply('```diff\n' + rawDiff + '\n```', { parse_mode: 'Markdown' });
  });

  bot.action('approval_accept', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = approvalSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();

    for (const a of s.pending) s.tracker.updateStatus(a.id, 'approved', true);
    const { errors, appliedCount } = s.executor.applyApprovedFromTracker();

    clearApprovalSession(ctx.chat!.id);
    
    if (errors.length) {
      await ctx.editMessageText(`⚠️ ${failLine(`Applied ${appliedCount} change(s), but some failed:`)}\n\n${errors.map(e => `• ${e}`).join('\n')}`);
      await ctx.answerCbQuery('Failed!');
      console.error(errors);
    } else {
      s.executor.clearStaging();
      const win = winLine();
      await ctx.editMessageText(`✅ All changes applied.${win ? `\n\n${win}` : ""}`);
      await ctx.answerCbQuery('Applied!');
    }
  });

  bot.action('approval_reject', async (ctx) => {
    if (!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
    const s = approvalSessions.get(ctx.chat!.id);
    if (!s) return ctx.answerCbQuery();

    clearApprovalSession(ctx.chat!.id);
    for (const a of s.pending) s.tracker.updateStatus(a.id, 'rejected', false);
    s.executor.clearStaging();

    await ctx.editMessageText('❌ All changes rejected. Nothing was applied.');
    await ctx.answerCbQuery('Rejected');
  });

}