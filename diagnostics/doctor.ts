import fs from "node:fs";
import { MCP_CONFIG_PATH, readMcpConfig } from "../core/mcp.ts";
import chalk from "chalk";
import {
  getConfiguredModel,
  getModelValidationError,
  parseAIProvider,
} from "../ai/ai.config.ts";
import { PROVIDERS } from "../ai/providers.ts";
import { loadProjectMemory } from "../core/context.ts";
import { GLOBAL_ENV_PATH } from "../core/env.ts";

type CheckLevel = "pass" | "warning" | "failure";

interface Check {
  label: string;
  level: CheckLevel;
  detail: string;
}

function icon(level: CheckLevel): string {
  if (level === "pass") return chalk.green("✓");
  if (level === "warning") return chalk.yellow("!");
  return chalk.red("✗");
}

function color(level: CheckLevel, text: string): string {
  if (level === "pass") return chalk.green(text);
  if (level === "warning") return chalk.yellow(text);
  return chalk.red(text);
}

export function runDoctor(): boolean {
  const checks: Check[] = [];
  const add = (label: string, level: CheckLevel, detail: string) =>
    checks.push({ label, level, detail });

  try {
    fs.accessSync(process.cwd(), fs.constants.R_OK | fs.constants.W_OK);
    add("Workspace", "pass", `${process.cwd()} is readable and writable.`);
  } catch {
    add(
      "Workspace",
      "failure",
      `${process.cwd()} must be readable and writable before the agent can run.`,
    );
  }

  const bunVersion = (process.versions as { bun?: string }).bun;
  add("Runtime", "pass", bunVersion ? `Bun ${bunVersion}.` : `Node ${process.versions.node}.`);

  const provider = parseAIProvider();
  add(
    "AI provider",
    provider ? "pass" : "failure",
    provider
      ? `Using ${provider}.`
      : `AI_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(", ")}.`,
  );

  if (provider) {
    const info = PROVIDERS[provider];
    if (info.keyEnv) {
      const apiKeyPresent = Boolean(process.env[info.keyEnv]?.trim());
      add(
        `${info.label} API key`,
        apiKeyPresent ? "pass" : "failure",
        apiKeyPresent
          ? "Configured (value hidden)."
          : `Missing ${info.keyEnv}. Run \`fuc-code setup\`.`,
      );
    } else {
      add("Local server", "pass", process.env.LOCAL_MODEL_BASE_URL || "http://127.0.0.1:8080/v1");
    }

    const modelId = getConfiguredModel(provider);
    const modelError = getModelValidationError(provider, modelId);
    add(`${info.label} model`, modelError ? "failure" : "pass", modelError ? modelError : `Using ${modelId}.`);
  }

  const memory = loadProjectMemory(process.cwd());
  add(
    "Project instructions",
    memory.files.length ? "pass" : "warning",
    memory.files.length ? memory.files.join(", ") : "Optional. Run `fuc-code init` to create AGENTS.md.",
  );

  add(
    "Agent shell commands",
    process.env.FUC_ALLOW_SHELL === "1" ? "pass" : "warning",
    process.env.FUC_ALLOW_SHELL === "1"
      ? "Enabled (every mutating command still needs approval)."
      : "Off. Enable with /shell in a session or FUC_ALLOW_SHELL=1.",
  );

  add(
    "Global config",
    fs.existsSync(GLOBAL_ENV_PATH) ? "pass" : "warning",
    fs.existsSync(GLOBAL_ENV_PATH) ? GLOBAL_ENV_PATH : "Not created yet. Run `fuc-code setup`.",
  );

  const firecrawlPresent = Boolean(process.env.FIRECRAWL_API_KEY?.trim());
  add(
    "Firecrawl web research",
    firecrawlPresent ? "pass" : "warning",
    firecrawlPresent
      ? "Configured (value hidden)."
      : "Optional. Web research should stay disabled until FIRECRAWL_API_KEY is set.",
  );

  const telegramTokenPresent = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
  const ownerId = process.env.TELEGRAM_OWNER_ID?.trim() ?? "";
  const telegramLevel: CheckLevel =
    telegramTokenPresent && /^-?\d+$/.test(ownerId)
      ? "pass"
      : telegramTokenPresent || ownerId
        ? "failure"
        : "warning";
  add(
    "Telegram mode",
    telegramLevel,
    telegramLevel === "pass"
      ? "Bot token and owner chat ID are configured (token hidden)."
      : telegramLevel === "failure"
        ? "Set both TELEGRAM_BOT_TOKEN and a numeric TELEGRAM_OWNER_ID."
        : "Optional. Set TELEGRAM_BOT_TOKEN and TELEGRAM_OWNER_ID to enable it.",
  );

  // Check the file only; connecting to servers would make doctor slow.
  const mcp = readMcpConfig();
  const mcpNames = Object.keys(mcp.servers);
  add(
    "MCP servers",
    mcp.error ? "failure" : mcpNames.length ? "pass" : "warning",
    mcp.error
      ? mcp.error
      : mcpNames.length
        ? `${mcpNames.join(", ")} (use /mcp in a session to connect and list tools).`
        : `Optional. Add servers to ${MCP_CONFIG_PATH} to give the agent extra tools.`,
  );

  console.log(chalk.bold("\n🩺 fuc-code doctor\n"));
  for (const check of checks) {
    console.log(
      `  ${icon(check.level)} ${chalk.bold(check.label)} — ${color(check.level, check.detail)}`,
    );
  }

  const failures = checks.filter((check) => check.level === "failure").length;
  const warnings = checks.filter((check) => check.level === "warning").length;
  if (failures > 0) {
    console.log(chalk.red(`\n${failures} required check(s) failed.\n`));
    return false;
  }

  const suffix = warnings === 1 ? "warning" : "warnings";
  console.log(
    warnings > 0
      ? chalk.yellow(`\nReady with ${warnings} optional ${suffix}.\n`)
      : chalk.green("\nAll checks passed.\n"),
  );
  return true;
}
