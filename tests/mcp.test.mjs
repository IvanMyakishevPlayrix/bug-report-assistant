import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("stdio MCP server starts and advertises its workflow tools", async () => {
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
      "find_latest_ios_video",
      "download_latest_ios_video",
      "configure_google_drive_client",
      "start_google_drive_authorization",
      "complete_google_drive_authorization",
      "verify_google_drive_connection",
      "upload_video_and_get_public_link",
      "create_video_test_task",
      "attach_staged_file_to_asana_task",
    ]);
  } finally {
    await client.close();
  }
});
