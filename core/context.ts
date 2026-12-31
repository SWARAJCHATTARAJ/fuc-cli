import fs from "node:fs";
import path from "node:path";

/** Project instruction files, in the order they are merged. AGENTS.md is the cross-tool standard. */
export const MEMORY_FILES = ["AGENTS.md", "FUC.md", "CLAUDE.md", ".cursorrules"];
const MEMORY_LIMIT = 8_000;
const MENTION_LIMIT = 20_000;

export interface ProjectMemory {
  files: string[];
  text: string;
}

export function loadProjectMemory(root: string): ProjectMemory {
  const files: string[] = [];
  const parts: string[] = [];
  let budget = MEMORY_LIMIT;
  for (const name of MEMORY_FILES) {
    const abs = path.join(root, name);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const body = fs.readFileSync(abs, "utf8").trim();
    if (!body || budget <= 0) continue;
    const clipped = body.slice(0, budget);
    budget -= clipped.length;
    files.push(name);
    parts.push(`## From ${name}\n${clipped}`);
  }
  return {
    files,
    text: parts.length
      ? `# Project instructions (written by the user, follow them)\n\n${parts.join("\n\n")}`
      : "",
  };
}

export interface ExpandedPrompt {
  prompt: string;
  attached: string[];
  missing: string[];
}

/**
 * Inline `@path/to/file` mentions so the model sees the file without spending a
 * tool call. Only files inside the workspace are attached.
 */
export function expandMentions(input: string, root: string): ExpandedPrompt {
  const attached: string[] = [];
  const missing: string[] = [];
  const blocks: string[] = [];
  const rootReal = fs.realpathSync(root);
  let budget = MENTION_LIMIT;

  for (const match of input.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const rel = match[1]!.replace(/[.,;:!?)]+$/, "");
    const abs = path.resolve(root, rel);
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    const real = fs.realpathSync(abs);
    const inside = real === rootReal || real.startsWith(rootReal + path.sep);
    if (!inside || attached.includes(rel)) continue;

    const stat = fs.statSync(real);
    let body: string;
    if (stat.isDirectory()) {
      body = fs
        .readdirSync(real, { withFileTypes: true })
        .filter((e) => !["node_modules", ".git"].includes(e.name))
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .join("\n");
    } else {
      body = fs.readFileSync(real, "utf8");
    }
    if (budget <= 0) break;
    if (body.length > budget) body = body.slice(0, budget) + "\n[…truncated]";
    budget -= body.length;
    attached.push(rel);
    blocks.push(`<file path="${rel}">\n${body}\n</file>`);
  }

  return {
    prompt: blocks.length ? `${input}\n\nAttached context:\n${blocks.join("\n\n")}` : input,
    attached,
    missing,
  };
}
