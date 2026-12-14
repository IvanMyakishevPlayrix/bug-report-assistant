# Bug Report Assistant MCP

A local MCP server for the chat-based bug-report workflow. The public `.mcp.json` contains no credentials. Asana and Google Drive credentials are stored in the git-ignored `.env.local` file with owner-only permissions.

## Current setup

The MCP server exposes a read-only Asana connection check, copies the two requested files from the connected iPhone, finds and downloads its newest video recording, uses Google Drive API v3 to upload and share the video, and can create a verified Asana test task containing the video link. It can also upload a file from private staging directly to a task in Playrix My Tasks and verify the attachment.

1. Install dependencies with `npm install`.
2. Transfer the existing `ASANA_ACCESS_TOKEN` environment variable to `.env.local` with `npm run setup:local-token`. The file is created with mode `0600`; the command never prints the token.
3. Run `npm test` to build and smoke-test the stdio MCP server, then `npm run check:asana` to verify the API connection.
4. With the iPhone unlocked and connected over USB, run `npm run check:ios` to copy `GameInfo.xml` and `Logs/log.txt` from the confirmed Enterprise app. The copy uses Apple's House Arrest `VendDocuments` service with AFC and does not parse the files. It requires Homebrew's `libimobiledevice` and `libplist`; it does not require `ifuse` or macFUSE.
5. The MCP tools can inspect video metadata under the iPhone's `/DCIM` folder and copy only the newest supported recording after the user confirms its name, date, and size. Video contents are not read during discovery.
6. To enable Drive API access, enable the Google Drive API in a Google Cloud project, configure the OAuth consent screen, and create a **Desktop app** OAuth client. If the app is in testing mode, add the Google account as a test user. Pass only the public client ID to `configure_google_drive_client` (never provide the client secret). Call `start_google_drive_authorization`, open the returned URL once, complete consent, and call `complete_google_drive_authorization`.
7. Open this folder in VS Code and start the `bug-report-assistant` server from `.mcp.json`.

The first OAuth authorization is interactive; later refreshes are automatic. The refresh token is stored in the ignored `.env.local` file with owner-only permissions. Drive operations use API v3 only: verify the exact `VideoAddQA/Fishdom/FD Иван Мякишев` folder path, upload resumably, create an `anyone`/`reader` permission, get `webViewLink`, and test the link without authorization. The requested `drive` scope grants broad access to the user's Drive. If Workspace policy blocks public links, the tool reports the restriction and does not attempt a workaround.

The setup script requires `ASANA_ACCESS_TOKEN` to already be available in the process environment. `.env.local` is plaintext on this Mac, is ignored by Git, and must never be committed or copied to GitHub. Do not paste access tokens into chat or a shell command.
