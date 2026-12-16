import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chmod, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const driveScope = "https://www.googleapis.com/auth/drive";
const stagingRoot = join(
  homedir(),
  "Library",
  "Application Support",
  "Bug Report Assistant",
  "staging",
);
const credentialsPath = fileURLToPath(new URL("../.env.local", import.meta.url));
const googleApiRoot = "https://www.googleapis.com/drive/v3";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const chunkSize = 8 * 1024 * 1024;
const oauthTimeoutMs = 10 * 60 * 1000;

interface GoogleDriveDestination {
  folderId: string;
  folderPath: string[];
}

interface OAuthCallback {
  code?: string;
  error?: string;
}

interface PendingOAuth {
  server: Server;
  verifier: string;
  redirectUri: string;
  callback: Promise<OAuthCallback>;
  resolveCallback: (value: OAuthCallback) => void;
  settled: boolean;
  timer: NodeJS.Timeout;
}

interface GoogleToken {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
}

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  size?: string;
  trashed?: boolean;
  webViewLink?: string;
}

class GoogleApiError extends Error {
  readonly status: number;
  readonly reasons: string[];

  constructor(
    message: string,
    status: number,
    reasons: string[],
  ) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

let pendingOAuth: PendingOAuth | undefined;
let cachedAccessToken: { value: string; expiresAt: number } | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function getClientId(): string {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  if (!clientId) {
    throw new Error(
      "Google OAuth client ID is missing. Configure a Google Desktop OAuth client first.",
    );
  }
  return clientId;
}

function getDriveDestination(): GoogleDriveDestination {
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const folderPath = process.env.GOOGLE_DRIVE_FOLDER_PATH;
  if (!folderId || !/^[A-Za-z0-9_-]{10,256}$/.test(folderId)) {
    throw new Error(
      "Google Drive folder ID is not configured. Run `npm run setup` and enter your personal company folder.",
    );
  }
  if (!folderPath) {
    throw new Error(
      "Google Drive folder path is not configured. Run `npm run setup` and enter your personal company folder path.",
    );
  }
  const pathParts = folderPath.split("/");
  if (
    folderPath.length > 2048 ||
    /[\r\n\\\0]/.test(folderPath) ||
    pathParts.some((part) => !part.trim() || part === "." || part === "..")
  ) {
    throw new Error(
      "Google Drive folder path is invalid. Run `npm run setup` to correct it.",
    );
  }
  return { folderId, folderPath: pathParts };
}

export function getGoogleDriveConfiguration(): {
  folderId: string;
  folderPath: string;
  folderUrl: string;
  localDriveApiFallbackConfigured: boolean;
} {
  const destination = getDriveDestination();
  return {
    folderId: destination.folderId,
    folderPath: destination.folderPath.join("/"),
    folderUrl: `https://drive.google.com/drive/folders/${destination.folderId}`,
    localDriveApiFallbackConfigured: Boolean(
      process.env.GOOGLE_OAUTH_CLIENT_ID &&
        process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
    ),
  };
}

async function saveLocalEnv(
  values: Record<string, string>,
  removeKeys: string[] = [],
): Promise<void> {
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) {
      throw new Error(`Cannot store a multiline value for ${key}.`);
    }
  }

  let existing = "";
  try {
    existing = await readFile(credentialsPath, "utf8");
  } catch (error) {
    if (getErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }

  const replacedKeys = new Set([...Object.keys(values), ...removeKeys]);
  const lines = existing
    .split(/\r?\n/)
    .filter((line) => ![...replacedKeys].some((key) => line.startsWith(`${key}=`)));
  const preserved = lines.join("\n").replace(/\n+$/, "");
  const additions = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  const content = [...(preserved ? [preserved] : []), ...additions].join("\n") + "\n";

  await writeFile(credentialsPath, content, { mode: 0o600 });
  await chmod(credentialsPath, 0o600);
}

export async function configureGoogleDriveClient(clientId: string): Promise<void> {
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error("That does not look like a Google Desktop OAuth client ID.");
  }

  const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const removeRefreshToken =
    previousClientId && previousClientId !== clientId
      ? ["GOOGLE_DRIVE_REFRESH_TOKEN"]
      : [];
  await saveLocalEnv({ GOOGLE_OAUTH_CLIENT_ID: clientId }, removeRefreshToken);
  process.env.GOOGLE_OAUTH_CLIENT_ID = clientId;
  if (removeRefreshToken.length > 0) {
    delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    cachedAccessToken = undefined;
  }
}

