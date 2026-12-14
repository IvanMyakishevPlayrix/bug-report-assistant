---
name: bug-report-workflow
description: Run the staged Fishdom Enterprise bug-report workflow through chat, validating each step before continuing.
---

# Bug Report Workflow

Use this skill to assemble and submit a bug report through the chat. This is a chat-based workflow, not an instruction to build the macOS application. Do not start application development until the user explicitly asks after the manual workflow has been configured and validated.

The tooling project is standalone. Never use or modify the Fishdom game repository for this workflow.

## Order of work

Complete and validate one stage at a time. Show the result of each stage and wait for the user's confirmation before proceeding.

1. **Collect device files (requested step 2).** With the user's iOS device connected and unlocked, obtain `Documents/GameInfo.xml` and `Documents/Logs/log.txt` from the Fishdom Enterprise app using an available, authorized file-sharing method. Do not assume the app's bundle ID or that its container is accessible. If access is unavailable, explain the blocker and ask the user to enable/export the app's documents; do not silently substitute another file. Verify both exact filenames exist and are readable. Preserve the originals.
2. **Choose and share the video (requested step 3).** Identify the newest recording by its file timestamp and show its name, date, and size for confirmation. Upload only the confirmed video to the user's Drive folder: <https://drive.google.com/drive/folders/1J0_ohBRIn_QIG2HmRnhorHzW9dPM0Ajm>. Set link access to anyone only after confirming the selected video is appropriate for public link sharing. Verify the upload and permission, then report the share URL.
3. **Draft and create the Asana task (requested step 4).** Turn the user's written or dictated description into a clear task draft that follows the supplied example: <https://app.asana.com/1/656176460444/project/1203401329018544/task/1221374576706345?focus=true>. Include the confirmed `GameInfo.xml`, `log.txt`, and video link. Show the complete draft and get approval before creating the task in project `1203401329018544`. After creation, verify the task URL and that its attachments/links are present. If an Asana MCP/API connection is not available, stop and ask the user to connect one; never claim creation succeeded.
4. **Optional build lookup (requested step 1; always last).** Only after stages 1–3 are complete and verified, look up the relevant Fishdom iOS Enterprise build at <https://builds.playrix.com/allbuilds>. Report the build/version, link, and date in the user's requested format. This stage may be skipped.

## Integration and data safeguards

- Check which device, Drive, and Asana integrations are actually available in the current session before using them. A missing integration is a blocker to that operation, not permission to invent a result or expose credentials.
- Do not ask the user to paste access tokens or passwords into chat. Use an authorized connector or a user-approved secure authentication flow.
- Treat device logs, recordings, and game metadata as potentially sensitive. Do not upload, publish, or attach unconfirmed files. Do not place these artifacts or credentials in the project repository or its commits.
- Keep each stage's result explicit: what was found or created, what was verified, and what remains blocked. Never proceed past a failed validation.

## Development boundary

The user wants the manual chat workflow configured before an application is built. Keep this repository limited to workflow setup until the user explicitly requests the app. When later implementing a stage, make a focused change, run the relevant validation, show the result, and commit only after the user has checked that stage. Never commit bug-report artifacts, secrets, or device data.
