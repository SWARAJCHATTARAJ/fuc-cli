export type AIProvider = "opencode" | "openrouter" | "groq" | "local" | "nvidia" | "zhipu";

export interface ProviderInfo {
  id: AIProvider;
  label: string;
  hint: string;
  keyEnv?: string;
  modelEnv: string;
  defaultModel: string;
  signupUrl?: string;
  /** Step-by-step instructions the setup wizard shows for getting a key. */
  keySteps?: string[];
  /** URL that answers 401/403 for a bad key, so setup can check it right away. */
  keyCheckUrl?: string;
  /** OpenAI-compatible base URL (used for the generic client and the live model list). */
  baseURL?: string;
}

export const PROVIDERS: Record<AIProvider, ProviderInfo> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    hint: "recommended · free key, free models",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: "OPENROUTER_DEFAULT_MODEL",
    defaultModel: "openrouter/free",
    signupUrl: "https://openrouter.ai/keys",
    keySteps: [
      "1. Sign in at openrouter.ai (Google or GitHub works).",
      "2. On the Keys page, click Create Key.",
      "3. Copy the key (it starts with sk-or-) and paste it below.",
      "",
      "No credit card needed: fuc-code uses OpenRouter's free models.",
    ],
    baseURL: "https://openrouter.ai/api/v1",
    // The model list is public, so check the key itself.
    keyCheckUrl: "https://openrouter.ai/api/v1/key",
  },
  groq: {
    id: "groq",
    label: "Groq",
    hint: "very fast free tier (tight rate limits)",
    keyEnv: "GROQ_API_KEY",
    modelEnv: "GROQ_DEFAULT_MODEL",
    defaultModel: "openai/gpt-oss-120b",
    signupUrl: "https://console.groq.com/keys",
    keySteps: [
      "1. Sign in at console.groq.com.",
      "2. On the API Keys page, click Create API Key.",
      "3. Copy the key (it starts with gsk_) and paste it below.",
      "   Groq shows it only once.",
      "",
      "Free tier: very fast, but with daily limits.",
    ],
    baseURL: "https://api.groq.com/openai/v1",
    keyCheckUrl: "https://api.groq.com/openai/v1/models",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Zen",
    hint: "curated coding models (paid credits)",
    keyEnv: "OPENCODE_API_KEY",
    modelEnv: "OPENCODE_DEFAULT_MODEL",
    defaultModel: "big-pickle",
    signupUrl: "https://opencode.ai/auth",
    keySteps: [
      "1. Sign in at opencode.ai.",
      "2. Add credits, then create an API key in the Zen dashboard.",
      "3. Copy the key and paste it below.",
      "",
      "Zen's free models only work inside the OpenCode app,",
      "so fuc-code needs a paid Zen model.",
    ],
    baseURL: "https://opencode.ai/zen/v1",
    keyCheckUrl: "https://opencode.ai/zen/v1/models",
  },
  nvidia: {
    id: "nvidia",
    label: "NVIDIA NIM",
    hint: "hosted open models",
    keyEnv: "NVIDIA_API_KEY",
    modelEnv: "NVIDIA_DEFAULT_MODEL",
    defaultModel: "meta/llama-3.1-70b-instruct",
    signupUrl: "https://build.nvidia.com",
    keySteps: [
      "1. Sign in at build.nvidia.com.",
      "2. Open any model and click Get API Key.",
      "3. Copy the key (it starts with nvapi-) and paste it below.",
    ],
    baseURL: "https://integrate.api.nvidia.com/v1",
  },
  zhipu: {
    id: "zhipu",
    label: "Zhipu (GLM)",
    hint: "GLM models",
    keyEnv: "ZHIPU_API_KEY",
    modelEnv: "ZHIPU_DEFAULT_MODEL",
    defaultModel: "glm-4",
    signupUrl: "https://open.bigmodel.cn",
    keySteps: [
      "1. Sign in at open.bigmodel.cn.",
      "2. Open the API Keys page and create a key.",
      "3. Copy the key and paste it below.",
    ],
  },
  local: {
    id: "local",
    label: "Local (llama.cpp / llamafile / Ollama)",
    hint: "offline, private, no limits",
    modelEnv: "LOCAL_MODEL_NAME",
    defaultModel: "local-model",
  },
};

export function providerLabel(id: AIProvider | undefined): string {
  return id ? PROVIDERS[id].label : "AI provider";
}

/** True when the selected provider has the credentials it needs. */
export function isProviderReady(id: AIProvider): boolean {
  const key = PROVIDERS[id].keyEnv;
  return !key || Boolean(process.env[key]?.trim());
}

export interface RemoteModel {
  id: string;
  free: boolean;
}

/** Fetch the provider's live model list (OpenAI-compatible /models). */
export async function listRemoteModels(id: AIProvider): Promise<RemoteModel[]> {
  const info = PROVIDERS[id];
  const base = id === "local" ? process.env.LOCAL_MODEL_BASE_URL || "http://127.0.0.1:8080/v1" : info.baseURL;
  if (!base) return [];
  const key = info.keyEnv ? process.env[info.keyEnv]?.trim() : undefined;
  const res = await fetch(`${base.replace(/\/$/, "")}/models`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { id: string; pricing?: { prompt?: string } }[] };
  return (body.data ?? [])
    .filter((m) => !/whisper|tts|orpheus|guard|embed|rerank|safeguard|transcribe|image|video|voice|kokoro|veo|seedance|seedream|sonic|voyage|bge|live-|banana|omni/i.test(m.id))
    .map((m) => ({
      id: m.id,
      free: /(^|-)free$|:free$|big-pickle/i.test(m.id) || m.pricing?.prompt === "0",
    }))
    .sort((a, b) => Number(b.free) - Number(a.free) || a.id.localeCompare(b.id));
}
