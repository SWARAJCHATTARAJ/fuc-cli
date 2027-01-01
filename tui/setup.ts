import { confirm, intro, isCancel, log, multiselect, note, outro, password, select, spinner, text } from "@clack/prompts";
import { spawn } from "node:child_process";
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

/** "bad" only when the provider says the key is invalid (401/403). */
export async function checkApiKey(url: string, key: string): Promise<"ok" | "bad" | "unknown"> {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) return "bad";
    return res.ok ? "ok" : "unknown";
  } catch {
    return "unknown";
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

/** Open a URL in the user's browser. Best effort: the URL is always printed too. */
function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // No browser available (SSH, container): the printed link still works.
  }
}

/** Offer to open a page, always showing the link. Returns false if cancelled. */
async function offerLink(label: string, url: string): Promise<boolean> {
  log.info(`${label}: ${chalk.underline(url)}`);
  const open = await confirm({ message: `Open ${label} in your browser now?`, initialValue: true });
  if (isCancel(open)) return false;
  if (open) openInBrowser(url);
  return true;
}

/**
 * Wait for the user to message their bot and return that chat's ID.
 * Skips messages sent before we started so an old chat isn't picked up.
 */
async function waitForChatId(token: string, timeoutMs = 120_000): Promise<string | undefined> {
  const api = (method: string, query = "") => `https://api.telegram.org/bot${token}/${method}${query}`;
  type Update = { update_id: number; message?: { chat?: { id?: number } } };
  try {
    const first = (await (await fetch(api("getUpdates", "?offset=-1"))).json()) as { result?: Update[] };
    let offset = (first.result?.at(-1)?.update_id ?? -1) + 1;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const wait = Math.max(1, Math.min(25, Math.floor((deadline - Date.now()) / 1000)));
      const res = await fetch(api("getUpdates", `?offset=${offset}&timeout=${wait}`), {
        signal: AbortSignal.timeout((wait + 10) * 1000),
      });
      const body = (await res.json()) as { ok?: boolean; result?: Update[] };
      if (!body.ok) return undefined;
      for (const update of body.result ?? []) {
        offset = update.update_id + 1;
        const id = update.message?.chat?.id;
        if (id !== undefined) {
          // Mark it read so the bot doesn't answer this /start again later.
          await fetch(api("getUpdates", `?offset=${offset}&timeout=0`)).catch(() => {});
          return String(id);
        }
      }
    }
  } catch {
    // Network problem: fall back to typing the ID.
  }
  return undefined;
}

/** Ask Telegram who a bot token belongs to. Returns the bot's @username, or an error. */
async function checkTelegramToken(token: string): Promise<{ username?: string; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15_000) });
    const body = (await res.json()) as { ok?: boolean; result?: { username?: string }; description?: string };
    if (body.ok) return { username: body.result?.username };
    return { error: body.description ?? `HTTP ${res.status}` };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** Optional Telegram bot settings. Returns false if the user cancelled. */
async function setupTelegram(updates: Record<string, string>): Promise<boolean> {
  const existingToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const existingOwner = process.env.TELEGRAM_OWNER_ID?.trim();
  note(
    [
      "You'll create your own bot. It takes about a minute:",
      "",
      "1. Open @BotFather in Telegram (we can open it for you).",
      "2. Send it:  /newbot",
      "3. Pick a name, then a username ending in 'bot'.",
      "4. BotFather replies with a token like 123456:ABC-xyz…",
      "   Copy it and paste it below.",
      "",
      "Only you will be able to control the bot.",
    ].join("\n"),
    "Step 1 of 2 · Create your Telegram bot",
  );
  if (!existingToken && !(await offerLink("@BotFather", "https://t.me/BotFather"))) return false;

  let botUsername: string | undefined;
  while (true) {
    const token = await password({
      message: existingToken ? `Bot token ${theme.dim("(enter to keep current)")}` : "Paste your bot token",
      mask: "•",
      validate: (v) => {
        const value = v?.trim();
        if (!value) return existingToken ? undefined : "A bot token is required";
        return /^\d+:[\w-]{20,}$/.test(value) ? undefined : "That doesn't look like a bot token (123456:ABC…)";
      },
    });
    if (isCancel(token)) return false;
    const finalToken = token.trim() || existingToken!;

    const s = spinner();
    s.start("Checking the token with Telegram…");
    const check = await checkTelegramToken(finalToken);
    if (check.error) {
      s.stop(theme.warn(`Telegram rejected it: ${check.error}`));
      const retry = await confirm({ message: "Try another token?", initialValue: true });
      if (isCancel(retry)) return false;
      if (retry) continue;
      return true; // skip Telegram, keep everything else
    }
    s.stop(theme.ok(`Token works for @${check.username ?? "your bot"}.`));
    botUsername = check.username;
    updates.TELEGRAM_BOT_TOKEN = finalToken;
    break;
  }

  note(
    [
      `1. Open your bot${botUsername ? ` @${botUsername}` : ""} in Telegram.`,
      "2. Tap Start (or send /start).",
      "",
      "fuc-code will detect your chat ID automatically,",
      "so only your account can control the bot.",
    ].join("\n"),
    "Step 2 of 2 · Link your Telegram account",
  );
  if (botUsername && !(await offerLink(`@${botUsername}`, `https://t.me/${botUsername}`))) return false;

  const s = spinner();
  s.start("Waiting for your /start message (up to 2 minutes)…");
  const detected = await waitForChatId(updates.TELEGRAM_BOT_TOKEN!);
  if (detected) {
    s.stop(theme.ok(`Linked to your Telegram account (chat ID ${detected}).`));
    updates.TELEGRAM_OWNER_ID = detected;
    return true;
  }
  s.stop(theme.warn("Didn't see a message. You can type your chat ID instead."));
  log.info(`Get it from ${chalk.underline("https://t.me/userinfobot")} (send it any message).`);

  const owner = await text({
    message: "Your numeric Telegram chat ID",
    initialValue: existingOwner ?? "",
    validate: (v) => (/^-?\d+$/.test(v?.trim() ?? "") ? undefined : "Numbers only, from @userinfobot"),
  });
  if (isCancel(owner)) return false;
  updates.TELEGRAM_OWNER_ID = owner.trim();
  return true;
}

