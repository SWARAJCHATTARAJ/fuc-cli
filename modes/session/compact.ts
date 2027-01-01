import type { ModelMessage } from "ai";

/**
 * Long sessions: instead of silently dropping old messages, replace them with
 * a summary written by the model, and keep the most recent exchanges as-is.
 */

/** Roughly 4 characters per token. Compact well before free-tier limits bite. */
export const AUTO_COMPACT_CHARS = 60_000;
export const AUTO_COMPACT_MESSAGES = 40;
/** Recent messages kept verbatim after compaction. */
const KEEP_RECENT = 6;

export const SUMMARY_PREFIX = "[Summary of the earlier conversation]";

export function historySize(messages: ModelMessage[]): number {
  return JSON.stringify(messages).length;
}

export function needsCompaction(messages: ModelMessage[]): boolean {
  return messages.length > AUTO_COMPACT_MESSAGES || historySize(messages) > AUTO_COMPACT_CHARS;
}

function partText(part: unknown): string {
  const p = part as { type?: string; text?: string; toolName?: string; input?: unknown; output?: unknown };
  switch (p.type) {
    case "text":
      return p.text ?? "";
    case "tool-call": {
      const input = p.input as { path?: string; command?: string; query?: string; url?: string } | undefined;
      const target = input?.path ?? input?.command ?? input?.query ?? input?.url ?? "";
      return `(used ${p.toolName}${target ? ` on ${target}` : ""})`;
    }
    case "tool-result": {
      // AI SDK tool outputs look like { type: "text" | "json" | "error-text", value }.
      const o = p.output as { value?: unknown } | string | undefined;
      const value = typeof o === "object" && o !== null && "value" in o ? o.value : o;
      const out = typeof value === "string" ? value : JSON.stringify(value ?? "");
      return `(result: ${out.slice(0, 300)}${out.length > 300 ? "…" : ""})`;
    }
    default:
      return "";
  }
}

/** Plain-text transcript for the summariser, with tool output shortened. */
export function transcriptOf(messages: ModelMessage[]): string {
  return messages
    .map((m) => {
      const body = typeof m.content === "string" ? m.content : (m.content as unknown[]).map(partText).filter(Boolean).join("\n");
      return body.trim() ? `${m.role.toUpperCase()}: ${body.trim()}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Index where the verbatim tail starts: always at a user message, so tool calls keep their results. */
export function splitPoint(messages: ModelMessage[], keep = KEEP_RECENT): number {
  let start = Math.max(0, messages.length - keep);
  while (start > 0 && messages[start]!.role !== "user") start--;
  return start;
}

export const SUMMARY_INSTRUCTIONS = [
  "Summarise this conversation between a user and a coding agent so the agent can continue the work without the full history.",
  "Include: the user's goals and preferences; decisions made; files created or changed and what changed; commands run and their outcome; what is done; what is still open or was asked for next.",
  "Keep file paths, names and exact values. Leave out pleasantries and anything already superseded.",
  "Write compact bullet points, at most about 400 words.",
].join("\n");

/**
 * Replace everything before the recent tail with one summary message.
 * Returns the original messages when there is too little to compact.
 */
export async function compactMessages(
  messages: ModelMessage[],
  summarise: (transcript: string) => Promise<string>,
): Promise<{ messages: ModelMessage[]; compacted: number }> {
  const cut = splitPoint(messages);
  if (cut < 2) return { messages, compacted: 0 };

  const summary = (await summarise(transcriptOf(messages.slice(0, cut)))).trim();
  if (!summary) return { messages, compacted: 0 };

  return {
    messages: [
      { role: "user", content: `${SUMMARY_PREFIX}\n${summary}` },
      { role: "assistant", content: "Understood. I'll continue from that summary." },
      ...messages.slice(cut),
    ],
    compacted: cut,
  };
}