function finishOAuthCallback(
  attempt: PendingOAuth,
  callback: OAuthCallback,
): void {
  if (attempt.settled) {
    return;
  }
  attempt.settled = true;
  clearTimeout(attempt.timer);
  attempt.server.close();
  attempt.resolveCallback(callback);
}

export async function startGoogleDriveAuthorization(): Promise<{
  authorizationUrl: string;
  redirectUri: string;
}> {
  if (pendingOAuth) {
    throw new Error("A Google Drive authorization is already waiting for completion.");
  }

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");
  let resolveCallback!: (value: OAuthCallback) => void;
  const callback = new Promise<OAuthCallback>((resolve) => {
    resolveCallback = resolve;
  });
  let attempt!: PendingOAuth;

  const server = createServer((request, response) => {
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }

    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/" || url.searchParams.get("state") !== state) {
      response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Invalid OAuth callback. Return to the authorization flow.");
      return;
    }

    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'",
    });
    response.end(
      "<!doctype html><meta charset=utf-8><title>Google Drive authorization</title>" +
        "<p>Authorization response received. Return to VS Code.</p>",
    );
    finishOAuthCallback(
      attempt,
      error
        ? { error }
        : code
          ? { code }
          : { error: "Google returned no authorization code." },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not start the local Google OAuth callback listener.");
  }

  const redirectUri = `http://127.0.0.1:${address.port}`;
  attempt = {
    server,
    verifier,
    redirectUri,
    callback,
    resolveCallback,
    settled: false,
    timer: setTimeout(() => {
      finishOAuthCallback(attempt, { error: "Google authorization timed out." });
    }, oauthTimeoutMs),
  };
  pendingOAuth = attempt;

  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.search = new URLSearchParams({
    client_id: getClientId(),
    redirect_uri: redirectUri,
    response_type: "code",
    scope: driveScope,
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();

  return { authorizationUrl: authorizationUrl.toString(), redirectUri };
}

async function readJsonResponse(
  response: Response,
  operation: string,
): Promise<Record<string, unknown>> {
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
    const detail =
      typeof payload.error_description === "string"
        ? payload.error_description
        : typeof payload.error === "string"
          ? payload.error
          : text.slice(0, 500);
    throw new Error(`${operation} failed with HTTP ${response.status}: ${detail}`);
  }
  return payload;
}

function parseToken(payload: Record<string, unknown>): GoogleToken {
  if (
    typeof payload.access_token !== "string" ||
    !payload.access_token ||
    typeof payload.expires_in !== "number"
  ) {
    throw new Error("Google returned an incomplete OAuth token response.");
  }
  const token: GoogleToken = {
    accessToken: payload.access_token,
    expiresIn: payload.expires_in,
  };
  if (typeof payload.refresh_token === "string") {
    token.refreshToken = payload.refresh_token;
  }
  if (typeof payload.scope === "string" && !payload.scope.split(" ").includes(driveScope)) {
    throw new Error("Google OAuth did not grant the required Drive API scope.");
  }
  return token;
}

export async function completeGoogleDriveAuthorization(): Promise<{
  displayName: string;
  emailAddress: string;
}> {
  const attempt = pendingOAuth;
  if (!attempt) {
    throw new Error("No Google Drive authorization is waiting. Start the flow first.");
  }

  try {
    const result = await attempt.callback;
    if (result.error || !result.code) {
      throw new Error(`Google Drive authorization was not completed: ${result.error ?? "no code"}`);
    }
    const response = await fetch(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: getClientId(),
        code: result.code,
        code_verifier: attempt.verifier,
        grant_type: "authorization_code",
        redirect_uri: attempt.redirectUri,
      }),
    });
    const token = parseToken(
      await readJsonResponse(response, "Google OAuth token exchange"),
    );
    if (!token.refreshToken) {
      throw new Error(
        "Google did not return a refresh token. Authorize again and ensure offline access is enabled.",
      );
    }

    await saveLocalEnv({
      GOOGLE_OAUTH_CLIENT_ID: getClientId(),
      GOOGLE_DRIVE_REFRESH_TOKEN: token.refreshToken,
    });
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = token.refreshToken;
    cachedAccessToken = {
      value: token.accessToken,
      expiresAt: Date.now() + token.expiresIn * 1000,
    };
    return await verifyGoogleDriveConnection();
  } finally {
    if (pendingOAuth === attempt) {
      pendingOAuth = undefined;
    }
  }
}

