---
name: bug-report-workflow
description: Run the staged Fishdom Enterprise bug-report workflow through chat, validating each step before continuing.
---

# Bug Report Workflow

Use this skill to assemble and submit a bug report through the chat. This is a chat-based workflow, not an instruction to build the macOS application. Do not start application development until the user explicitly asks after the manual workflow has been configured and validated.

The tooling project is standalone. Never use or modify the Fishdom game repository for this workflow.

## Order of work

Complete and validate one stage at a time. Show the result of each stage and wait for the user's confirmation before proceeding.

1. **Collect device files (requested step 2).** With the user's iOS device connected and unlocked, identify the Fishdom Enterprise bundle ID, then request its Documents directory with House Arrest `VendDocuments` and copy the two exact paths through AFC: `Documents/GameInfo.xml` and `Documents/Logs/log.txt`. Do not assume the app's bundle ID or that its container is accessible. If the device refuses access or either file is missing, explain the exact blocker and stop; do not silently substitute another file. Copy bytes as-is without opening, parsing, or summarizing their contents; verify the filenames and report their byte sizes. Preserve the originals.
2. **Upload and share the video (requested step 3).** Inspect video metadata only under the connected iPhone's `/DCIM` folder using AFC; do not enumerate unrelated media or read video contents during discovery. Identify the newest supported recording and copy it to private staging. After the user's one-time Google OAuth authorization, use Google Drive API v3 only: verify the exact `VideoAddQA/Fishdom/FD Иван Мякишев` folder by ID and parent path, upload resumably, create the `anyone`/`reader` permission, get `webViewLink`, and verify it with an unauthenticated request. The user explicitly authorized automatic public sharing for this workflow, so do not prompt again for each video. Report the video name, size, permission result, and link. If the Google Workspace administrator blocks public sharing, report the API error clearly and do not attempt a workaround.
3. **Draft and create the Asana task (requested step 4).** Turn the user's written or dictated description into a clear task draft that follows the bug-report example: <https://app.asana.com/1/656176460444/project/1203401329018544/task/1221374576706345?focus=true>. Use its structure: build/version and date, device dependency when known, reproduction steps, actual result (ФР), expected result (ОР), video link, and reproducibility. Attach the copied `GameInfo.xml` and `log.txt` without reading their contents. Create the task as the authenticated user and assign it to that same user so it appears in **My Tasks in Playrix** (GID `1204698004253123`). The separate example <https://app.asana.com/1/656176460444/project/1204698004253123/task/1221486139101821?focus=true> is only a reference for creator/assignee identity; do not copy its empty title or description. Show the complete bug-report draft and get approval before creating the task. After creation, verify its URL, creator, assignee, and attachments/links. If no authorized Asana MCP/API connection is available, stop and ask the user to connect one; never claim creation succeeded.
4. **Optional build lookup (requested step 1; always last).** Only after stages 1–3 are complete and verified, look up the relevant Fishdom iOS Enterprise build at <https://builds.playrix.com/allbuilds>. Report the build/version, link, and date in the user's requested format. This stage may be skipped.

## Integration and data safeguards

- Check which device, Drive, and Asana integrations are actually available in the current session before using them. A missing integration is a blocker to that operation, not permission to invent a result or expose credentials.
- The project MCP loads the Asana token and Google OAuth refresh token from the local, git-ignored `.env.local` file with owner-only permissions. Google Drive operations must use API v3; do not use Google Drive for desktop or GUI automation. The user approved the broad `drive` scope and automatic `anyone`/`reader` sharing after the initial OAuth authorization. Never request or store the OAuth client secret, print or log tokens, commit `.env.local`, or attempt to bypass Workspace sharing policies.
- Do not ask the user to paste access tokens or passwords into chat. Use an authorized connector or a user-approved secure authentication flow.
- Treat device logs, recordings, and game metadata as potentially sensitive. Do not upload, publish, or attach unconfirmed files. Do not place these artifacts or credentials in the project repository or its commits.
- Keep each stage's result explicit: what was found or created, what was verified, and what remains blocked. Never proceed past a failed validation.

## Development boundary

The user wants the manual chat workflow configured before an application is built. Keep this repository limited to workflow setup until the user explicitly requests the app. When later implementing a stage, make a focused change, run the relevant validation, show the result, and commit only after the user has checked that stage. Never commit bug-report artifacts, secrets, or device data.
