import { confirm, intro, isCancel, log, note, outro, password, select, spinner, text } from "@clack/prompts";
import chalk from "chalk";
import { generateText } from "ai";
import { PROVIDERS, listRemoteModels, type AIProvider, type RemoteModel } from "../ai/providers.ts";
import { getAgentModel } from "../ai/ai.config.ts";
import { getAIErrorMessage } from "../ai/errors.ts";
import { GLOBAL_ENV_PATH, saveGlobalEnv } from "../core/env.ts";
import { theme } from "./render.ts";

async function verifyConnection(): Promise<string | undefined> {
  const prev = process.env.FUC_LOCAL_FALLBACK;
  process.env.FUC_LOCAL_FALLBACK = "0"; // test the provider itself, not the fallback
  try {
    await generateText({
      model: getAgentModel(),
      prompt: "Reply with the single word: ok",
      maxOutputTokens: 16,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(30_000),
    });
    return undefined;
  } catch (error) {
    return getAIErrorMessage(error) ?? (error as Error)?.message ?? String(error);
  } finally {
    if (prev === undefined) delete process.env.FUC_LOCAL_FALLBACK;
    else process.env.FUC_LOCAL_FALLBACK = prev;
  }
}

async function pickModel(provider: AIProvider): Promise<string | undefined> {
  const info = PROVIDERS[provider];
  const current = process.env[info.modelEnv]?.trim() || info.defaultModel;

  const s = spinner();
  s.start("Fetching available models…");
  let models: RemoteModel[] = [];
  try {
    models = await listRemoteModels(provider);
    s.stop(`${models.length} models available${models.some((m) => m.free) ? `, ${models.filter((m) => m.free).length} free` : ""}`);
  } catch (error) {
    s.stop(theme.dim(`Couldn't list models (${(error as Error).message}); type one instead.`));
  }

  if (models.length) {
    const CUSTOM = "\u0000custom";
    const choice = await select<string>({
      message: "Model",
      initialValue: models.some((m) => m.id === current) ? current : models[0]!.id,
      maxItems: 12,
      options: [
        ...models.map((m) => ({
          value: m.id,
          label: m.id,
          // Zen's free tier is restricted to the OpenCode app itself.
          hint: m.free ? (provider === "opencode" ? "free in OpenCode app only" : "free") : undefined,
        })),
        { value: CUSTOM, label: "Type a model id…" },
      ],
    });
    if (isCancel(choice)) return undefined;
    if (choice !== CUSTOM) return choice;
  }

  const typed = await text({
    message: "Model id",
    initialValue: current,
    validate: (v) => (v?.trim() ? undefined : "Required"),
  });
  return isCancel(typed) ? undefined : typed.trim();
}

/** Interactive first-run / reconfigure wizard. Returns true when a provider was saved. */
export async function runSetup(opts: { firstRun?: boolean } = {}): Promise<boolean> {
  intro(chalk.bgHex("#ac9cc1").black(opts.firstRun ? " Welcome to fuc-code " : " fuc-code setup "));
  if (opts.firstRun) {
    log.message(
      "Let's connect a model. This takes about 30 seconds and only happens once.\n" +
        theme.dim(`Settings are saved to ${GLOBAL_ENV_PATH} and work in every folder.`),
    );
  }

  const current = process.env.AI_PROVIDER?.trim().toLowerCase();
  const provider = await select<AIProvider>({
    message: "Which model provider do you want to use?",
    initialValue: (current && current in PROVIDERS ? current : "openrouter") as AIProvider,
    options: (Object.keys(PROVIDERS) as AIProvider[]).map((id) => ({
      value: id,
      label: PROVIDERS[id].label,
      hint: PROVIDERS[id].hint,
    })),
  });
  if (isCancel(provider)) {
    outro(chalk.dim("Setup cancelled. Run `fuc-code setup` any time."));
    return false;
  }

  const info = PROVIDERS[provider];
  const updates: Record<string, string> = { AI_PROVIDER: provider };

  if (info.keyEnv) {
    const existing = process.env[info.keyEnv]?.trim();
    if (info.signupUrl) log.info(`Get a key at ${chalk.underline(info.signupUrl)}`);
    const key = await password({
      message: existing ? `${info.label} API key ${theme.dim("(enter to keep current)")}` : `Paste your ${info.label} API key`,
      mask: "•",
      validate: (v) => (!v?.trim() && !existing ? "An API key is required" : undefined),
    });
    if (isCancel(key)) {
      outro(chalk.dim("Setup cancelled."));
      return false;
    }
    updates[info.keyEnv] = key.trim() || existing!;
  } else {
    const url = await text({
      message: "Local server URL (OpenAI-compatible)",
      initialValue: process.env.LOCAL_MODEL_BASE_URL || "http://127.0.0.1:8080/v1",
      placeholder: "Ollama: http://127.0.0.1:11434/v1",
    });
    if (isCancel(url)) return false;
    updates.LOCAL_MODEL_BASE_URL = url.trim();
  }

  // Make the freshly entered key visible to the model-list request.
  if (info.keyEnv) process.env[info.keyEnv] = updates[info.keyEnv]!;
  const model = await pickModel(provider);
  if (model === undefined) return false;
  updates[info.modelEnv] = model;

  const allowShell = await confirm({
    message: "Let the agent propose shell commands? (each one still needs your OK)",
    initialValue: process.env.FUC_ALLOW_SHELL === "1",
  });
  if (isCancel(allowShell)) return false;
  updates.FUC_ALLOW_SHELL = allowShell ? "1" : "0";

  const path = saveGlobalEnv(updates);

  const s = spinner();
  s.start(`Testing ${info.label}…`);
  const error = await verifyConnection();
  if (error) {
    s.stop(theme.warn(`Saved, but the test call failed: ${error}`));
    note("Run `fuc-code setup` again to change the key or model,\nor `fuc-code doctor` to inspect your configuration.", "Next");
  } else {
    s.stop(theme.ok(`Connected to ${info.label} (${updates[info.modelEnv]}).`));
  }

  outro(`Saved to ${theme.dim(path)}`);
  return true;
}
