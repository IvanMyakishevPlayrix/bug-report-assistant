import assert from "node:assert/strict";
import { basename } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const enterpriseBundleId = "com.plr-ent.fishdom";
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  stderr: "inherit",
});
const client = new Client({
  name: "bug-report-assistant-ios-check",
  version: "0.1.0",
});

function getText(result) {
  const text = result.content.find((item) => item.type === "text")?.text;
  assert.ok(text, "MCP tool returned no text result");
  return text;
}

try {
  await client.connect(transport);
  const appList = await client.callTool({
    name: "list_fishdom_apps",
    arguments: {},
  });
  const bundleIds = JSON.parse(getText(appList));
  assert.ok(
    bundleIds.includes(enterpriseBundleId),
    "Fishdom Enterprise is not installed on the connected device",
  );

  const result = await client.callTool({
    name: "download_fishdom_bug_files",
    arguments: { bundleId: enterpriseBundleId },
  });
  if (result.isError) {
    throw new Error(getText(result));
  }

  const files = JSON.parse(getText(result));
  assert.deepEqual(
    files.map((file) => basename(file.path)).sort(),
    ["GameInfo.xml", "log.txt"],
  );
  process.stdout.write(
    `${files.map((file) => `${basename(file.path)}: ${file.sizeBytes} bytes`).join("\n")}\n`,
  );
} finally {
  await client.close();
}
