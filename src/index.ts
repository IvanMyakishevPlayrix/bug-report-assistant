import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getAsanaAccessToken } from "./credentials.js";
import { copyIosBugFiles, listFishdomApps } from "./ios.js";

interface AsanaUser {
  gid: string;
  name: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function getCurrentAsanaUser(): Promise<AsanaUser> {
  const response = await fetch(
    "https://app.asana.com/api/1.0/users/me?opt_fields=gid,name",
    {
      headers: {
        Authorization: `Bearer ${getAsanaAccessToken()}`,
      },
    },
  );

  if (!response.ok) {
    throw new Error(`Asana connection check failed with HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload) || !isRecord(payload.data)) {
    throw new Error("Asana returned an invalid user response.");
  }

  const { gid, name } = payload.data;
  if (typeof gid !== "string" || typeof name !== "string") {
    throw new Error("Asana user response is missing its ID or name.");
  }

  return { gid, name };
}

const server = new McpServer({
  name: "bug-report-assistant",
  version: "0.1.0",
});

server.registerTool(
  "verify_asana_connection",
  {
    title: "Verify Asana connection",
    description:
      "Check the configured Asana Keychain credential and return the authenticated user's ID and name. Never returns the token.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async () => {
    const user = await getCurrentAsanaUser();
    return {
      content: [{ type: "text", text: JSON.stringify(user) }],
    };
  },
);

server.registerTool(
  "list_fishdom_apps",
  {
    title: "Find Fishdom apps on the connected iPhone",
    description:
      "Return bundle IDs of installed apps whose identifier or display name contains Fishdom. Does not inspect app files.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  async () => {
    const bundleIds = listFishdomApps();
    return {
      content: [
        {
          type: "text",
          text: bundleIds.length
            ? JSON.stringify(bundleIds)
            : "No installed Fishdom app was found on the connected iPhone.",
        },
      ],
    };
  },
);

server.registerTool(
  "download_fishdom_bug_files",
  {
    title: "Download Fishdom bug-report files",
    description:
      "Copy only Documents/GameInfo.xml and Documents/Logs/log.txt from the confirmed Fishdom app over USB using House Arrest and AFC. Copies bytes as-is without reading or parsing file contents.",
    inputSchema: z.object({
      bundleId: z.string().min(1).max(255).regex(/^[A-Za-z0-9.-]+$/),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async ({ bundleId }) => {
    const files = await copyIosBugFiles(bundleId);
    return {
      content: [{ type: "text", text: JSON.stringify(files) }],
    };
  },
);

async function main(): Promise<void> {
  delete process.env.ASANA_ACCESS_TOKEN;
  const credentialsPath = fileURLToPath(new URL("../.env.local", import.meta.url));
  if (existsSync(credentialsPath)) {
    process.loadEnvFile(credentialsPath);
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup error";
  process.stderr.write(`MCP server failed: ${message}\n`);
  process.exitCode = 1;
});