async function refreshAccessToken(force = false): Promise<string> {
  if (!force && cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }
  const refreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
  if (!refreshToken) {
    throw new Error("Google Drive is not authorized. Complete OAuth authorization first.");
  }

  const response = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: getClientId(),
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  const token = parseToken(
    await readJsonResponse(response, "Google OAuth token refresh"),
  );
  if (token.refreshToken) {
    await saveLocalEnv({
      GOOGLE_OAUTH_CLIENT_ID: getClientId(),
      GOOGLE_DRIVE_REFRESH_TOKEN: token.refreshToken,
    });
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = token.refreshToken;
  }
  cachedAccessToken = {
    value: token.accessToken,
    expiresAt: Date.now() + token.expiresIn * 1000,
  };
  return token.accessToken;
}

async function driveApiFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const send = async (forceRefresh: boolean): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${await refreshAccessToken(forceRefresh)}`);
    return fetch(url, { ...init, headers });
  };

  let response = await send(false);
  if (response.status === 401) {
    await response.body?.cancel();
    cachedAccessToken = undefined;
    response = await send(true);
  }
  return response;
}

function parseGoogleApiError(
  payload: unknown,
  status: number,
  fallback: string,
): GoogleApiError {
  let message = fallback;
  const reasons: string[] = [];
  if (isRecord(payload) && isRecord(payload.error)) {
    if (typeof payload.error.message === "string") {
      message = payload.error.message;
    }
    if (Array.isArray(payload.error.errors)) {
      for (const detail of payload.error.errors) {
        if (isRecord(detail) && typeof detail.reason === "string") {
          reasons.push(detail.reason);
        }
      }
    }
    if (typeof payload.error.status === "string") {
      reasons.push(payload.error.status);
    }
  }
  return new GoogleApiError(message, status, reasons);
}

async function driveApiJson(
  url: string,
  init: RequestInit,
  operation: string,
): Promise<Record<string, unknown>> {
  const response = await driveApiFetch(url, init);
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    if (!response.ok) {
      throw new GoogleApiError(
        `${operation} failed with HTTP ${response.status}: ${text.slice(0, 500)}`,
        response.status,
        [],
      );
    }
    throw new Error(`${operation} returned invalid JSON.`);
  }
  if (!isRecord(payload)) {
    throw new Error(`${operation} returned an invalid response.`);
  }
  if (!response.ok) {
    throw parseGoogleApiError(payload, response.status, operation);
  }
  return payload;
}

function parseDriveFile(value: unknown): DriveFile {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.mimeType !== "string"
  ) {
    throw new Error("Google Drive returned incomplete file metadata.");
  }
  const file: DriveFile = {
    id: value.id,
    name: value.name,
    mimeType: value.mimeType,
  };
  if (Array.isArray(value.parents) && value.parents.every((parent) => typeof parent === "string")) {
    file.parents = value.parents;
  }
  if (typeof value.size === "string") {
    file.size = value.size;
  }
  if (typeof value.trashed === "boolean") {
    file.trashed = value.trashed;
  }
  if (typeof value.webViewLink === "string") {
    file.webViewLink = value.webViewLink;
  }
  return file;
}

async function getDriveFile(fileId: string): Promise<DriveFile> {
  const url = new URL(`${googleApiRoot}/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set("fields", "id,name,mimeType,parents,size,trashed,webViewLink");
  url.searchParams.set("supportsAllDrives", "true");
  return parseDriveFile(
    await driveApiJson(url.toString(), {}, "Google Drive file lookup"),
  );
}

async function getTargetFolder(
  destination: GoogleDriveDestination,
): Promise<DriveFile> {
  let current = await getDriveFile(destination.folderId);
  if (
    current.mimeType !== "application/vnd.google-apps.folder" ||
    current.trashed
  ) {
    throw new Error("The configured Drive destination is not an active folder.");
  }

  const names = [current.name];
  for (let depth = 0; current.parents?.length; depth++) {
    if (depth >= 20 || current.parents.length !== 1) {
      throw new Error("Could not safely verify the Drive destination's parent path.");
    }
    current = await getDriveFile(current.parents[0]!);
    if (current.trashed) {
      throw new Error("The configured Drive destination is inside a trashed folder.");
    }
    names.push(current.name);
  }

  names.reverse();
  const verifiedPath = names.slice(-destination.folderPath.length);
  if (
    verifiedPath.length !== destination.folderPath.length ||
    verifiedPath.some((name, index) => name !== destination.folderPath[index])
  ) {
    throw new Error(
      `The Drive folder ID does not resolve to ${destination.folderPath.join("/")}. No file was uploaded.`,
    );
  }
  return await getDriveFile(destination.folderId);
}

