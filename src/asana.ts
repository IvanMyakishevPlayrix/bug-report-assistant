import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { getAsanaAccessToken } from "./credentials.js";

const workspaceId = "656176460444";
const myTasksProjectId = "1204698004253123";
const stagingRoot = resolve(
  homedir(),
  "Library",
  "Application Support",
  "Bug Report Assistant",
  "staging",
);

interface AsanaUser {
  gid: string;
  name: string;
}

interface AsanaTask {
  gid: string;
  name: string;
  notes: string;
  permalink_url?: string;
  created_by: { gid: string };
  assignee: { gid: string } | null;
  projects: Array<{ gid: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function asanaRequest(
  url: string,
  init: RequestInit,
  operation: string,
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${getAsanaAccessToken()}`);
  if (typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers,
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    throw new Error(`${operation} returned invalid JSON (HTTP ${response.status}).`, {
      cause: error,
    });
  }
  if (!isRecord(payload)) {
    throw new Error(`${operation} returned an invalid response.`);
  }
  if (!response.ok) {
    const errors = Array.isArray(payload.errors) ? payload.errors : [];
    const detail = errors
      .filter(isRecord)
      .map((item) => item.message)
      .filter((message): message is string => typeof message === "string")
      .join("; ");
    throw new Error(
      `${operation} failed with HTTP ${response.status}${detail ? `: ${detail}` : "."}`,
    );
  }
  return payload;
}

export async function getCurrentAsanaUser(): Promise<AsanaUser> {
  const payload = await asanaRequest(
    "https://app.asana.com/api/1.0/users/me?opt_fields=gid,name",
    {},
    "Asana user lookup",
  );
  if (
    !isRecord(payload.data) ||
    typeof payload.data.gid !== "string" ||
    typeof payload.data.name !== "string"
  ) {
    throw new Error("Asana returned an invalid current-user response.");
  }
  return { gid: payload.data.gid, name: payload.data.name };
}

function parseTask(value: unknown): AsanaTask {
  if (
    !isRecord(value) ||
    typeof value.gid !== "string" ||
    typeof value.name !== "string" ||
    typeof value.notes !== "string" ||
    !isRecord(value.created_by) ||
    typeof value.created_by.gid !== "string" ||
    !(
      value.assignee === null ||
      (isRecord(value.assignee) && typeof value.assignee.gid === "string")
    ) ||
    !Array.isArray(value.projects)
  ) {
    throw new Error("Asana returned incomplete task verification metadata.");
  }
  const projects: Array<{ gid: string }> = [];
  for (const project of value.projects) {
    if (!isRecord(project) || typeof project.gid !== "string") {
      throw new Error("Asana returned invalid task project metadata.");
    }
    projects.push({ gid: project.gid });
  }

  const task: AsanaTask = {
    gid: value.gid,
    name: value.name,
    notes: value.notes,
    created_by: { gid: value.created_by.gid },
    assignee:
      value.assignee && typeof value.assignee.gid === "string"
        ? { gid: value.assignee.gid }
        : null,
    projects,
  };
  if (typeof value.permalink_url === "string") {
    task.permalink_url = value.permalink_url;
  }
  return task;
}

export async function createVideoTestTask(videoUrl: string): Promise<{
  gid: string;
  name: string;
  permalinkUrl: string;
  notes: string;
}> {
  const parsedUrl = new URL(videoUrl);
  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.hostname !== "drive.google.com"
  ) {
    throw new Error("The video task link must be a Google Drive HTTPS link.");
  }

  const user = await getCurrentAsanaUser();
  const notes = `Видео[${videoUrl}]`;
  const created = await asanaRequest(
    "https://app.asana.com/api/1.0/tasks",
    {
      method: "POST",
      body: JSON.stringify({
        data: {
          name: "Проверка загрузки и публичной ссылки на видео",
          notes,
          workspace: workspaceId,
          projects: [myTasksProjectId],
          assignee: user.gid,
        },
      }),
    },
    "Creating the Asana video test task",
  );
  if (!isRecord(created.data) || typeof created.data.gid !== "string") {
    throw new Error("Asana created no verifiable task ID.");
  }

  const verified = await asanaRequest(
    `https://app.asana.com/api/1.0/tasks/${encodeURIComponent(created.data.gid)}?opt_fields=gid,name,notes,permalink_url,created_by.gid,assignee.gid,projects.gid`,
    {},
    "Verifying the Asana video test task",
  );
  const task = parseTask(verified.data);
  if (
    task.created_by.gid !== user.gid ||
    task.assignee?.gid !== user.gid ||
    !task.projects.some((project) => project.gid === myTasksProjectId) ||
    task.notes !== notes
  ) {
    throw new Error(
      `Asana task ${task.gid} was created, but creator, assignee, project, or video link did not verify.`,
    );
  }

  return {
    gid: task.gid,
    name: task.name,
    permalinkUrl:
      task.permalink_url ??
      `https://app.asana.com/1/${workspaceId}/project/${myTasksProjectId}/task/${task.gid}`,
    notes: task.notes,
  };
}

export async function attachStagedFileToAsanaTask(
  taskGid: string,
  localPath: string,
): Promise<{
  taskGid: string;
  taskName: string;
  taskUrl: string;
  attachmentGid: string;
  fileName: string;
  sizeBytes: number;
}> {
  if (!/^\d+$/.test(taskGid)) {
    throw new Error("The Asana task ID must contain only digits.");
  }

  const [stagingDirectory, filePath] = await Promise.all([
    realpath(stagingRoot),
    realpath(localPath),
  ]);
  const pathFromStaging = relative(stagingDirectory, filePath);
  if (
    !pathFromStaging ||
    pathFromStaging === ".." ||
    pathFromStaging.startsWith(`..${sep}`) ||
    isAbsolute(pathFromStaging)
  ) {
    throw new Error("Only files inside the private report staging folder can be attached.");
  }

  const fileInfo = await stat(filePath);
  if (!fileInfo.isFile() || fileInfo.size === 0) {
    throw new Error("The staged attachment must be a non-empty regular file.");
  }

  const user = await getCurrentAsanaUser();
  const taskResponse = await asanaRequest(
    `https://app.asana.com/api/1.0/tasks/${encodeURIComponent(taskGid)}?opt_fields=gid,name,permalink_url,workspace.gid,assignee.gid,created_by.gid`,
    {},
    "Verifying the Asana attachment task",
  );
  if (
    !isRecord(taskResponse.data) ||
    taskResponse.data.gid !== taskGid ||
    typeof taskResponse.data.name !== "string" ||
    !isRecord(taskResponse.data.workspace) ||
    taskResponse.data.workspace.gid !== workspaceId ||
    !isRecord(taskResponse.data.assignee) ||
    taskResponse.data.assignee.gid !== user.gid ||
    !isRecord(taskResponse.data.created_by) ||
    taskResponse.data.created_by.gid !== user.gid
  ) {
    throw new Error(
      `Asana task ${taskGid} was not verified as created by and assigned to the authenticated user in the Playrix workspace.`,
    );
  }
  const taskName = taskResponse.data.name;
  const taskUrl =
    typeof taskResponse.data.permalink_url === "string"
      ? taskResponse.data.permalink_url
      : `https://app.asana.com/1/${workspaceId}/task/${taskGid}`;

  const fileName = basename(filePath);
  const existingAttachments = await asanaRequest(
    `https://app.asana.com/api/1.0/tasks/${encodeURIComponent(taskGid)}/attachments?opt_fields=gid,name`,
    {},
    "Checking existing Asana task attachments",
  );
  if (
    !Array.isArray(existingAttachments.data) ||
    existingAttachments.data.some(
      (attachment) =>
        isRecord(attachment) && attachment.name === fileName,
    )
  ) {
    throw new Error(
      `Could not verify existing Asana attachments or "${fileName}" is already attached.`,
    );
  }

  const fileBytes = await readFile(filePath);
  const form = new FormData();
  form.set("parent", taskGid);
  form.set(
    "file",
    new Blob([Uint8Array.from(fileBytes)], { type: "application/octet-stream" }),
    fileName,
  );
  const uploaded = await asanaRequest(
    "https://app.asana.com/api/1.0/attachments",
    { method: "POST", body: form },
    "Uploading the file to Asana",
  );
  if (
    !isRecord(uploaded.data) ||
    typeof uploaded.data.gid !== "string" ||
    uploaded.data.name !== fileName
  ) {
    throw new Error("Asana returned incomplete attachment metadata after upload.");
  }
  const attachmentGid = uploaded.data.gid;

  const verifiedAttachments = await asanaRequest(
    `https://app.asana.com/api/1.0/tasks/${encodeURIComponent(taskGid)}/attachments?opt_fields=gid,name`,
    {},
    "Verifying the Asana task attachment",
  );
  if (
    !Array.isArray(verifiedAttachments.data) ||
    !verifiedAttachments.data.some(
      (attachment) =>
        isRecord(attachment) &&
        attachment.gid === attachmentGid &&
        attachment.name === fileName,
    )
  ) {
    throw new Error(
      `Asana uploaded attachment ${attachmentGid}, but it did not appear on task ${taskGid}.`,
    );
  }

  return {
    taskGid,
    taskName,
    taskUrl,
    attachmentGid,
    fileName,
    sizeBytes: fileInfo.size,
  };
}
