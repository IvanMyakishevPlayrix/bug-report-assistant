import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  buildBugReportHtmlNotes,
  buildBugReportNotes,
} from "../dist/asana.js";
import { parseLatestIosMediaMetadata } from "../dist/ios.js";
import { formatAllBuildsDate, selectAllBuildsRecord } from "../dist/allbuilds.js";

const header = {
  buildName: "Fishdom iOS Ent RC 1030 (no tests) (auto build)",
  buildVersion: "3790840",
  appVersion: "10.3.1",
  allBuildsUrl: "https://builds.playrix.com/allbuilds/builds/325195?version=1461428",
  buildDateTime: "14.12.2026 13:27",
};
const headerLines = [
  "Fishdom iOS Ent RC 1030 (no tests) (auto build)",
  "Version 3790840 10.3.1 - https://builds.playrix.com/allbuilds/builds/325195?version=1461428",
  "14.12.2026 13:27",
];

test("bug-report notes omit an unspecified expected result and absent video", () => {
  assert.equal(
    buildBugReportNotes({
      title: "Test report",
      deviceDependency: "Не зависит от устройства",
      steps: ["Открыть игру"],
      actualResult: "Игра зависает.",
      expectedResult: "",
      reproducibility: "Повторяется 3 из 3 попыток",
      hasVideo: false,
      ...header,
    }),
    [
      ...headerLines,
      "",
      "Не зависит от устройства",
      "",
      "1. Открыть игру",
      "",
      "ФР: Игра зависает.",
      "",
      "Повторяется 3 из 3 попыток",
    ].join("\n"),
  );
});

test("bug-report notes reject missing steps, actual result, or reproducibility", () => {
  const draft = {
    title: "Test report",
    deviceDependency: "Не зависит от устройства",
    steps: ["Открыть игру"],
    actualResult: "Игра зависает.",
    expectedResult: "",
    reproducibility: "Повторяется стабильно",
    ...header,
  };
  assert.throws(
    () => buildBugReportNotes({ ...draft, steps: [] }),
    /At least one non-empty reproduction step is required/,
  );
  assert.throws(
    () => buildBugReportNotes({ ...draft, actualResult: " " }),
    /actual result \(ФР\) is required/,
  );
  assert.throws(
    () => buildBugReportNotes({ ...draft, reproducibility: "" }),
    /reproducibility result is required/,
  );
});

test("bug-report notes include expected result and video only when present", () => {
  const videoUrl = "https://drive.google.com/file/d/example/view?x=1&y=2";
  const draft = {
    title: "Test report",
    deviceDependency: "Не зависит от устройства",
    steps: ["Открыть шахту", "Нажать апгрейд"],
    actualResult: "Кнопка недоступна.",
    expectedResult: "Шахта улучшается.",
    reproducibility: "Повторяется стабильно",
    hasVideo: true,
    videoUrl,
    ...header,
  };
  const notes = buildBugReportNotes(draft);

  assert.match(notes, /ОР: Шахта улучшается\./);
  assert.ok(notes.includes(`Видео: ${videoUrl}`));
  assert.match(notes, /1\. Открыть шахту\n2\. Нажать апгрейд/);
  assert.match(
    buildBugReportHtmlNotes(draft),
    /<a href="https:\/\/drive\.google\.com\/file\/d\/example\/view\?x=1&amp;y=2">Видео<\/a>/,
  );
  assert.throws(
    () => buildBugReportNotes({ ...draft, hasVideo: true, videoUrl: undefined }),
    /Google Drive video URL is required/,
  );
});

test("bug-report notes require the AllBuilds build header", () => {
  const draft = {
    title: "Test report",
    deviceDependency: "Не зависит от устройства",
    steps: ["Открыть игру"],
    actualResult: "Игра зависает.",
    expectedResult: "",
    reproducibility: "Повторяется стабильно",
    ...header,
  };
  assert.ok(buildBugReportNotes(draft).startsWith(headerLines.join("\n") + "\n\nНе зависит"));
  assert.match(
    buildBugReportHtmlNotes(draft),
    /<a href="https:\/\/builds\.playrix\.com\/allbuilds\/builds\/325195\?version=1461428">/,
  );
  for (const key of Object.keys(header)) {
    assert.throws(() => buildBugReportNotes({ ...draft, [key]: "" }), /build header is required/);
  }
  assert.throws(
    () => buildBugReportNotes({ ...draft, allBuildsUrl: "https://example.com/x" }),
    /builds\.playrix\.com/,
  );
  const { buildName, buildVersion, appVersion, allBuildsUrl, buildDateTime, ...bare } = draft;
  assert.ok(buildBugReportNotes({ ...bare, withoutBuildHeader: true }).startsWith("Не зависит"));
});

test("AllBuilds lookup selects only the exact Fishdom iOS Ent record", () => {
  const ios = {
    id: 325195,
    version_id: 1461428,
    name: "Fishdom iOS Ent RC 1030 (no tests) (auto build)",
    version_url: "https://builds.playrix.com/allbuilds/builds/325195?version=1461428",
    push_timestamp: 1797251273,
    bundle_version: "3790840 10.3.1",
    bundle_id: "com.plr-ent.fishdom",
    project: { name: "fishdom" },
    store: { name: "ios" },
    build_type: { name: "enterprise" },
  };
  const android = { ...ios, id: 1, bundle_version: "1003790840", store: { name: "gplay" } };
  const record = selectAllBuildsRecord([android, ios], "3790840", "10.3.1");
  assert.equal(record.name, ios.name);
  assert.equal(record.url, ios.version_url);
  assert.equal(record.buildDateTime, formatAllBuildsDate(1797251273));
  assert.throws(() => selectAllBuildsRecord([android], "3790840", "10.3.1"), /no Fishdom iOS Ent build/);
  assert.throws(
    () => selectAllBuildsRecord([ios, { ...ios, id: 2 }], "3790840", "10.3.1"),
    /2 Fishdom iOS Ent builds/,
  );
  const other = { ...ios, id: 2, version_url: "https://builds.playrix.com/allbuilds/builds/2?version=3" };
  assert.equal(
    selectAllBuildsRecord([ios, other], "3790840", "10.3.1", other.version_url).url,
    other.version_url,
  );
  assert.throws(
    () => selectAllBuildsRecord([ios, other], "3790840", "10.3.1", "https://builds.playrix.com/x"),
    /is not one of the Fishdom iOS Ent builds/,
  );
});

test("video metadata with a future timestamp is rejected", () => {
  const now = Date.parse("2026-12-15T14:30:00.000Z");
  assert.throws(
    () =>
      parseLatestIosMediaMetadata(
        "/DCIM/104APPLE/IMG_4880.MP4\t1798273548\t259494394",
        "video",
        now,
      ),
    /future timestamp/,
  );
  assert.equal(
    parseLatestIosMediaMetadata(
      "/DCIM/104APPLE/IMG_4886.MP4\t1797343909\t48365184",
      "video",
      now,
    ).remotePath,
    "/DCIM/104APPLE/IMG_4886.MP4",
  );
});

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
      "find_latest_ios_photo",
      "download_latest_ios_video",
      "download_latest_ios_photo",
      "get_bug_report_settings",
      "configure_google_drive_client",
      "start_google_drive_authorization",
      "complete_google_drive_authorization",
      "verify_google_drive_connection",
      "share_video_with_playrix",
      "upload_video_and_get_link",
      "create_video_test_task",
      "find_allbuilds_build",
      "create_bug_report_task",
      "attach_staged_file_to_asana_task",
    ]);
  } finally {
    await client.close();
  }
});
