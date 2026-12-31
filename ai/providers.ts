export type AIProvider = "opencode" | "openrouter" | "groq" | "local" | "nvidia" | "zhipu";

export interface ProviderInfo {
  id: AIProvider;
  label: string;
  hint: string;
  keyEnv?: string;
  modelEnv: string;
  defaultModel: string;
  signupUrl?: string;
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
    baseURL: "https://openrouter.ai/api/v1",
  },
  groq: {
    id: "groq",
    label: "Groq",
    hint: "very fast free tier (tight rate limits)",
    keyEnv: "GROQ_API_KEY",
    modelEnv: "GROQ_DEFAULT_MODEL",
    defaultModel: "openai/gpt-oss-120b",
    signupUrl: "https://console.groq.com/keys",
    baseURL: "https://api.groq.com/openai/v1",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Zen",
    hint: "curated coding models (paid credits)",
    keyEnv: "OPENCODE_API_KEY",
    modelEnv: "OPENCODE_DEFAULT_MODEL",
    defaultModel: "big-pickle",
    signupUrl: "https://opencode.ai/auth",
    baseURL: "https://opencode.ai/zen/v1",
  },
  nvidia: {
    id: "nvidia",
    label: "NVIDIA NIM",
    hint: "hosted open models",
    keyEnv: "NVIDIA_API_KEY",
    modelEnv: "NVIDIA_DEFAULT_MODEL",
    defaultModel: "meta/llama-3.1-70b-instruct",
    signupUrl: "https://build.nvidia.com",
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
