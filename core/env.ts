import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const GLOBAL_DIR = join(homedir(), ".fuc");
export const GLOBAL_ENV_PATH = join(GLOBAL_DIR, ".env");

export function parseEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = (match[2] ?? "").trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[match[1]!] = value;
  }
  return out;
}

/**
 * Load configuration in priority order. Earlier sources win and real
 * environment variables always win over files:
 *   1. process.env
 *   2. <cwd>/.env           (per-project overrides)
 *   3. <install dir>/.env   (dev checkout)
 *   4. ~/.fuc/.env          (written by `fuc-code setup`)
 */
export function loadEnv(installDir: string): string[] {
  const candidates = [
    join(process.cwd(), ".env"),
    join(installDir, ".env"),
    GLOBAL_ENV_PATH,
  ];
  const loaded: string[] = [];
  const seen = new Set<string>();
  for (const file of candidates) {
    const abs = resolve(file);
    if (seen.has(abs) || !existsSync(abs)) continue;
    seen.add(abs);
    const values = parseEnv(readFileSync(abs, "utf8"));
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined || process.env[key] === "") {
        if (value !== "") process.env[key] = value;
      }
    }
    loaded.push(abs);
  }
  applyAliases();
  return loaded;
}

/** Alternative variable names people naturally use, mapped to the canonical one. */
const ALIASES: Record<string, string[]> = {
  OPENCODE_API_KEY: ["OPEN_CODE_ZEN", "OPENCODE_ZEN", "OPENCODE_ZEN_API_KEY", "OPENCODE_KEY"],
};

function applyAliases(): void {
  for (const [canonical, aliases] of Object.entries(ALIASES)) {
    if (process.env[canonical]?.trim()) continue;
    const found = aliases.find((a) => process.env[a]?.trim());
    if (found) process.env[canonical] = process.env[found]!.trim();
  }
}

/** Merge keys into ~/.fuc/.env, preserving unrelated lines. */
export function saveGlobalEnv(updates: Record<string, string>): string {
  mkdirSync(dirname(GLOBAL_ENV_PATH), { recursive: true });
  const existing = existsSync(GLOBAL_ENV_PATH)
    ? readFileSync(GLOBAL_ENV_PATH, "utf8").split(/\r?\n/)
    : ["# fuc-code global configuration (written by `fuc-code setup`)"];

  const remaining = new Map(Object.entries(updates));
  const lines = existing.map((line) => {
    const key = line.match(/^\s*([\w.-]+)\s*=/)?.[1];
    if (key && remaining.has(key)) {
      const value = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  for (const [key, value] of remaining) lines.push(`${key}=${value}`);

  writeFileSync(GLOBAL_ENV_PATH, lines.join("\n").replace(/\n*$/, "\n"), {
    encoding: "utf8",
    mode: 0o600,
  });
  for (const [key, value] of Object.entries(updates)) process.env[key] = value;
  return GLOBAL_ENV_PATH;
}
