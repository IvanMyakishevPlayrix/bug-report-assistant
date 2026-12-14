# Bug Report Assistant MCP

A local MCP server for the chat-based bug-report workflow. The public `.mcp.json` contains no credentials. The local Asana token is stored in a git-ignored `.env.local` file with owner-only permissions.

## Current setup

The MCP server exposes a read-only Asana connection check and copies the two requested files from the connected iPhone. Google Drive video upload and Asana task creation in My Tasks are the remaining stages.

1. Install dependencies with `npm install`.
2. Transfer the existing `ASANA_ACCESS_TOKEN` environment variable to `.env.local` with `npm run setup:local-token`. The file is created with mode `0600`; the command never prints the token.
3. Run `npm test` to build and smoke-test the stdio MCP server, then `npm run check:asana` to verify the API connection.
4. With the iPhone unlocked and connected over USB, run `npm run check:ios` to copy `GameInfo.xml` and `Logs/log.txt` from the confirmed Enterprise app. The copy uses Apple's House Arrest `VendDocuments` service with AFC and does not parse the files. It requires Homebrew's `libimobiledevice` and `libplist`; it does not require `ifuse` or macFUSE.
5. Open this folder in VS Code and start the `bug-report-assistant` server from `.mcp.json`.

The setup script requires `ASANA_ACCESS_TOKEN` to already be available in the process environment. `.env.local` is plaintext on this Mac, is ignored by Git, and must never be committed or copied to GitHub. Do not paste the token into chat or a shell command.
