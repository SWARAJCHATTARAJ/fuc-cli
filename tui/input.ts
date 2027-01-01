import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import chalk from "chalk";
import { GLOBAL_DIR } from "../core/env.ts";

/**
 * The session's main input line: ↑/↓ history (kept across sessions), Tab
 * completion for /commands and @files, and multi-line messages (end a line
 * with \ to continue, or paste several lines at once).
 *
 * Built on node:readline rather than a prompt library because it handles
 * history, completion and Windows consoles reliably.
 */

const HISTORY_FILE = path.join(GLOBAL_DIR, "history");
const HISTORY_MAX = 500;
/** Lines arriving closer together than this are one paste, not several messages. */
const PASTE_WINDOW_MS = 30;

export const CANCELLED = Symbol("cancelled");

export interface InputOptions {
  /** Shown above the input line, e.g. the mode badge and folder. */
  header: string;
  /** Slash command names, without the slash. */
  commands: string[];
  /** Folder that @file completion is relative to. */
  root: string;
  /** For tests: streams to use instead of the terminal, and a separate history file. */
  io?: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; historyFile?: string };
}

const histories = new Map<string, string[]>();

function loadHistory(file = HISTORY_FILE): string[] {
  const cached = histories.get(file);
  if (cached) return cached;
  let history: string[];
  try {
    history = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.replace(/\\n/g, "\n"))
      .reverse()
      .slice(0, HISTORY_MAX);
  } catch {
    history = [];
  }
  histories.set(file, history);
  return history;
}

function remember(entry: string, file = HISTORY_FILE): void {
  const list = loadHistory(file);
  if (!entry.trim() || list[0] === entry) return;
  list.unshift(entry);
  list.length = Math.min(list.length, HISTORY_MAX);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Oldest first on disk; newlines escaped so each entry stays on one line.
    fs.writeFileSync(file, [...list].reverse().map((l) => l.replace(/\n/g, "\\n")).join("\n") + "\n", {
      mode: 0o600,
    });
  } catch {
    // History is a convenience; never fail the session over it.
  }
}

/** Tab completion: /commands at the start, @paths anywhere. */
export function completeInput(line: string, commands: string[], root: string): [string[], string] {
  if (/^\/\S*$/.test(line)) {
    const typed = line.slice(1).toLowerCase();
    const hits = commands.filter((c) => c.startsWith(typed)).map((c) => `/${c}`);
    return [hits.length ? hits : commands.map((c) => `/${c}`), line];
  }

  const at = line.match(/@([^\s@]*)$/);
  if (at) {
    const typed = at[1]!;
    const dirPart = typed.includes("/") ? typed.slice(0, typed.lastIndexOf("/") + 1) : "";
    const namePart = typed.slice(dirPart.length);
    let entries: fs.Dirent[] = [];
    try {
      const dir = path.resolve(root, dirPart || ".");
      if (dir === root || dir.startsWith(root + path.sep)) entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const hits = entries
      .filter((e) => e.name.startsWith(namePart) && !/^(node_modules|\.git)$/.test(e.name))
      .filter((e) => namePart.startsWith(".") || !e.name.startsWith("."))
      .slice(0, 50)
      .map((e) => `@${dirPart}${e.name}${e.isDirectory() ? "/" : ""}`);
    return [hits, `@${typed}`];
  }

  return [[], line];
}

/**
 * Read one message. Resolves to the text, CANCELLED for Ctrl+C, or null when
 * input ends (Ctrl+D / closed stdin).
 */
export function readInput(opts: InputOptions): Promise<string | typeof CANCELLED | null> {
  const input = opts.io?.input ?? process.stdin;
  const output = opts.io?.output ?? process.stdout;
  const historyFile = opts.io?.historyFile ?? HISTORY_FILE;
  output.write(`\n${opts.header}\n`);

  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input,
      output,
      terminal: true,
      history: [...loadHistory(historyFile)],
      historySize: HISTORY_MAX,
      removeHistoryDuplicates: true,
      completer: (line: string) => completeInput(line, opts.commands, opts.root),
      tabSize: 2,
    });

    const first = chalk.hex("#ac9cc1")("❯ ");
    const more = chalk.dim("· ");
    const lines: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const finish = (value: string | typeof CANCELLED | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      rl.close();
      if (typeof value === "string") remember(value, historyFile);
      resolve(value);
    };

    rl.on("line", (line) => {
      lines.push(line);
      if (timer) clearTimeout(timer);
      // Wait briefly: more lines this soon mean the user pasted a block.
      timer = setTimeout(() => {
        const last = lines[lines.length - 1]!;
        if (last.endsWith("\\")) {
          lines[lines.length - 1] = last.slice(0, -1);
          rl.setPrompt(more);
          rl.prompt();
          return;
        }
        finish(lines.join("\n").trim());
      }, PASTE_WINDOW_MS);
    });

    rl.on("SIGINT", () => {
      output.write("\n");
      finish(CANCELLED);
    });
    rl.on("close", () => finish(null));

    rl.setPrompt(first);
    rl.prompt();
  });
}
