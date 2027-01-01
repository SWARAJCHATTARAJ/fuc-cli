import { Telegraf } from "telegraf";
import chalk from "chalk";
import { WELCOME } from "./constants";
import { resolve as pathResolve } from "path";
import { registerHandlers } from "./handlers";

/** Why Telegram mode can't start, or undefined when it's configured. */
export function telegramConfigError(): string | undefined {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const ownerId = process.env.TELEGRAM_OWNER_ID?.trim();
  if (!token || !ownerId) {
    return "Telegram isn't set up yet. Run `fuc-code setup` (or /setup) and pick \"Telegram bot\" under Optional extras.";
  }
  if (!/^-?\d+$/.test(ownerId)) {
    return "TELEGRAM_OWNER_ID must be your numeric chat ID (get it from @userinfobot).";
  }
  return undefined;
}

/** Runs the bot until Ctrl+C or until the owner declines the workspace. */
export async function runTelegramMode() {
  const configError = telegramConfigError();
  if (configError) {
    console.log(chalk.red(`  ✗ ${configError}\n`));
    return;
  }
  const token = process.env.TELEGRAM_BOT_TOKEN!.trim();
  const ownerId = process.env.TELEGRAM_OWNER_ID!.trim();

  const bot = new Telegraf(token);
  const workspacePath = pathResolve(process.cwd());
  let workspaceConfirmed = false;

  let stopBot: () => void = () => {};
  let stopping = false;
  const stopped = new Promise<void>((resolve) => {
    stopBot = () => {
      if (stopping) return;
      stopping = true;
      process.off("SIGINT", stopBot);
      process.off("SIGTERM", stopBot);
      try {
        bot.stop("SIGINT");
      } catch {
        // Already stopped.
      }
      resolve();
    };
  });

  bot.action('ws_confirm', async (ctx) => {
    if (ctx.chat?.id.toString() !== ownerId) return ctx.answerCbQuery();
    workspaceConfirmed = true;
    await ctx.editMessageText(`✅ Workspace confirmed: \`${workspacePath}\``, { parse_mode: "Markdown" });
    await ctx.answerCbQuery('Confirmed!');
    await ctx.reply(WELCOME, { parse_mode: "Markdown" });
  });

  bot.action('ws_cancel', async (ctx) => {
    if (ctx.chat?.id.toString() !== ownerId) return ctx.answerCbQuery();
    await ctx.editMessageText(`❌ Workspace declined: \`${workspacePath}\``, { parse_mode: "Markdown" });
    await ctx.answerCbQuery('Declined!');
    console.log(chalk.yellow("Workspace declined in Telegram. Bot stopped.\n"));
    // Let Telegraf finish this update before stopping polling.
    setImmediate(stopBot);
  });

  bot.use(async (ctx, next) => {
    if (!workspaceConfirmed && ctx.callbackQuery && 'data' in ctx.callbackQuery && (ctx.callbackQuery.data === 'ws_confirm' || ctx.callbackQuery.data === 'ws_cancel')) {
      return next();
    }
    if (!workspaceConfirmed) {
      if (ctx.chat?.id.toString() === ownerId) {
        await ctx.reply(`⚠️ Please confirm the workspace first:\n\`${workspacePath}\``, { parse_mode: "Markdown" });
      }
      return;
    }
    return next();
  });

  registerHandlers(bot);

  await bot.telegram.sendMessage(
    ownerId,
    `Workspace: \`${workspacePath}\`\n\nUse this folder as the workspace?`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Yes", callback_data: "ws_confirm" },
            { text: "❌ No", callback_data: "ws_cancel" }
          ]
        ]
      }
    }
  );
  console.log(chalk.green("Sent workspace confirmation to Telegram.\n"));

  process.on("SIGINT", stopBot);
  process.on("SIGTERM", stopBot);
  bot.launch().catch((error) => {
    // Stopping the bot makes its polling loop reject; that's expected, not a crash.
    if (stopping) return;
    console.log(chalk.red(`  ✗ Telegram bot stopped: ${(error as Error)?.message ?? error}\n`));
    stopBot();
  });
  console.log(chalk.green("Telegram bot is running. Press Ctrl+C to stop.\n"));

  await stopped;
}
