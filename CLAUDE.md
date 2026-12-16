# Bug Report Assistant

Local MCP server (`bug-report-assistant`, configured in `.mcp.json`) for the chat-based Fishdom Enterprise iOS bug-report workflow.

- When the user wants to file or assemble a bug report, use the `bug-report-workflow` skill (`.claude/skills/bug-report-workflow/SKILL.md`) and follow its stages in order.
- Credentials live only in the git-ignored `.env.local` (created by `npm run setup`). Never read, print, or commit it, and never ask the user to paste tokens into chat.
- Never commit `local-artifacts/`, device files, videos, or other bug-report data.
- Commands: `npm test` (build + smoke test), `npm run check:asana`, `npm run check:ios`.
