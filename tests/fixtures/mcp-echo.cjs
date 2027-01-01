// Minimal MCP server over stdio (newline-delimited JSON-RPC) used by tests.
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

rl.on("line", (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  if (req.id === undefined) return; // notification
  switch (req.method) {
    case "initialize":
      return send({
        id: req.id,
        result: {
          protocolVersion: req.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1.0.0" },
        },
      });
    case "tools/list":
      return send({
        id: req.id,
        result: {
          tools: [
            {
              name: "echo",
              description: "Echo the given text back",
              inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
            },
          ],
        },
      });
    case "tools/call":
      return send({ id: req.id, result: { content: [{ type: "text", text: `echo: ${req.params?.arguments?.text}` }] } });
    default:
      return send({ id: req.id, error: { code: -32601, message: `Method not found: ${req.method}` } });
  }
});
