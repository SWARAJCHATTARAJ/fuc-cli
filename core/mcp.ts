import fs from "node:fs";
import path from "node:path";
import type { ToolSet } from "ai";
import { GLOBAL_DIR } from "./env.ts";

/**
 * MCP (Model Context Protocol) servers give the agent extra tools: GitHub,
 * databases, browsers, and so on. Configured in ~/.fuc/mcp.json using the
 * same shape as Claude Desktop and Cursor, so configs can be copied over:
 *
 *   { "mcpServers": {
 *       "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"],
 *                   "env": { "GITHUB_TOKEN": "…" } },
 *       "docs":   { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } } } }
 *
 * Only the user's global file is read, never one inside a project: a cloned
 * repository must not be able to start programs on this machine.
 *
 * MCP tools run immediately and can do anything, so each call asks the user
 * first unless the server is marked "trust": true.
 */

export const MCP_CONFIG_PATH = path.join(GLOBAL_DIR, "mcp.json");
const CONNECT_TIMEOUT_MS = 20_000;

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  type?: "http" | "sse";
  headers?: Record<string, string>;
  /** Skip the per-call confirmation for this server. */
  trust?: boolean;
  disabled?: boolean;
}

export type McpDecision = "once" | "always" | "deny";
export type McpApprover = (server: string, tool: string, input: unknown) => Promise<McpDecision>;

export interface McpServerStatus {
  name: string;
  ok: boolean;
  tools: string[];
  error?: string;
  trusted: boolean;
}

export function readMcpConfig(file = MCP_CONFIG_PATH): { servers: Record<string, McpServerConfig>; error?: string } {
  if (!fs.existsSync(file)) return { servers: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { servers: {}, error: `${file} is not valid JSON: ${(error as Error).message}` };
  }
  const obj = (raw ?? {}) as { mcpServers?: unknown; servers?: unknown };
  const list = (obj.mcpServers ?? obj.servers ?? {}) as Record<string, McpServerConfig>;
  if (typeof list !== "object" || Array.isArray(list)) {
    return { servers: {}, error: `${file}: "mcpServers" must be an object` };
  }
  const servers: Record<string, McpServerConfig> = {};
  const problems: string[] = [];
  for (const [name, cfg] of Object.entries(list)) {
    if (!cfg || typeof cfg !== "object") problems.push(`${name}: not an object`);
    else if (typeof cfg.command !== "string" && typeof cfg.url !== "string") problems.push(`${name}: needs "command" or "url"`);
    else if (!cfg.disabled) servers[name] = cfg;
  }
  return { servers, error: problems.length ? problems.join("; ") : undefined };
}

/** Tool names must be short and simple for every provider. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
  return `mcp_${clean(server)}_${clean(tool)}`.slice(0, 64);
}

type Client = { tools: () => Promise<ToolSet>; close: () => Promise<void> };

let connecting: Promise<void> | undefined;
const clients: Client[] = [];
const status: McpServerStatus[] = [];
let allTools: ToolSet = {};
const toolMeta = new Map<string, { server: string; tool: string; trusted: boolean }>();
const alwaysAllowed = new Set<string>();

async function connect(name: string, cfg: McpServerConfig): Promise<Client> {
  const { createMCPClient } = await import("@ai-sdk/mcp");
  let transport: unknown;
  if (cfg.url) {
    transport = { type: cfg.type ?? "http", url: cfg.url, headers: cfg.headers };
  } else {
    const { Experimental_StdioMCPTransport } = await import("@ai-sdk/mcp/mcp-stdio");
    transport = new Experimental_StdioMCPTransport({
      command: cfg.command!,
      args: cfg.args ?? [],
      env: cfg.env ? ({ ...process.env, ...cfg.env } as Record<string, string>) : undefined,
      cwd: cfg.cwd,
      stderr: "ignore",
    });
  }
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`no answer after ${CONNECT_TIMEOUT_MS / 1000}s`)), CONNECT_TIMEOUT_MS).unref(),
  );
  return (await Promise.race([
    createMCPClient({ transport: transport as never, onUncaughtError: () => {} }),
    timeout,
  ])) as unknown as Client;
}

/** Connect to every configured server once per process. Failures are recorded, not thrown. */
async function ensureConnected(file: string): Promise<void> {
  connecting ??= (async () => {
    const { servers, error } = readMcpConfig(file);
    if (error) status.push({ name: "(config)", ok: false, tools: [], error, trusted: false });
    await Promise.all(
      Object.entries(servers).map(async ([name, cfg]) => {
        try {
          const client = await connect(name, cfg);
          clients.push(client);
          const tools = await client.tools();
          const names: string[] = [];
          for (const [toolName, t] of Object.entries(tools)) {
            const id = mcpToolName(name, toolName);
            names.push(toolName);
            allTools[id] = t;
            toolMeta.set(id, { server: name, tool: toolName, trusted: Boolean(cfg.trust) });
          }
          status.push({ name, ok: true, tools: names, trusted: Boolean(cfg.trust) });
        } catch (e) {
          status.push({ name, ok: false, tools: [], error: (e as Error)?.message ?? String(e), trusted: Boolean(cfg.trust) });
        }
      }),
    );
  })();
  return connecting;
}

/**
 * MCP tools for the agent, each wrapped so untrusted calls ask the user.
 * Returns {} quickly when there is no config file.
 */
export async function loadMcpTools(approve: McpApprover, file = MCP_CONFIG_PATH): Promise<ToolSet> {
  if (!fs.existsSync(file)) return {};
  await ensureConnected(file);
  const wrapped: ToolSet = {};
  for (const [id, t] of Object.entries(allTools)) {
    const meta = toolMeta.get(id);
    const original = t.execute;
    if (!meta || !original) continue;
    wrapped[id] = {
      ...t,
      description: `[MCP ${meta.server}] ${t.description ?? meta.tool}`,
      execute: async (input: unknown, options: unknown) => {
        if (!meta.trusted && !alwaysAllowed.has(id)) {
          const decision = await approve(meta.server, meta.tool, input);
          if (decision === "deny") return "The user denied this tool call. Don't retry it; continue without it or ask the user.";
          if (decision === "always") alwaysAllowed.add(id);
        }
        return (original as (i: unknown, o: unknown) => unknown)(input, options);
      },
    } as ToolSet[string];
  }
  return wrapped;
}

export async function getMcpStatus(file = MCP_CONFIG_PATH): Promise<McpServerStatus[]> {
  if (!fs.existsSync(file)) return [];
  await ensureConnected(file);
  return [...status];
}

export async function closeMcp(): Promise<void> {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  connecting = undefined;
  status.length = 0;
  allTools = {};
  toolMeta.clear();
  alwaysAllowed.clear();
}
