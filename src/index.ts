import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  attachStagedFileToAsanaTask,
  createVideoTestTask,
  getCurrentAsanaUser,
} from "./asana.js";
import { getAsanaAccessToken } from "./credentials.js";
import {
  completeGoogleDriveAuthorization,
  configureGoogleDriveClient,
  startGoogleDriveAuthorization,
  uploadVideoAndGetPublicLink,
  verifyGoogleDriveConnection,
} from "./google-drive.js";
import {
  copyIosBugFiles,
  downloadLatestIosVideo,
  findLatestIosVideo,
  listFishdomApps,
} from "./ios.js";

const server = new McpServer({
  name: "bug-report-assistant",
  version: "0.1.0",
});

server.registerTool(
  "verify_asana_connection",
  {
    title: "Verify Asana connection",
    description:
      "Check the configured local Asana credential and return the authenticated user's ID and name. Never returns the token.",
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

server.registerTool(
  "find_latest_ios_video",
  {
    title: "Find the newest iPhone video",
    description:
      "Inspect only video file metadata under the connected iPhone's /DCIM folder and return the newest supported recording. Does not read or download video contents.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  async () => {
    const video = findLatestIosVideo();
    return {
      content: [{ type: "text", text: JSON.stringify(video) }],
    };
  },
);

server.registerTool(
  "download_latest_ios_video",
  {
    title: "Download the confirmed iPhone video",
    description:
      "After the user has reviewed and confirmed the candidate's name, date, and size, copy only that newest video from /DCIM. Rechecks that it is still the newest recording and stores it in a private local staging folder.",
    inputSchema: z.object({
      remotePath: z.string().min(7).max(4096),
      modifiedAt: z.string().datetime(),
      sizeBytes: z.number().int().nonnegative(),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async (expectedVideo) => {
    const video = await downloadLatestIosVideo(expectedVideo);
    return {
      content: [{ type: "text", text: JSON.stringify(video) }],
    };
  },
);

server.registerTool(
  "configure_google_drive_client",
  {
    title: "Configure Google OAuth client",
    description:
      "Save the public Google Desktop OAuth client ID to the local, git-ignored credentials file. Never request or store a client secret.",
    inputSchema: z.object({
      clientId: z
        .string()
        .min(20)
        .max(255)
        .regex(/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async ({ clientId }) => {
    await configureGoogleDriveClient(clientId);
    return {
      content: [{ type: "text", text: "Google OAuth client ID saved locally." }],
    };
  },
);

server.registerTool(
  "start_google_drive_authorization",
  {
    title: "Start Google Drive OAuth authorization",
    description:
      "Start a Google Desktop OAuth flow with PKCE and a loopback callback. Returns an authorization URL for the user to open once; this tool does not control a browser or GUI.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async () => {
    const result = await startGoogleDriveAuthorization();
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
    };
  },
);

server.registerTool(
  "complete_google_drive_authorization",
  {
    title: "Complete Google Drive OAuth authorization",
    description:
      "Complete the pending PKCE callback and store the refresh token in the local credentials file with owner-only permissions. Never returns OAuth tokens.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async () => {
    const user = await completeGoogleDriveAuthorization();
    return {
      content: [{ type: "text", text: JSON.stringify(user) }],
    };
  },
);

server.registerTool(
  "verify_google_drive_connection",
  {
    title: "Verify Google Drive API connection",
    description:
      "Check the saved OAuth refresh token using Drive API v3 and return the authenticated user's name and email address. Never returns tokens.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async () => {
    const user = await verifyGoogleDriveConnection();
    return {
      content: [{ type: "text", text: JSON.stringify(user) }],
    };
  },
);

server.registerTool(
  "upload_video_and_get_public_link",
  {
    title: "Upload video, share it, and verify its link",
    description:
      "Use Google Drive API v3 only: verify the exact VideoAddQA/Fishdom/FD Иван Мякишев folder, resumably upload one video from private report staging, create an anyone-reader permission, fetch webViewLink, and check it without authentication. Reports Workspace policy restrictions and never attempts to bypass them.",
    inputSchema: z.object({
      localPath: z.string().min(1).max(4096),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ localPath }) => {
    const file = await uploadVideoAndGetPublicLink(localPath);
    return {
      content: [{ type: "text", text: JSON.stringify(file) }],
    };
  },
);

server.registerTool(
  "create_video_test_task",
  {
    title: "Create an Asana test task with the video link",
    description:
      "Create and verify a test task in the authenticated user's Playrix My Tasks project, with the Drive URL in the exact text format Видео[link].",
    inputSchema: z.object({
      videoUrl: z.string().url().max(4096),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ videoUrl }) => {
    const task = await createVideoTestTask(videoUrl);
    return {
      content: [{ type: "text", text: JSON.stringify(task) }],
    };
  },
);

server.registerTool(
  "attach_staged_file_to_asana_task",
  {
    title: "Attach a staged file to an Asana task",
    description:
      "Upload one non-empty file from the private report staging folder to a task in Playrix My Tasks, then verify it appears in the task's attachments. Does not expose file contents or credentials.",
    inputSchema: z.object({
      taskGid: z.string().regex(/^\d+$/).max(32),
      localPath: z.string().min(1).max(4096),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ taskGid, localPath }) => {
    const attachment = await attachStagedFileToAsanaTask(taskGid, localPath);
    return {
      content: [{ type: "text", text: JSON.stringify(attachment) }],
    };
  },
);

async function main(): Promise<void> {
  delete process.env.ASANA_ACCESS_TOKEN;
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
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
