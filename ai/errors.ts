import { PROVIDERS, type AIProvider } from "./providers.ts";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function getHeader(headers: unknown, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;

  const record = asRecord(headers);
  const value = record?.[name] ?? record?.[name.toLowerCase()];
  return typeof value === "string" ? value : undefined;
}

function formatResetTime(value: string | undefined): string | undefined {
  if (!value) return undefined;

  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return value;

  const milliseconds = timestamp > 100_000_000_000 ? timestamp : timestamp * 1_000;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function providerLabel(): string {
  const id = (process.env.AI_PROVIDER?.trim().toLowerCase() || "openrouter") as AIProvider;
  return PROVIDERS[id]?.label ?? "AI provider";
}

export function getAIErrorMessage(error: unknown): string | undefined {
  const record = asRecord(error);
  if (!record) return undefined;

  // RetryError wraps the real cause; report that instead of "Failed after N attempts".
  if (record.lastError && record.lastError !== error) {
    const inner = getAIErrorMessage(record.lastError);
    if (inner) return inner;
  }

  const provider = providerLabel();
  
  if (record.name === "AI_APICallError") {
     const message = typeof record.message === "string" ? record.message : "";
     if (message.includes("ECONNREFUSED") || message.includes("Unable to connect") || message.includes("fetch failed")) {
         return `${provider} API is unreachable (Connection refused). Ensure the provider url is correct and the server is running.`;
     }
     if (message.includes("timeout") || message.includes("Timeout")) {
         return `${provider} API request timed out. Please try again.`;
     }
  }

  const rawMessage = `${typeof record.message === "string" ? record.message : ""} ${typeof record.responseBody === "string" ? record.responseBody : ""}`;
  if (/FreeUsageLimitError|FreeTierError|Free usage limit/i.test(rawMessage)) {
    return "OpenCode Zen's free models only work inside the OpenCode app. Pick a paid Zen model with /model (needs credits), or switch to a free provider with /provider (OpenRouter's :free models or Groq).";
  }

  if (typeof record.message === "string" && record.message.includes("Run `fuc-code setup`")) {
      return record.message;
  }

  if (typeof record.message === "string" && (record.message.includes("ECONNREFUSED") || record.message.includes("fetch failed"))) {
      return `${provider} API is unreachable (Connection refused). Ensure the server is running.`;
  }

  const statusCode = record.statusCode;
  if (typeof statusCode !== "number") return undefined;

  const message = typeof record.message === "string" ? record.message : "Request failed.";

  if (statusCode === 429) {
    const reset = formatResetTime(
      getHeader(record.responseHeaders, "x-ratelimit-reset") ??
        getHeader(record.responseHeaders, "x-ratelimit-reset-requests") ??
        getHeader(record.responseHeaders, "retry-after"),
    );
    const wait = message.match(/try again in (\d[\dhms.]*[hms])/i)?.[1];
    const scope = /per day|RPD|TPD/i.test(message) ? "daily" : /per minute|TPM|RPM/i.test(message) ? "per-minute" : "";
    const when = wait ? ` Try again in ${wait}` : reset ? ` Try again after ${reset}` : " Try again later";
    return `${provider} ${scope ? scope + " " : ""}rate limit reached.${when}, or switch with /model or /provider.`;
  }

  if ((statusCode === 400 || statusCode === 404) && /decommission|deprecat|not found|does not exist|no endpoints|invalid model/i.test(message)) {
    return `${provider} can't use this model: ${message.split(". ")[0]}. Pick another with /model or \`fuc-code setup\`.`;
  }

  if (statusCode === 401 || statusCode === 403) {
    return `${provider} rejected the API key. Run \`fuc-code setup\` (or /setup) to enter a new one.`;
  }

  if (/tool_use_failed|parse tool call|tool call validation|failed_generation|failed to call a function/i.test(rawMessage)) {
    return `The model sent a malformed tool call (a known hiccup with some free models). Try again, or switch to a more reliable model with /model.`;
  }

  if (statusCode === 413 || /context length|context_length|too many tokens|maximum context|request too large/i.test(rawMessage)) {
    return `The conversation is too long for this model. Run /compact to summarise it, or /clear to start fresh.`;
  }

  if (statusCode >= 500) {
    return `${provider} is having trouble right now (HTTP ${statusCode}). Try again in a minute, or switch with /provider.`;
  }

  const short = message.length > 160 ? message.slice(0, 157) + "…" : message;
  return `${provider} rejected the request (HTTP ${statusCode}): ${short}`;
}
