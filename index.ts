#!/usr/bin/env node

import { Command, Option } from "commander";
import { loadEnv } from "./core/env.ts";
// Embedded at build time so the compiled binary doesn't need package.json on disk.
import pkg from "./package.json" with { type: "json" };

const installDir = (import.meta as { dir?: string }).dir ?? process.cwd();
loadEnv(installDir);


type Mode = "agent" | "ask" | "plan";

interface RootOptions {
  print?: boolean;
  mode?: Mode;
  yes?: boolean;
  model?: string;
  provider?: string;
}

async function applyOverrides(opts: RootOptions): Promise<void> {
  if (opts.provider) process.env.AI_PROVIDER = opts.provider;
  if (!opts.model) return;
  // Lazy import keeps `--help` and `--version` instant.
  const { PROVIDERS } = await import("./ai/providers.ts");
  const id = (process.env.AI_PROVIDER || "openrouter").toLowerCase() as keyof typeof PROVIDERS;
  const info = PROVIDERS[id];
  if (info) process.env[info.modelEnv] = opts.model;
}

const program = new Command();

program
  .name("fuc-code")
  .description("An AI coding agent for your terminal. Every change waits for your approval.")
  .version(pkg.version, "-v, --version")
  .argument("[prompt...]", "start the session with this request")
  .option("-p, --print", "answer once and exit (for scripts and pipes)")
  .addOption(new Option("-m, --mode <mode>", "start in this mode").choices(["agent", "ask", "plan"]))
  .option("-y, --yes", "auto-approve file edits (shell commands always ask)")
  .option("--model <id>", "use this model for this run")
  .option("--provider <name>", "use this provider for this run")
  .addHelpText(
    "after",
    `
Examples:
  $ fuc-code                                 start an interactive session
  $ fuc-code "add input validation to the signup form"
  $ fuc-code -m ask "where is auth handled?"
  $ fuc-code -p "explain @src/index.ts"      print an answer and exit
  $ git diff | fuc-code -p "write a commit message"

Inside a session: /help for commands, @file to attach, !cmd to run a command.`,
  )
  .action(async (promptParts: string[], opts: RootOptions) => {
    await applyOverrides(opts);
    const prompt = promptParts.join(" ").trim();

    if (opts.print) {
      if (!prompt) program.error("--print needs a prompt, e.g. fuc-code -p \"summarize this repo\"");
      const { runPrint } = await import("./modes/session/print.ts");
      process.exitCode = await runPrint(prompt, { mode: opts.mode, yes: opts.yes });
      return;
    }

    if (!process.stdin.isTTY) {
      program.error("Interactive mode needs a terminal. Use -p/--print for scripts and pipes.");
    }

    const { startSession } = await import("./modes/session/repl.ts");
    await startSession({ mode: opts.mode, initialPrompt: prompt, autoApproveFiles: opts.yes });
  });

program
  .command("setup")
  .alias("login")
  .description("connect a model provider (saved to ~/.fuc/.env)")
  .action(async () => {
    const { runSetup } = await import("./tui/setup.ts");
    await runSetup();
  });

program
  .command("doctor")
  .description("check configuration without exposing secrets")
  .action(async () => {
    const { runDoctor } = await import("./diagnostics/doctor.ts");
    if (!runDoctor()) process.exitCode = 1;
  });

program
  .command("init")
  .description("generate an AGENTS.md that teaches the agent about this project")
  .action(async () => {
    const { startSession } = await import("./modes/session/repl.ts");
    await startSession({ initialPrompt: "/init", showBanner: false });
  });

program
  .command("telegram")
  .description("run the Telegram bot for remote control from your phone")
  .action(async () => {
    const { runTelegramMode } = await import("./modes/telegram/index.ts");
    await runTelegramMode();
  });

program
  .command("fah", { hidden: true })
  .description("legacy launcher: pick terminal or Telegram")
  .action(async () => {
    const { runWakeup } = await import("./tui/fah.ts");
    await runWakeup();
  });

await program.parseAsync(process.argv);
