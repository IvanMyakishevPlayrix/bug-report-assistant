import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("stdio MCP server starts and advertises the Asana connection check", async () => {
  const transport = new StdioClientTransport({
    command: "npm",
    args: ["run", "--silent", "mcp"],
    cwd: process.cwd(),
    stderr: "inherit",
  });
  const client = new Client({
    name: "bug-report-assistant-smoke-test",
    version: "0.1.0",
  });

  try {
    await client.connect(transport);
    const result = await client.listTools();
    assert.deepEqual(result.tools.map((tool) => tool.name), [
      "verify_asana_connection",
      "list_fishdom_apps",
      "download_fishdom_bug_files",
    ]);
  } finally {
    await client.close();
  }
});