export async function verifyGoogleDriveConnection(): Promise<{
  displayName: string;
  emailAddress: string;
}> {
  const url = new URL(`${googleApiRoot}/about`);
  url.searchParams.set("fields", "user(displayName,emailAddress)");
  const payload = await driveApiJson(
    url.toString(),
    {},
    "Google Drive connection check",
  );
  if (
    !isRecord(payload.user) ||
    typeof payload.user.displayName !== "string" ||
    typeof payload.user.emailAddress !== "string"
  ) {
    throw new Error("Google Drive did not return the authenticated user's identity.");
  }
  return {
    displayName: payload.user.displayName,
    emailAddress: payload.user.emailAddress,
  };
}

async function getStagedVideo(localPath: string): Promise<{
  path: string;
  name: string;
  size: number;
  mimeType: string;
}> {
  const resolvedRoot = await realpath(stagingRoot);
  const resolvedPath = await realpath(localPath);
  const relativePath = relative(resolvedRoot, resolvedPath);
  const pathParts = relativePath.split(sep);
  if (
    relativePath.startsWith(`..${sep}`) ||
    relativePath === ".." ||
    pathParts.length !== 2 ||
    !pathParts[0]?.startsWith("video-report-")
  ) {
    throw new Error("Only a video downloaded to private report staging can be uploaded.");
  }

  const extension = extname(resolvedPath).toLowerCase();
  const mimeType =
    extension === ".mov"
      ? "video/quicktime"
      : extension === ".mp4"
        ? "video/mp4"
        : extension === ".m4v"
          ? "video/x-m4v"
          : undefined;
  if (!mimeType) {
    throw new Error("Only MOV, MP4, and M4V video files can be uploaded.");
  }

  const info = await stat(resolvedPath);
  if (!info.isFile() || info.size <= 0) {
    throw new Error("The staged video is missing or empty.");
  }
  return {
    path: resolvedPath,
    name: basename(resolvedPath),
    size: info.size,
    mimeType,
  };
}

async function readUploadError(response: Response, operation: string): Promise<Error> {
  const text = await response.text();
  let detail = text.slice(0, 500);
  try {
    const payload: unknown = JSON.parse(text);
    if (
      isRecord(payload) &&
      isRecord(payload.error) &&
      typeof payload.error.message === "string"
    ) {
      detail = payload.error.message;
    }
  } catch {
    // Keep the bounded response text when the upload endpoint returns non-JSON.
  }
  return new Error(`${operation} failed with HTTP ${response.status}: ${detail}`);
}

function getNextUploadOffset(range: string | null, total: number): number {
  if (!range) {
    return 0;
  }
  const match = /^bytes=0-(\d+)$/.exec(range);
  const lastByte = match?.[1] ? Number(match[1]) : Number.NaN;
  const next = lastByte + 1;
  if (!Number.isSafeInteger(next) || next <= 0 || next > total) {
    throw new Error("Google Drive returned an invalid resumable-upload range.");
  }
  return next;
}

