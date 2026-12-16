import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("Drive API fallback shares with the Playrix domain only and chooses a unique filename", async () => {
  const previousHome = process.env.HOME;
  const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const previousRefreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
  const previousFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const previousFolderPath = process.env.GOOGLE_DRIVE_FOLDER_PATH;
  const previousFetch = globalThis.fetch;
  const testHome = await mkdtemp(join(tmpdir(), "bug-report-drive-test-"));
  const requests = [];
  const folderId = "1J0_ohBRIn_QIG2HmRnhorHzW9dPM0Ajm";
  const videoBytes = Buffer.from("test");
  let granted = false;

  try {
    process.env.HOME = testHome;
    process.env.GOOGLE_OAUTH_CLIENT_ID = "123456-test.apps.googleusercontent.com";
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "test-refresh-token";
    process.env.GOOGLE_DRIVE_FOLDER_ID = folderId;
    process.env.GOOGLE_DRIVE_FOLDER_PATH =
      "VideoAddQA/Fishdom/FD Иван Мякишев";
    const {
      getGoogleDriveConfiguration,
      uploadVideoAndGetLink,
    } = await import("../dist/google-drive.js");
    const stagingFolder = join(
      testHome,
      "Library",
      "Application Support",
      "Bug Report Assistant",
      "staging",
      "video-report-test",
    );
    const videoPath = join(stagingFolder, "clip.MP4");
    await mkdir(stagingFolder, { recursive: true });
    await writeFile(videoPath, videoBytes);

    assert.deepEqual(getGoogleDriveConfiguration(), {
      folderId,
      folderPath: "VideoAddQA/Fishdom/FD Иван Мякишев",
      folderUrl: `https://drive.google.com/drive/folders/${folderId}`,
      localDriveApiFallbackConfigured: true,
    });

    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input.toString());
      const method = init.method ?? "GET";
      requests.push({ url, method, body: init.body });

      if (url.hostname === "oauth2.googleapis.com") {
        return Response.json({ access_token: "test-access-token", expires_in: 3600 });
      }
      if (url.pathname === "/drive/v3/files") {
        const query = url.searchParams.get("q") ?? "";
        return Response.json({
          files: query.includes("name = 'clip.MP4'") ? [{ id: "existing-file" }] : [],
        });
      }
      if (url.pathname === `/drive/v3/files/${folderId}`) {
        return Response.json({
          id: folderId,
          name: "FD Иван Мякишев",
          mimeType: "application/vnd.google-apps.folder",
          parents: ["fishdom-folder"],
        });
      }
      if (url.pathname === "/drive/v3/files/fishdom-folder") {
        return Response.json({
          id: "fishdom-folder",
          name: "Fishdom",
          mimeType: "application/vnd.google-apps.folder",
          parents: ["videoaddqa-folder"],
        });
      }
      if (url.pathname === "/drive/v3/files/videoaddqa-folder") {
        return Response.json({
          id: "videoaddqa-folder",
          name: "VideoAddQA",
          mimeType: "application/vnd.google-apps.folder",
        });
      }
      if (
        url.hostname === "www.googleapis.com" &&
        url.pathname === "/upload/drive/v3/files" &&
        method === "POST"
      ) {
        return new Response(null, {
          status: 200,
          headers: { Location: "https://www.googleapis.com/upload/session/test" },
        });
      }
      if (url.pathname === "/upload/session/test" && method === "PUT") {
        return Response.json({ id: "uploaded-file" });
      }
      if (url.pathname === "/drive/v3/files/uploaded-file/permissions") {
        if (method === "POST") {
          granted = true;
          return Response.json({ id: "perm-domain" });
        }
        return Response.json({
          permissions: [
            { id: "owner", type: "user", role: "owner" },
            ...(granted ? [{ id: "perm-domain", type: "domain", role: "reader", domain: "playrix.com" }] : []),
          ],
        });
      }
      if (url.pathname === "/drive/v3/files/uploaded-file") {
        return Response.json({
          id: "uploaded-file",
          name: "clip_1.MP4",
          mimeType: "video/mp4",
          parents: [folderId],
          size: String(videoBytes.length),
          webViewLink: "https://drive.google.com/file/d/uploaded-file/view",
        });
      }
      throw new Error(`Unexpected mocked request: ${method} ${url}`);
    };

    const uploaded = await uploadVideoAndGetLink(videoPath);

    assert.deepEqual(uploaded, {
      id: "uploaded-file",
      name: "clip_1.MP4",
      sizeBytes: videoBytes.length,
      webViewLink: "https://drive.google.com/file/d/uploaded-file/view",
      playrixAccess: "granted",
    });
    assert.ok(
      requests.some((request) =>
        (request.url.searchParams.get("q") ?? "").includes("name = 'clip_1.MP4'"),
      ),
    );
    const grants = requests.filter(
      (request) => request.url.pathname.endsWith("/permissions") && request.method === "POST",
    );
    assert.equal(grants.length, 1);
    assert.deepEqual(JSON.parse(grants[0].body), {
      type: "domain",
      domain: "playrix.com",
      role: "reader",
      allowFileDiscovery: false,
    });
    assert.equal(grants[0].url.searchParams.get("sendNotificationEmail"), "false");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    if (previousClientId === undefined) {
      delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    } else {
      process.env.GOOGLE_OAUTH_CLIENT_ID = previousClientId;
    }
    if (previousRefreshToken === undefined) {
      delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    } else {
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previousRefreshToken;
    }
    if (previousFolderId === undefined) {
      delete process.env.GOOGLE_DRIVE_FOLDER_ID;
    } else {
      process.env.GOOGLE_DRIVE_FOLDER_ID = previousFolderId;
    }
    if (previousFolderPath === undefined) {
      delete process.env.GOOGLE_DRIVE_FOLDER_PATH;
    } else {
      process.env.GOOGLE_DRIVE_FOLDER_PATH = previousFolderPath;
    }
    await rm(testHome, { recursive: true, force: true });
  }
});
