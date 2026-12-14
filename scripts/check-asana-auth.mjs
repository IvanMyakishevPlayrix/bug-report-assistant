import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  stderr: "inherit",
});
const client = new Client({
  name: "bug-report-assistant-auth-check",
  version: "0.1.0",
});

try {
  await client.connect(transport);
  const result = await client.callTool({
    name: "verify_asana_connection",
    arguments: {},
  });
  const text = result.content.find((item) => item.type === "text")?.text;
  assert.ok(text, "Asana connection check did not return user information");
  const user = JSON.parse(text);
  assert.equal(typeof user.gid, "string");
  assert.ok(user.gid.length > 0);
  assert.equal(typeof user.name, "string");
  assert.ok(user.name.length > 0);
  process.stdout.write("Asana local MCP credential verified.\n");
} finally {
  await client.close();
}