async function queryUploadProgress(
  sessionUrl: string,
  total: number,
): Promise<{ offset: number; completed?: Record<string, unknown> }> {
  const response = await fetch(sessionUrl, {
    method: "PUT",
    headers: {
      "Content-Length": "0",
      "Content-Range": `bytes */${total}`,
    },
    body: new Uint8Array(),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 308) {
    return {
      offset: getNextUploadOffset(response.headers.get("Range"), total),
    };
  }
  if (response.ok) {
    const payload = await readJsonResponse(response, "Google Drive upload status check");
    return { offset: total, completed: payload };
  }
  throw await readUploadError(response, "Google Drive upload status check");
}

async function uploadResumable(video: {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}, folderId: string): Promise<string> {
  const startUrl = new URL("https://www.googleapis.com/upload/drive/v3/files");
  startUrl.searchParams.set("uploadType", "resumable");
  startUrl.searchParams.set("supportsAllDrives", "true");
  startUrl.searchParams.set("fields", "id,name,size,mimeType,webViewLink,parents");
  const startResponse = await driveApiFetch(startUrl.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": video.mimeType,
      "X-Upload-Content-Length": String(video.size),
    },
    body: JSON.stringify({
      name: video.name,
      mimeType: video.mimeType,
      parents: [folderId],
    }),
  });
  if (!startResponse.ok) {
    throw await readUploadError(startResponse, "Starting Google Drive resumable upload");
  }
  const sessionUrl = startResponse.headers.get("Location");
  if (!sessionUrl) {
    throw new Error("Google Drive did not return a resumable-upload URL.");
  }
  const parsedSessionUrl = new URL(sessionUrl);
  if (
    parsedSessionUrl.protocol !== "https:" ||
    !["www.googleapis.com", "upload.googleapis.com"].includes(parsedSessionUrl.hostname)
  ) {
    throw new Error("Google Drive returned an unexpected resumable-upload URL.");
  }

  const file = await open(video.path, "r");
  let offset = 0;
  let completed: Record<string, unknown> | undefined;
  let retriesAtOffset = 0;
  try {
    while (offset < video.size) {
      const requestOffset = offset;
      const length = Math.min(chunkSize, video.size - requestOffset);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, requestOffset);
      if (bytesRead !== length) {
        throw new Error("The staged video changed while it was being uploaded.");
      }

      let response: Response;
      try {
        response = await fetch(sessionUrl, {
          method: "PUT",
          headers: {
            "Content-Length": String(length),
            "Content-Range": `bytes ${requestOffset}-${requestOffset + length - 1}/${video.size}`,
          },
          body: buffer,
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        if (retriesAtOffset >= 3) {
          throw new Error(`Google Drive upload failed at byte ${requestOffset}.`, {
            cause: error,
          });
        }
        retriesAtOffset++;
        const progress = await queryUploadProgress(sessionUrl, video.size);
        if (progress.completed) {
          completed = progress.completed;
          offset = video.size;
          break;
        }
        if (progress.offset > requestOffset) {
          offset = progress.offset;
          retriesAtOffset = 0;
        }
        continue;
      }

      if (response.status === 308) {
        const nextOffset = getNextUploadOffset(
          response.headers.get("Range"),
          video.size,
        );
        if (nextOffset <= requestOffset) {
          if (retriesAtOffset >= 3) {
            throw new Error("Google Drive made no progress on the resumable upload.");
          }
          retriesAtOffset++;
        } else {
          offset = nextOffset;
          retriesAtOffset = 0;
        }
        continue;
      }
      if (!response.ok) {
        throw await readUploadError(response, "Uploading a Google Drive video chunk");
      }
      completed = await readJsonResponse(response, "Completing Google Drive upload");
      offset = video.size;
    }
  } finally {
    await file.close();
  }

  if (typeof completed?.id !== "string") {
    throw new Error("Google Drive completed the upload without returning a file ID.");
  }
  return completed.id;
}

async function fileExistsInTargetFolder(
  name: string,
  folderId: string,
): Promise<boolean> {
  const escapedName = name
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'");
  const url = new URL(`${googleApiRoot}/files`);
  url.searchParams.set(
    "q",
    `'${folderId}' in parents and name = '${escapedName}' and trashed = false`,
  );
  url.searchParams.set("pageSize", "1");
  url.searchParams.set("fields", "files(id)");
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  const payload = await driveApiJson(
    url.toString(),
    {},
    "Checking for a duplicate Google Drive filename",
  );
  if (!Array.isArray(payload.files)) {
    throw new Error("Google Drive returned an invalid file-list response.");
  }
  if (payload.files.length === 0) {
    return false;
  }
  if (!isRecord(payload.files[0]) || typeof payload.files[0].id !== "string") {
    throw new Error("Google Drive returned invalid file-list metadata.");
  }
  return true;
}

async function getUniqueDriveFileName(
  name: string,
  folderId: string,
): Promise<string> {
  if (!(await fileExistsInTargetFolder(name, folderId))) {
    return name;
  }
  const extension = extname(name);
  const stem = name.slice(0, -extension.length);
  for (let suffix = 1; suffix <= 100; suffix++) {
    const candidate = `${stem}_${suffix}${extension}`;
    if (!(await fileExistsInTargetFolder(candidate, folderId))) {
      return candidate;
    }
  }
  throw new Error(`Could not find a unique Drive filename for "${name}".`);
}

const playrixDomain = "playrix.com";

interface DrivePermission {
  id: string;
  type: string;
  role: string;
  domain?: string;
}

