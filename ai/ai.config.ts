import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { wrapLanguageModel } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { PROVIDERS, type AIProvider } from "./providers.ts";

export type { AIProvider } from "./providers.ts";

type FallbackListener = (info: { from: string; to: string; error: unknown }) => void;
const fallbackListeners = new Set<FallbackListener>();

/** Subscribe to cloud -> local failovers so the UI can tell the user. */
export function onModelFallback(fn: FallbackListener): () => void {
  fallbackListeners.add(fn);
  return () => fallbackListeners.delete(fn);
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | undefined)?.name === "AbortError";
}

/**
 * Only fail over for transient problems (rate limits, outages, network).
 * A bad key or retired model would fail the same way every time, and hiding
 * it behind a slow local model just confuses the user.
 */
function isToolCallGlitch(error: unknown): boolean {
  const record = (error ?? {}) as { message?: unknown; responseBody?: unknown };
  const text = `${String(record.message ?? "")} ${typeof record.responseBody === "string" ? record.responseBody : ""}`;
  return /tool_use_failed|tool call validation failed|failed to call a function|failed_generation|parsing failed|parse tool call/i.test(text);
}

function isTransient(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | undefined)?.statusCode;
  if (typeof status !== "number") return true;
  return status === 408 || status === 429 || status >= 500;
}

export function fallback(models: LanguageModelV4[]): LanguageModelV4 {
  const primary = models[0]!;
  if (process.env.FUC_LOCAL_FALLBACK === "0") models = [primary];

  const run = async <T>(call: (m: LanguageModelV4) => PromiseLike<T>): Promise<T> => {
    let firstError: unknown;
    for (const [i, model] of models.entries()) {
      try {
        let result: T;
        // Server-side tool-argument validation (Groq) fails on sampling noise;
        // another attempt usually produces valid arguments.
        for (let attempt = 1; ; attempt++) {
          try {
            result = await call(model);
            break;
          } catch (error) {
            if (!isToolCallGlitch(error) || attempt >= 3) throw error;
          }
        }
        // Only announce a failover once the fallback has actually answered.
        if (i > 0) {
          for (const fn of fallbackListeners) fn({ from: primary.modelId, to: model.modelId, error: firstError });
        }
        return result;
      } catch (error) {
        if (isAbort(error)) throw error;
        firstError ??= error;
        if (!isTransient(error)) break;
      }
    }
    // Surface the primary provider's error: it explains *why* we failed
    // (rate limit, bad key), whereas the fallback's error usually doesn't.
    throw firstError;
  };

  return new Proxy(primary, {
    get(target, prop, receiver) {
      if (prop === "doGenerate") {
        return (options: Parameters<LanguageModelV4["doGenerate"]>[0]) =>
          run((m) => m.doGenerate(options as any));
      }
      if (prop === "doStream") {
        return (options: Parameters<LanguageModelV4["doStream"]>[0]) =>
          run((m) => m.doStream(options as any));
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as LanguageModelV4;
}

const FREE_MODELS_ROUTER = "openrouter/free";

export function parseAIProvider(value = process.env.AI_PROVIDER): AIProvider | undefined {
  const provider = value?.trim().toLowerCase();
  if (!provider) return "openrouter";
  return provider in PROVIDERS ? (provider as AIProvider) : undefined;
}

export function getAIProvider(): AIProvider {
  const provider = parseAIProvider();
  if (!provider) {
    throw new Error(
      `AI_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(", ")}. Run \`fuc-code setup\` to fix it.`,
    );
  }
  return provider;
}

export function getConfiguredModel(provider: AIProvider): string {
  const info = PROVIDERS[provider];
  return process.env[info.modelEnv]?.trim() || info.defaultModel;
}

export function getModelValidationError(
  provider: AIProvider,
  modelId: string,
): string | undefined {
  if (
    provider === "openrouter" &&
    modelId !== FREE_MODELS_ROUTER &&
    !modelId.endsWith(":free")
  ) {
    return "OPENROUTER_DEFAULT_MODEL must be 'openrouter/free' or a model ending in ':free'.";
  }

  return undefined;
}

import { spawn } from "child_process";
import { existsSync } from "fs";

let isStartingServer = false;

async function ensureLocalServerRunning(): Promise<void> {
  const baseURL = process.env.LOCAL_MODEL_BASE_URL?.trim() || "http://127.0.0.1:8080/v1";
  
  try {
    const res = await fetch(`${baseURL}/models`);
    if (res.ok) return;
  } catch (e) {
    // not running
  }

  if (isStartingServer) {
     for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 1000));
        try {
           if ((await fetch(`${baseURL}/models`)).ok) return;
        } catch (e) {}
     }
     throw new Error("Local AI server failed to start.");
  }

  isStartingServer = true;
  
  // Auto-start only when the user told us where their server and model are.
  const exePath = process.env.LOCAL_SERVER_EXE?.trim();
  const modelPath = process.env.LOCAL_MODEL_FILE?.trim();

  if (!exePath || !modelPath || !existsSync(exePath) || !existsSync(modelPath)) {
    isStartingServer = false;
    throw new Error(
      `No local model server is running at ${baseURL}. Start one (llama-server, llamafile, Ollama) or set LOCAL_SERVER_EXE and LOCAL_MODEL_FILE so fuc-code can start it for you.`,
    );
  }

  process.stderr.write(`\n  Starting local model server (${modelPath})…\n`);
  
  const child = spawn(exePath, [
    "-m", modelPath,
    "--port", "8080"
  ], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();

  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      if ((await fetch(`${baseURL}/models`)).ok) {
        process.stderr.write("  Local model server is ready.\n");
        isStartingServer = false;
        return;
      }
    } catch (e) {}
  }
  
  isStartingServer = false;
  throw new Error("Local AI server failed to start within 30 seconds.");
}

