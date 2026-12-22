import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  attachStagedFileToAsanaTask,
  createBugReportTask,
  createVideoTestTask,
  getCurrentAsanaUser,
} from "./asana.js";
import { getAsanaAccessToken } from "./credentials.js";
import { findAllBuildsRecord } from "./allbuilds.js";
import {
  completeGoogleDriveAuthorization,
  configureGoogleDriveClient,
  getGoogleDriveConfiguration,
  shareDriveFileWithPlayrix,
  startGoogleDriveAuthorization,
  uploadVideoAndGetLink,
  verifyGoogleDriveConnection,
} from "./google-drive.js";
import {
  downloadLatestIosPhoto,
  copyIosBugFiles,
  downloadLatestIosVideo,
  findLatestIosPhoto,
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
      "Inspect only video file metadata under the connected iPhone's /DCIM folder and return the newest supported recording. Reports an error instead of returning a recording whose timestamp is in the future. Does not read or download video contents.",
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
  "find_latest_ios_photo",
  {
    title: "Find the newest iPhone photo",
    description:
      "Inspect only supported still-image metadata under the connected iPhone's /DCIM folder and return the newest photo. Does not read or download image contents.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  async () => {
    const photo = findLatestIosPhoto();
    return {
      content: [{ type: "text", text: JSON.stringify(photo) }],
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
  "download_latest_ios_photo",
  {
    title: "Download the confirmed iPhone photo",
    description:
      "After the user has reviewed and confirmed the candidate's name, date, and size, copy only that newest supported photo from /DCIM. Rechecks that it is still the newest photo and stores it in a private local staging folder.",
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
  async (expectedPhoto) => {
    const photo = await downloadLatestIosPhoto(expectedPhoto);
    return {
      content: [{ type: "text", text: JSON.stringify(photo) }],
    };
  },
);

server.registerTool(
  "get_bug_report_settings",
  {
    title: "Get the configured bug-report destination",
    description:
      "Return the configured Google Drive folder path/link and whether the optional local Drive API fallback is authorized. Never returns credentials or tokens.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  async () => {
    const settings = getGoogleDriveConfiguration();
    return {
      content: [{ type: "text", text: JSON.stringify(settings) }],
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
  "share_video_with_playrix",
  {
    title: "Share a Drive video with everyone at Playrix",
    description:
      "Per the team's regulation, give everyone at playrix.com view access (anyone at Playrix with the link; never public, no notification emails) to one uploaded video by its Drive file ID, then verify the permission. Call it for every video uploaded through Drive for Desktop. Report any error to the user; do not claim the video is shared if this fails.",
    inputSchema: z.object({
      fileId: z.string().regex(/^[A-Za-z0-9_-]{10,256}$/),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  async ({ fileId }) => {
    const result = await shareDriveFileWithPlayrix(fileId);
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
    };
  },
);

server.registerTool(
  "upload_video_and_get_link",
  {
    title: "Upload video through the Drive API fallback",
    description:
      "Fallback only when Google Drive for Desktop sync cannot complete the upload. Verify the user's configured folder, avoid overwriting an existing filename, resumably upload one video from private report staging, give everyone at playrix.com view access (link only, never public), and return its webViewLink.",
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
    const file = await uploadVideoAndGetLink(localPath);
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
      "Create and verify a test task in the authenticated user's Playrix My Tasks project, with a clickable Видео hyperlink to the Google Drive video.",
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
  "find_allbuilds_build",
  {
    title: "Find the Fishdom iOS Ent build in AllBuilds",
    description:
      "Look up the exact Fishdom iOS Enterprise record in AllBuilds (https://builds.playrix.com/allbuilds) by the main app Build Version and app version from log.txt/GameInfo.xml. Returns the build name, AllBuilds link, and build date used in the task header. Reports an error (token missing/expired, no match, several matches) instead of guessing; relay any error to the user. When several records match, pass the user's chosen record link as allBuildsUrl.",
    inputSchema: z.object({
      buildVersion: z.string().trim().regex(/^\d+$/),
      appVersion: z.string().trim().regex(/^\d+(\.\d+)*$/),
      allBuildsUrl: z.string().trim().url().max(4096).optional(),
    }),
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ buildVersion, appVersion, allBuildsUrl }) => {
    const build = await findAllBuildsRecord(buildVersion, appVersion, allBuildsUrl);
    return {
      content: [{ type: "text", text: JSON.stringify(build) }],
    };
  },
);

server.registerTool(
  "create_bug_report_task",
  {
    title: "Create an Asana bug-report task",
    description:
      "Create a bug-report task in the Playrix workspace and assign it to the authenticated user so it appears in My Tasks. Require at least one reproduction step, an actual result (ФР), and reproducibility. Ask the user for any missing required information. Include an expected result (ОР) only when provided. Follow the workflow's video default unless the user says there is no video; when included, provide videoUrl for a clickable Видео link. buildVersion (main app Build Version) and appVersion from log.txt/GameInfo.xml are required: the tool resolves the exact Fishdom iOS Ent record in AllBuilds and writes the build header (name, Version + AllBuilds link, build date). When several AllBuilds records match, pass the user's chosen record link as allBuildsUrl. Only when the user explicitly says they will add the build header themselves (for example, a non-Ent build that AllBuilds lookup cannot resolve), set withoutBuildHeader: true and omit buildVersion/appVersion; never use it to skip a failed lookup on your own. If the AllBuilds lookup fails (token missing/expired, no match, several matches), no task is created and the error must be reported to the user. Leave unknown fields blank and do not invent report details.",
    inputSchema: z.object({
      title: z.string().trim().min(1).max(500),
      deviceDependency: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .default("Не зависит от устройства"),
      steps: z.array(z.string().trim().min(1).max(2000)).min(1).max(30),
      actualResult: z.string().trim().min(1).max(8000),
      expectedResult: z.string().max(8000).default(""),
      reproducibility: z
        .string()
        .trim()
        .min(1)
        .max(500),
      hasVideo: z.boolean(),
      videoUrl: z.string().url().max(4096).optional(),
      withoutBuildHeader: z.boolean().default(false),
      buildVersion: z.string().trim().regex(/^\d+$/).optional(),
      appVersion: z.string().trim().regex(/^\d+(\.\d+)*$/).optional(),
      allBuildsUrl: z.string().trim().url().max(4096).optional(),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async (draft) => {
    const { videoUrl, allBuildsUrl, buildVersion, appVersion, withoutBuildHeader, ...report } = draft;
    const video = videoUrl === undefined ? {} : { videoUrl };
    let task;
    if (withoutBuildHeader) {
      task = await createBugReportTask({ ...report, ...video, withoutBuildHeader: true });
    } else {
      if (!buildVersion || !appVersion) {
        throw new Error(
          "buildVersion and appVersion are required for the AllBuilds build header (or set withoutBuildHeader when the user said they will add it).",
        );
      }
      const build = await findAllBuildsRecord(buildVersion, appVersion, allBuildsUrl);
      task = await createBugReportTask({
        ...report,
        ...video,
        buildVersion,
        appVersion,
        buildName: build.name,
        allBuildsUrl: build.url,
        buildDateTime: build.buildDateTime,
      });
    }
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