const readerRoles = new Set(["reader", "commenter", "writer", "fileOrganizer", "organizer", "owner"]);

async function listDrivePermissions(fileId: string): Promise<DrivePermission[]> {
  const url = new URL(`${googleApiRoot}/files/${encodeURIComponent(fileId)}/permissions`);
  url.searchParams.set("fields", "permissions(id,type,role,domain)");
  url.searchParams.set("supportsAllDrives", "true");
  const payload = await driveApiJson(url.toString(), {}, "Google Drive permission lookup");
  if (!Array.isArray(payload.permissions)) {
    throw new Error("Google Drive returned no permission list.");
  }
  return payload.permissions.filter(
    (permission): permission is DrivePermission =>
      isRecord(permission) &&
      typeof permission.id === "string" &&
      typeof permission.type === "string" &&
      typeof permission.role === "string",
  );
}

function hasPlayrixDomainAccess(permissions: DrivePermission[]): boolean {
  return permissions.some(
    (permission) =>
      permission.type === "domain" &&
      permission.domain === playrixDomain &&
      readerRoles.has(permission.role),
  );
}

/**
 * Grant "anyone at playrix.com with the link can view" on one file, per the
 * team's video-sharing regulation. Never grants public (anyone) access.
 */
export async function shareDriveFileWithPlayrix(fileId: string): Promise<{
  id: string;
  name: string;
  webViewLink: string;
  playrixAccess: "already-granted" | "granted";
}> {
  if (!/^[A-Za-z0-9_-]{10,256}$/.test(fileId)) {
    throw new Error("Invalid Google Drive file ID.");
  }
  const file = await getDriveFile(fileId);
  if (file.trashed || !file.mimeType.startsWith("video/")) {
    throw new Error(`Drive file ${fileId} is not an active video; sharing was not changed.`);
  }
  if (!file.webViewLink) {
    throw new Error(`Drive did not return a webViewLink for file ${fileId}.`);
  }
  if (hasPlayrixDomainAccess(await listDrivePermissions(fileId))) {
    return { id: file.id, name: file.name, webViewLink: file.webViewLink, playrixAccess: "already-granted" };
  }

  const url = new URL(`${googleApiRoot}/files/${encodeURIComponent(fileId)}/permissions`);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("sendNotificationEmail", "false");
  try {
    await driveApiJson(
      url.toString(),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "domain",
          domain: playrixDomain,
          role: "reader",
          allowFileDiscovery: false,
        }),
      },
      "Granting Playrix domain access",
    );
  } catch (error) {
    throw new Error(
      `Could not give everyone at ${playrixDomain} view access to ${file.name}: ${
        error instanceof Error ? error.message : "unknown error"
      }. The file is uploaded but its sharing is unchanged.`,
    );
  }
  if (!hasPlayrixDomainAccess(await listDrivePermissions(fileId))) {
    throw new Error(
      `Drive accepted the request, but ${file.name} still does not show view access for ${playrixDomain}.`,
    );
  }
  return { id: file.id, name: file.name, webViewLink: file.webViewLink, playrixAccess: "granted" };
}

export async function uploadVideoAndGetLink(localPath: string): Promise<{
  id: string;
  name: string;
  sizeBytes: number;
  webViewLink: string;
  playrixAccess: "already-granted" | "granted";
}> {
  const video = await getStagedVideo(localPath);
  const destination = getDriveDestination();
  await getTargetFolder(destination);
  const name = await getUniqueDriveFileName(video.name, destination.folderId);
  const fileId = await uploadResumable(
    { ...video, name },
    destination.folderId,
  );
  const uploaded = await getDriveFile(fileId);
  const sizeBytes = Number(uploaded.size);
  if (
    uploaded.name !== name ||
    !uploaded.parents?.includes(destination.folderId) ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes !== video.size
  ) {
    throw new Error(
      `Video was uploaded (file ID ${fileId}), but Drive metadata did not match the confirmed video or destination folder.`,
    );
  }

  if (!uploaded.webViewLink) {
    throw new Error(
      `Video was uploaded (file ID ${fileId}), but Drive did not return webViewLink.`,
    );
  }

  const shared = await shareDriveFileWithPlayrix(uploaded.id);
  return {
    id: uploaded.id,
    name: uploaded.name,
    sizeBytes,
    webViewLink: uploaded.webViewLink,
    playrixAccess: shared.playrixAccess,
  };
}
