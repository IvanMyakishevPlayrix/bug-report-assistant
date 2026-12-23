---
name: bug-report-workflow
description: Run the staged Fishdom Enterprise bug-report workflow through chat, validating each step before continuing.
---

# Bug Report Workflow

Use this skill to assemble and submit a bug report through the chat. This is a chat-based workflow, not an instruction to build the macOS application. Do not start application development until the user explicitly asks after the manual workflow has been configured and validated.

The tooling project is standalone. Never use or modify the Fishdom game repository for this workflow.

## Order of work

Complete and validate stages in order. Do not ask for separate confirmation to upload a valid current-day video unless the user explicitly says there is no video. Do not manually change video-file sharing permissions; rely on the target folder's inherited company access. Do not ask for approval of the Asana task draft: once the required report fields are present and the build is resolved in AllBuilds, create the task automatically, then show the result. Ask only when required information is missing or ambiguous (missing steps/ФР/reproducibility, version conflict, several AllBuilds matches).

## First-time use

- This is a chat-based workflow, not an installed app, and currently supports **iOS only**. If the user has not configured the project, point them to the README prerequisites and `npm run setup`; never ask them to paste an Asana token or Google credentials into chat.
- Before handling a report, call `get_bug_report_settings` and `verify_asana_connection`. The first returns the configured per-user Drive folder without secrets; the second confirms which Asana account will own the task. If either configuration is missing, stop and guide the user through setup. The AllBuilds lookup needs `ALLBUILDS_TOKEN` (stored by `npm run setup:allbuilds` from the browser's `token` cookie on builds.playrix.com); if it is missing or expired, tell the user and point them to that command.
- The user must be signed in to Google Drive for Desktop with their Playrix Google account and have their configured company-shared folder available. Google OAuth is only for the optional local Drive API fallback; LiteLLM is not required for normal use.
- For device collection, have the user connect the iPhone to the Mac over USB, unlock it, accept “Trust This Computer” if shown, and keep it unlocked during collection. Android is not supported.
- Create each task in the authenticated user's **personal My Tasks** by assigning it to that user. No per-user Asana project URL is required; do not add tasks to a project unless the user explicitly asks.

1. **Collect device files (requested step 2).** With the user's iOS device connected and unlocked, identify the Fishdom Enterprise bundle ID, then request its Documents directory with House Arrest `VendDocuments` and copy the two exact paths through AFC: `Documents/GameInfo.xml` and `Documents/Logs/log.txt`. Do not assume the app's bundle ID or that its container is accessible. If the device refuses access or either file is missing, explain the exact blocker and stop; do not silently substitute another file. Copy bytes as-is; verify the filenames and byte sizes, then attach them to the approved Asana task without asking for a separate confirmation. Preserve the originals. Do not read, parse, or summarize file contents during collection. For build identification in step 3, inspect only the specific build/version fields in these files; inspect any other content only when the user explicitly asks.
2. **Collect and share the requested video (requested step 3).** Inspect only video metadata under the connected iPhone's `/DCIM` folder using AFC; do not enumerate unrelated media or read video contents during discovery. Identify the newest supported recording and check its timestamp against the current local date and time. If it is dated today locally and is not in the future, download it to private staging and upload without a separate confirmation. If its timestamp is in the future, report the error and stop; if its local date is not today, report the date and wait for the user's direction. Never change or reinterpret timestamps.

   First call `get_bug_report_settings` to read the user's configured Drive folder path and link; never assume another user's folder. If settings are missing, stop and guide the user to run `npm run setup`. Use the user's Google Drive for Desktop sync folder as the normal upload path. Put each new video in the configured folder; if the same filename already exists, choose a unique name rather than overwriting it. Use the normal Google Drive web interface to obtain the link and verify that the new cloud file appears; compare its size with the staged source when available. The configured folder must already inherit company reader access; rely on that folder-level access and do not recheck per-file permissions on every upload. Do not call `share_file`, open the browser to change permissions, or otherwise modify per-file sharing. If Drive sync/web upload cannot complete, use the local project's Drive API tool as the first fallback if `localDriveApiFallbackConfigured` is true; it must also rely on inherited folder access without changing or checking file permissions. Use LiteLLM `google_drive_readwrite` only if neither the normal Drive path nor the local Drive API fallback can complete the operation. If all available paths fail, report the exact result and stop; do not claim upload succeeded. Never attempt to bypass Workspace policy.

   When the user requests a photo instead of a video, download it to private staging and attach it directly to the Asana task; do not send photos to Drive unless asked.
3. **Draft and create the Asana task (requested step 4).** Preserve the user's task-title convention: usually a supplied prefix such as `IDL.`, `TC.`, `TT.`, or `AA.`, followed by the feature name. Keep the issue description in the body unless the user includes it as part of the title; do not invent or replace a prefix. For dictated or speech-to-text input, correct obvious transcription errors and organize it as a concise, logically ordered test case. Preserve the user's meaning and technical details; rewrite only where the sequence or logic is broken, and do not routinely rephrase everything.

   Before drafting, ensure the report has reproduction steps, an actual result (`ФР`), and reproducibility. If any of these are missing or unclear, ask the user for the missing information before creating the task. Expected result (`ОР`) is optional: include it only if the user provided one, and do not ask for it when absent. If the user names a branch/version (for example `ver/1030`), compare it with the main application version in targeted `log.txt` and `GameInfo.xml` metadata; if they disagree, pause and ask which version to use. If no version is provided, determine it from those files. Every task must start with the build header taken from AllBuilds (https://builds.playrix.com/allbuilds); it is mandatory, never optional. Call `find_allbuilds_build` with the main app `Build Version` and app version as soon as they are known, and report its result. `create_bug_report_task` requires `buildVersion` and `appVersion`, resolves the exact Fishdom iOS Ent record itself, and writes the header:

   ```text
   [AllBuilds build name, e.g. Fishdom iOS Ent RC 1030 (no tests) (auto build)]
   Version [Build Version] [app version] - [AllBuilds link, e.g. https://builds.playrix.com/allbuilds/builds/325195?version=1461428]
   [AllBuilds push date and time, local, DD.MM.YYYY HH:MM]

   Не зависит от устройства

   1. ...
   2. ...

   ФР: ...

   ОР: ...                         [include only when provided]
   Видео                           [include only when a video is attached; the word itself links to the company-readable Drive video]

   Повторяется стабильно
   ```

   Search only the relevant build/version fields in `log.txt` and `GameInfo.xml`; do not dump or summarize unrelated diagnostics. Use the main app `Build Version` and app version, not an engine/asset `Build id` or hot-patch ID. Resolve the matching AllBuilds entry by filtering on the main build version, then verify its Fishdom platform/channel and app version before drafting. AllBuilds detail URLs use `/allbuilds/builds/{build_id}?version={version_id}`; both IDs are internal AllBuilds identifiers and are not derivable from the app build version or engine build ID, so never synthesize them. Copy the exact URL and build date/time from the matching record. If multiple records match or the channel/version cannot be verified, do not guess. If the AllBuilds lookup fails for any reason (token missing or expired, AllBuilds unreachable, no matching record, several matching records, missing fields), do not create the task and do not fill the header by hand: report the exact error to the user and how to fix it (for an expired token: `npm run setup:allbuilds`, then restart the MCP server with `/mcp`); when several records match, list them, ask which one to use, then pass its link as `allBuildsUrl` to `find_allbuilds_build` and `create_bug_report_task`. Fill the device dependency and report details only from the user's report. Include the `ОР:` line only when provided. Unless the user explicitly says there is no video, follow the video-upload flow and include a clickable hyperlink labeled exactly `Видео` in the task description, targeting the verified company-readable Drive URL. Use Asana's `html_notes` rich-text field; do not leave a bare URL or put the video link in a comment. A photo or screenshot does not count as a video. When the user provides a screenshot, try to place it in the task description/body; if inline placement is unavailable, attach it directly to the task, never as a comment, and report that it was attached rather than embedded. Attach the copied `GameInfo.xml` and `log.txt` without reading their contents unless the user asks for build details; if only build metadata is being checked, inspect targeted fields only. Create the task as the authenticated user and assign it to that same user so it appears in the authenticated user's personal **My Tasks**. Do not add a per-user project URL; the authenticated user's account determines their My Tasks. Create the task without asking for draft approval. After creation, verify its URL, creator, assignee, build header, and clickable video link, then show the result. If no authorized Asana MCP/API connection is available, stop and ask the user to connect one; never claim creation succeeded.

## Integration and data safeguards

- Check which device, Drive, and Asana integrations are actually available in the current session before using them. A missing integration is a blocker to that operation, not permission to invent a result or expose credentials.
- The project MCP loads the user's Asana token, Drive folder ID/path, and optional Google OAuth credentials from the local, git-ignored `.env.local` file with owner-only permissions. For this chat workflow, use Drive for Desktop sync and the normal Drive web interface first; the local Drive API is the first fallback and LiteLLM `google_drive_readwrite` is only a last resort. Rely on the configured folder's inherited company access; do not recheck permissions per file. Never modify individual file permissions or grant public internet access when the requested audience is Playrix. Never request or store the OAuth client secret, print or log tokens, commit `.env.local`, or attempt to bypass Workspace sharing policies.
- Do not ask the user to paste access tokens or passwords into chat. Use an authorized connector or a user-approved secure authentication flow.
- Treat device logs, recordings, and game metadata as potentially sensitive. Do not upload, publish, or attach unconfirmed files. Do not place these artifacts or credentials in the project repository or its commits.
- Keep each stage's result explicit: what was found or created, what was verified, and what remains blocked. Never proceed past a failed validation.

## Development boundary

The user wants the manual chat workflow configured before an application is built. Keep this repository limited to workflow setup until the user explicitly requests the app. When later implementing a stage, make a focused change, run the relevant validation, show the result, and commit only after the user has checked that stage. Never commit bug-report artifacts, secrets, or device data.