/** Optional Firecrawl key for web research. Returns false if the user cancelled. */
async function setupFirecrawl(updates: Record<string, string>): Promise<boolean> {
  const existing = process.env.FIRECRAWL_API_KEY?.trim();
  note(
    [
      "1. Sign up at firecrawl.dev (there's a free plan).",
      "2. Open the API Keys page.",
      "3. Copy your key (it starts with fc-) and paste it below.",
    ].join("\n"),
    "Web search · Firecrawl key",
  );
  if (!existing && !(await offerLink("the Firecrawl API Keys page", "https://www.firecrawl.dev/app/api-keys"))) return false;
  const key = await password({
    message: existing ? `Firecrawl API key ${theme.dim("(enter to keep current)")}` : "Paste your Firecrawl API key",
    mask: "•",
    validate: (v) => (!v?.trim() && !existing ? "A key is required" : undefined),
  });
  if (isCancel(key)) return false;
  updates.FIRECRAWL_API_KEY = key.trim() || existing!;
  return true;
}

/** Ask which optional integrations to configure. Returns false if the user cancelled. */
async function setupExtras(updates: Record<string, string>): Promise<boolean> {
  const has = (k: string) => Boolean(process.env[k]?.trim());
  const picked = await multiselect<string>({
    message: `Optional extras ${theme.dim("(space to select, enter to continue)")}`,
    required: false,
    options: [
      { value: "telegram", label: "Telegram bot", hint: has("TELEGRAM_BOT_TOKEN") ? "configured" : "control fuc-code from your phone" },
      { value: "firecrawl", label: "Web search (Firecrawl)", hint: has("FIRECRAWL_API_KEY") ? "configured" : "lets the agent research online" },
    ],
  });
  if (isCancel(picked)) return false;
  if (picked.includes("telegram") && !(await setupTelegram(updates))) return false;
  if (picked.includes("firecrawl") && !(await setupFirecrawl(updates))) return false;
  return true;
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
    if (info.keySteps) note(info.keySteps.join("\n"), `Get your ${info.label} API key`);
    if (info.signupUrl) {
      if (existing) log.info(`Keys page: ${chalk.underline(info.signupUrl)}`);
      else if (!(await offerLink(`the ${info.label} keys page`, info.signupUrl))) {
        outro(chalk.dim("Setup cancelled."));
        return false;
      }
    }

    while (true) {
      const key = await password({
        message: existing ? `${info.label} API key ${theme.dim("(enter to keep current)")}` : `Paste your ${info.label} API key`,
        mask: "•",
        validate: (v) => (!v?.trim() && !existing ? "An API key is required" : undefined),
      });
      if (isCancel(key)) {
        outro(chalk.dim("Setup cancelled."));
        return false;
      }
      const finalKey = key.trim() || existing!;
      // Make the key visible to the model-list request.
      process.env[info.keyEnv] = finalKey;
      updates[info.keyEnv] = finalKey;
      // No cheap check for this provider: the test call at the end verifies it.
      if (!info.keyCheckUrl) break;

      const s = spinner();
      s.start(`Checking your ${info.label} key…`);
      const verdict = await checkApiKey(info.keyCheckUrl, finalKey);
      if (verdict === "ok") {
        s.stop(theme.ok(`Key accepted by ${info.label}.`));
        break;
      }
      if (verdict === "unknown") {
        // Network trouble, not a bad key: carry on and let the test call decide.
        s.stop(theme.dim("Couldn't check the key right now. It will be tested at the end."));
        break;
      }
      s.stop(theme.warn(`${info.label} rejected this key. Check you copied all of it.`));
      const retry = await confirm({ message: "Paste a different key?", initialValue: true });
      if (isCancel(retry)) {
        outro(chalk.dim("Setup cancelled."));
        return false;
      }
      if (!retry) break;
    }
  } else {
    note(
      [
        "Run a model on your own computer. Any one of these works:",
        "",
        "• Ollama:     install from ollama.com, then run",
        "              ollama pull qwen2.5-coder",
        "              URL: http://127.0.0.1:11434/v1",
        "• llama.cpp / llamafile:  start the server,",
        "              URL: http://127.0.0.1:8080/v1",
        "",
        "Keep it running while you use fuc-code.",
      ].join("\n"),
      "Local model",
    );
    const url = await text({
      message: "Local server URL (OpenAI-compatible)",
      initialValue: process.env.LOCAL_MODEL_BASE_URL || "http://127.0.0.1:8080/v1",
      placeholder: "Ollama: http://127.0.0.1:11434/v1",
    });
    if (isCancel(url)) return false;
    updates.LOCAL_MODEL_BASE_URL = url.trim();
  }

  const model = await pickModel(provider);
  if (model === undefined) return false;
  updates[info.modelEnv] = model;

  const allowShell = await confirm({
    message: "Let the agent propose shell commands? (each one still needs your OK)",
    initialValue: process.env.FUC_ALLOW_SHELL === "1",
  });
  if (isCancel(allowShell)) return false;
  updates.FUC_ALLOW_SHELL = allowShell ? "1" : "0";

  if (!(await setupExtras(updates))) {
    outro(chalk.dim("Setup cancelled. Nothing was saved."));
    return false;
  }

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