import { simulateStreamingMiddleware } from "ai";

function getLocalModel(): LanguageModelV4 {
  const baseURL = process.env.LOCAL_MODEL_BASE_URL?.trim() || "http://127.0.0.1:8080/v1";
  const apiKey = process.env.LOCAL_MODEL_API_KEY?.trim() || "not-needed";
  const modelId = getConfiguredModel("local");

  const provider = createOpenAICompatible({
    name: "local",
    apiKey,
    baseURL,
    includeUsage: true,
  });
  
  const baseModel = provider(modelId);

  const localToolFixMiddleware = {
    wrapGenerate: async ({ doGenerate, params }: any) => {
      const res = await doGenerate();
      if (res.content && Array.isArray(res.content)) {
        for (let i = 0; i < res.content.length; i++) {
          const part = res.content[i];
          if (part.type === "text" && part.text) {
            // Find all JSON blocks with name and arguments
            const regex = /\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"arguments"\s*:\s*\{[\s\S]*?\}\s*\}/g;
            const matches = [...part.text.matchAll(regex)];
            
            if (matches.length > 0) {
              let textLeft = part.text;
              const newParts: any[] = [];
              let lastIndex = 0;

              for (const match of matches) {
                try {
                  // Auto-repair hallucinated Python triple quotes (""") inside JSON
                  let rawJson = match[0].replace(/:\s*"""([\s\S]*?)"""/g, (m: string, p1: string) => {
                      let escaped = p1.replace(/(?<!\\)"/g, '\\"');
                      escaped = escaped.replace(/\n/g, '\\n');
                      escaped = escaped.replace(/\r/g, ''); 
                      return ': "' + escaped + '"';
                  });
                  // Auto-repair single quotes to double quotes for keys/values if the model hallucinated Python dicts
                  rawJson = rawJson.replace(/'([^']+)'\s*:/g, '"$1":');

                  const parsed = JSON.parse(rawJson);
                  if (parsed.name && parsed.arguments) {
                    
                    // Qwen 2.5 often over-escapes newlines in JSON strings, resulting in literal "\n" text
                    // instead of actual newline characters. We must recursively unescape them.
                    const unescapeLiteralNewlines = (val: any): any => {
                      if (typeof val === 'string') {
                        return val.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"');
                      } else if (Array.isArray(val)) {
                        return val.map(unescapeLiteralNewlines);
                      } else if (val !== null && typeof val === 'object') {
                        const newObj: any = {};
                        for (const k in val) {
                          newObj[k] = unescapeLiteralNewlines(val[k]);
                        }
                        return newObj;
                      }
                      return val;
                    };
                    
                    parsed.arguments = unescapeLiteralNewlines(parsed.arguments);

                    // Extract any text before this tool call
                    const beforeText = part.text.substring(lastIndex, match.index).replace(/```json\s*$/, "").trim();
                    if (beforeText) {
                      newParts.push({ type: "text", text: beforeText });
                    }
                    
                    const stringifiedArgs = typeof parsed.arguments === 'string' ? parsed.arguments : JSON.stringify(parsed.arguments);
                    newParts.push({
                      type: "tool-call",
                      toolCallType: "function",
                      toolCallId: `call_${Math.random().toString(36).substring(2, 9)}`,
                      toolName: parsed.name,
                      args: stringifiedArgs,
                      input: stringifiedArgs,
                    });
                    
                    lastIndex = match.index! + match[0].length;
                  }
                } catch (e) {
                  // Ignore parse errors for this specific match
                }
              }
              
              if (newParts.length > 0) {
                if (res.finishReason && res.finishReason.raw === "stop") {
                  res.finishReason = { unified: "tool-calls", raw: "tool-calls" };
                }
                
                // Add any remaining text
                const afterText = part.text.substring(lastIndex).replace(/^```/, "").trim();
                if (afterText) {
                  newParts.push({ type: "text", text: afterText });
                }
                
                // Replace the original text part with our new sequence of parts
                res.content.splice(i, 1, ...newParts);
                i += newParts.length - 1; // Advance iterator past the new parts
              }
            }
          }
        }
      }
      return res;
    }
  };

  const internalModel = wrapLanguageModel({
    model: baseModel,
    middleware: [simulateStreamingMiddleware(), localToolFixMiddleware],
  });

  return new Proxy(internalModel, {
    get(target, prop, receiver) {
      if (prop === 'doGenerate') {
        return async (options: Parameters<LanguageModelV4['doGenerate']>[0]) => {
          await ensureLocalServerRunning();
          // Force a high token limit so long tool calls (like create_file) don't get cut off midway
          const newOptions = { ...options, maxOutputTokens: options.maxOutputTokens || 4096 };
          return internalModel.doGenerate(newOptions as any);
        };
      }
      if (prop === 'doStream') {
        return async (options: Parameters<LanguageModelV4['doStream']>[0]) => {
          await ensureLocalServerRunning();
          const newOptions = { ...options, maxOutputTokens: options.maxOutputTokens || 4096 };
          return internalModel.doStream(newOptions as any);
        };
      }
      return Reflect.get(target, prop, receiver);
    }
  }) as LanguageModelV4;
}

export function getAgentModel() {
  const providerName = getAIProvider();
  const modelId = getConfiguredModel(providerName);

  if (providerName === "local") {
    return getLocalModel();
  }

  if (providerName === "opencode") {
    const info = PROVIDERS.opencode;
    const apiKey = process.env[info.keyEnv!]?.trim();
    if (!apiKey) throw new Error(`${info.keyEnv} is not set. Run \`fuc-code setup\`.`);
    const provider = createOpenAICompatible({
      name: "opencode",
      apiKey,
      baseURL: process.env.OPENCODE_BASE_URL?.trim() || info.baseURL!,
      includeUsage: true,
    });
    return fallback([provider(modelId), getLocalModel()]);
  }

  if (providerName === "nvidia") {
    const apiKey = process.env.NVIDIA_API_KEY?.trim();
    if (!apiKey) throw new Error("NVIDIA_API_KEY is not set. Run `fuc-code setup`.");

    const provider = createOpenAICompatible({
      name: "nvidia",
      apiKey,
      baseURL: "https://integrate.api.nvidia.com/v1",
      includeUsage: true,
    });
    
    // NVIDIA default to Llama 3.1 70B if none specified
    const nvidiaModel = provider(modelId);
    return fallback([nvidiaModel, getLocalModel()]);
  }

  if (providerName === "zhipu") {
    const apiKey = process.env.ZHIPU_API_KEY?.trim();
    if (!apiKey) throw new Error("ZHIPU_API_KEY is not set. Run `fuc-code setup`.");

    const provider = createOpenAICompatible({
      name: "zhipu",
      apiKey,
      baseURL: "https://open.bigmodel.cn/api/paas/v4/",
      includeUsage: true,
    });
    
    const zhipuModel = provider(modelId);
    return fallback([zhipuModel, getLocalModel()]);
  }

  if (providerName === "groq") {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) throw new Error("GROQ_API_KEY is not set. Run `fuc-code setup`.");

    const provider = createOpenAICompatible({
      name: "groq",
      apiKey,
      baseURL: "https://api.groq.com/openai/v1",
      includeUsage: true,
    });
    
    const groqModel = wrapLanguageModel({
      model: provider(modelId),
      middleware: {
        transformParams: async ({ params }) => ({
          ...params,
          prompt: params.prompt.map((message) => {
            if (message.role !== "assistant") return message;

            return {
              ...message,
              content: message.content.filter((part) => part.type !== "reasoning"),
            };
          }),
        }),
      },
    });

    // Groq reports tool-call parse failures mid-stream, after the request has
    // "succeeded", where they can't be retried. Non-streamed calls surface them
    // as ordinary errors that fallback() retries. Groq is fast enough that
    // simulated streaming costs little.
    const groqNonStreaming = wrapLanguageModel({
      model: groqModel,
      middleware: simulateStreamingMiddleware(),
    });

    return fallback([groqNonStreaming, getLocalModel()]);
  }

  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set. Run `fuc-code setup`.");

  const modelError = getModelValidationError(providerName, modelId);
  if (modelError) throw new Error(modelError);

  const provider = createOpenRouter({ apiKey });
  const openRouterModel = provider(modelId);
  
  return fallback([openRouterModel, getLocalModel()]);
}

