import chalk from "chalk";

export const theme = {
  brand: chalk.hex("#ac9cc1"),
  brandBold: chalk.hex("#ac9cc1").bold,
  accent: chalk.hex("#7dd3fc"),
  ok: chalk.hex("#86efac"),
  warn: chalk.hex("#fcd34d"),
  err: chalk.hex("#fca5a5"),
  dim: chalk.dim,
  mode: {
    agent: chalk.bgHex("#7dd3fc").black.bold,
    plan: chalk.bgHex("#c4b5fd").black.bold,
    ask: chalk.bgHex("#86efac").black.bold,
  } as Record<string, (s: string) => string>,
};

const TOOL_VERBS: Record<string, string> = {
  read_file: "Read",
  create_file: "Create",
  edit_file: "Edit",
  modify_file: "Rewrite",
  delete_file: "Delete",
  create_folder: "Mkdir",
  list_files: "List",
  search_files: "Search",
  analyze_codebase: "Analyze",
  execute_shell: "Queue $",
  execute_shell_autonomous: "Run $",
  list_skills: "Skills",
  read_skill: "Skill",
  web_search: "Web",
  web_crawl: "Crawl",
  fetch_url: "Fetch",
};

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max - 1) + "…" : oneLine;
}

/** One compact line per tool call, e.g. "  ⏺ Edit  src/app.ts  (+1.2 KB)". */
export function formatToolCall(toolName: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const verb = TOOL_VERBS[toolName] ?? toolName;
  let target: string;
  if (typeof i.command === "string") target = i.command;
  else if (typeof i.path === "string") target = i.path;
  else if (typeof i.root === "string") target = `${i.root} ${i.pattern ?? ""}`;
  else if (typeof i.pattern === "string") target = i.pattern;
  else if (typeof i.content_contains === "string") target = `"${i.content_contains}"`;
  else if (typeof i.query === "string") target = i.query;
  else if (typeof i.url === "string") target = i.url;
  else {
    // Show values, not JSON syntax: {"a":"x","b":2} -> "x 2"
    const values = Object.values(i).filter((v) => v !== null && v !== undefined && v !== "");
    target = values.length ? values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ") : ".";
  }

  const width = Math.max(30, (process.stdout.columns || 80) - 24);
  let extra = "";
  if (typeof i.content === "string") {
    const lines = i.content.split("\n").length;
    extra = theme.dim(`  ${lines} line${lines === 1 ? "" : "s"}`);
  } else if (typeof i.old_text === "string" && typeof i.new_text === "string") {
    extra = theme.dim(`  -${i.old_text.split("\n").length} +${i.new_text.split("\n").length} lines`);
  } else if (typeof i.offset === "number") {
    extra = theme.dim(`  from line ${i.offset}`);
  }
  const mutating = /create|modify|edit|delete|folder|execute_shell$/.test(toolName);
  const dot = mutating ? theme.warn("⏺") : theme.accent("⏺");
  return `  ${dot} ${chalk.bold(verb.padEnd(8))}${theme.dim(truncate(target, width))}${extra}`;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Normalise AI SDK usage objects across versions. */
export function readUsage(raw: unknown): Usage {
  const u = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    inputTokens: num(u.inputTokens ?? u.promptTokens),
    outputTokens: num(u.outputTokens ?? u.completionTokens),
  };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export function usageLine(usage: Usage, ms: number): string {
  return theme.dim(
    `  ↑ ${formatTokens(usage.inputTokens)} in · ↓ ${formatTokens(usage.outputTokens)} out · ${formatDuration(ms)}`,
  );
}

/** Colour a unified diff for the terminal. */
export function colorDiff(patch: string): string {
  return patch
    .split("\n")
    .filter((l) => !l.startsWith("===") && !l.startsWith("Index:"))
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---")) return chalk.bold(line);
      if (line.startsWith("@@")) return theme.accent(line);
      if (line.startsWith("+")) return chalk.green(line);
      if (line.startsWith("-")) return chalk.red(line);
      return theme.dim(line);
    })
    .join("\n");
}

export function diffStats(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

export function rule(label = ""): string {
  const width = Math.min(process.stdout.columns || 80, 100) - 4;
  const text = label ? ` ${label} ` : "";
  return theme.dim("  " + text + "─".repeat(Math.max(0, width - text.length)));
}

function inlineMarkdown(line: string): string {
  return line
    .replace(/`([^`]+)`/g, (_, code: string) => theme.accent(code))
    .replace(/\*\*([^*]+)\*\*/g, (_, bold: string) => chalk.bold(bold))
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, (_, pre: string, em: string) => pre + chalk.italic(em))
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, (_, text: string, url: string) => `${text} ${theme.dim(`(${url})`)}`);
}

/**
 * Streams assistant markdown to the terminal one completed line at a time, so
 * replies stay live but headings, lists, code and emphasis are formatted.
 */
export function createMarkdownStream(write: (s: string) => void) {
  let buffer = "";
  let inFence = false;

  const renderLine = (line: string): string => {
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      inFence = !inFence;
      return inFence ? theme.dim(`  ┌─ ${fence[1] || "code"}`) : theme.dim("  └─");
    }
    if (inFence) return theme.dim("  │ ") + chalk.hex("#e2e8f0")(line);
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) return theme.brandBold(inlineMarkdown(heading[2]!));
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) return `${bullet[1]}${theme.brand("•")} ${inlineMarkdown(bullet[2]!)}`;
    const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (numbered) return `${numbered[1]}${theme.brand(numbered[2] + ".")} ${inlineMarkdown(numbered[3]!)}`;
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) return rule();
    if (/^\s*>\s?/.test(line)) return theme.dim("│ ") + chalk.italic(inlineMarkdown(line.replace(/^\s*>\s?/, "")));
    return inlineMarkdown(line);
  };

  return {
    push(text: string): void {
      buffer += text;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        write(renderLine(buffer.slice(0, nl).replace(/\r$/, "")) + "\n");
        buffer = buffer.slice(nl + 1);
      }
    },
    /** Flush a trailing partial line. Returns true if anything was written. */
    end(): boolean {
      if (!buffer) return false;
      write(renderLine(buffer) + "\n");
      buffer = "";
      return true;
    },
  };
}
