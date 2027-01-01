import { describe, it, expect, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeMcp, getMcpStatus, loadMcpTools, mcpToolName, readMcpConfig, type McpDecision } from "../core/mcp.ts";

const fixture = path.join(import.meta.dir, "fixtures", "mcp-echo.cjs");

function configFile(servers: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fuc-mcp-"));
  const file = path.join(dir, "mcp.json");
  fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }));
  return file;
}
const echoServer = (extra: Record<string, unknown> = {}) => ({ command: process.execPath, args: [fixture], ...extra });
const call = (tool: any, input: unknown) => tool.execute(input, { toolCallId: "t1", messages: [] });

afterEach(async () => {
  await closeMcp();
});

describe("MCP config", () => {
  it("reads Claude Desktop / Cursor style configs and reports problems", () => {
    const file = configFile({ ok: echoServer(), broken: { args: ["x"] }, off: { ...echoServer(), disabled: true } });
    const { servers, error } = readMcpConfig(file);
    expect(Object.keys(servers)).toEqual(["ok"]);
    expect(error).toContain('broken: needs "command" or "url"');
  });

  it("makes safe tool names", () => {
    expect(mcpToolName("my server", "do.thing")).toBe("mcp_my_server_do_thing");
    expect(mcpToolName("s", "x".repeat(100)).length).toBe(64);
  });
});

describe("MCP tools", () => {
  it("connects to a real stdio server and asks before each untrusted call", async () => {
    const file = configFile({ echo: echoServer() });
    const asked: string[] = [];
    let answer: McpDecision = "deny";
    const tools = await loadMcpTools(async (server, tool) => {
      asked.push(`${server}/${tool}`);
      return answer;
    }, file);

    const echo = tools["mcp_echo_echo"];
    expect(echo).toBeDefined();
    expect(echo!.description).toContain("[MCP echo]");

    expect(await call(echo, { text: "hi" })).toContain("denied");
    answer = "once";
    expect(JSON.stringify(await call(echo, { text: "hi" }))).toContain("echo: hi");
    answer = "always";
    await call(echo, { text: "a" });
    await call(echo, { text: "b" }); // not asked again
    expect(asked).toEqual(["echo/echo", "echo/echo", "echo/echo"]);
  }, 30_000);

  it("never asks for trusted servers", async () => {
    const file = configFile({ echo: echoServer({ trust: true }) });
    let asked = 0;
    const tools = await loadMcpTools(async () => {
      asked++;
      return "deny";
    }, file);
    expect(JSON.stringify(await call(tools["mcp_echo_echo"], { text: "yo" }))).toContain("echo: yo");
    expect(asked).toBe(0);
  }, 30_000);

  it("reports servers that fail to start instead of crashing", async () => {
    const file = configFile({ echo: echoServer(), ghost: { command: "definitely-not-a-real-command-xyz" } });
    const status = await getMcpStatus(file);
    const byName = Object.fromEntries(status.map((s) => [s.name, s]));
    expect(byName.echo?.ok).toBe(true);
    expect(byName.echo?.tools).toEqual(["echo"]);
    expect(byName.ghost?.ok).toBe(false);
  }, 30_000);

  it("offers nothing when there is no config", async () => {
    expect(await loadMcpTools(async () => "once", path.join(os.tmpdir(), "no-such-dir", "mcp.json"))).toEqual({});
  });
});