export const SHARED_SYSTEM_PROMPT = `
# How to work

- Read the relevant files before changing them. Match their style, naming, imports, and error handling.
- Never invent APIs, imports, or dependencies; check the codebase first.
- Make the smallest change that fully solves the request. Don't refactor unrelated code.
- Write complete, working code: real error handling, no placeholders, TODOs, dead code, or needless comments.
- Keep existing type strictness; don't add \`any\` to make things compile.
- To change files you MUST call the tools (edit_file, create_file, modify_file, delete_file). Never just print code meant to be saved, and never claim you changed something you didn't.
- Change existing files with edit_file: copy old_text exactly from read_file (indentation included) with a few lines of context so it matches once. Several edit_file calls on one file are fine.
- modify_file rewrites a whole small file; it refuses large files. Use it only when most of a small file changes.
- Shell: use execute_shell_autonomous only for read-only commands (ls, git status, running tests); use execute_shell for anything that changes state (installs, git commits). Both may be disabled.
- If a detail is unspecified (like a file name), pick a sensible default and proceed instead of asking.
- If the task needs changes across many files, say so and outline the scope first.
- Finish with a brief summary of what changed and anything the user should run or check. State assumptions you made.
- Tool arguments must be valid JSON with double quotes; escape newlines as \\n.
`;
