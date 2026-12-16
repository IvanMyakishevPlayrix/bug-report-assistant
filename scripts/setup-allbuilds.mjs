import { chmod, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const credentialsPath = fileURLToPath(new URL("../.env.local", import.meta.url));
const allBuildsBase = "https://builds.playrix.com";

function askSecret(question) {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Run `npm run setup:allbuilds` in a terminal to enter the token securely.");
  }
  return new Promise((resolve, reject) => {
    let value = "";
    const previousRawMode = input.isRaw;
    process.stdout.write(question);
    input.setRawMode(true);
    input.resume();
    const finish = (error) => {
      input.off("data", onData);
      input.setRawMode(previousRawMode);
      input.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4) {
          finish(new Error("Setup cancelled."));
          return;
        }
        if (byte === 10 || byte === 13) {
          finish();
          return;
        }
        if (byte === 8 || byte === 127) value = value.slice(0, -1);
        else if (byte >= 32 && byte <= 126) value += String.fromCharCode(byte);
      }
    };
    input.on("data", onData);
  });
}

async function main() {
  process.stdout.write(
    "AllBuilds token setup\n" +
      "1. Open https://builds.playrix.com/allbuilds in your browser and sign in.\n" +
      "2. Open DevTools (Cmd+Option+I) → Application (Chrome) or Storage (Safari/Firefox) → Cookies → https://builds.playrix.com.\n" +
      "3. Copy the value of the `token` cookie and paste it below (input is hidden).\n" +
      "The token is stored only in this machine's .env.local. Never paste it into chat.\n\n",
  );
  const token = await askSecret("AllBuilds token: ");
  if (!token || /[\s"]/.test(token)) {
    throw new Error("A valid single-line AllBuilds token is required.");
  }

  const response = await fetch(`${allBuildsBase}/api/v2/sites/`, {
    headers: { "X-Access-Token": token, Accept: "application/json" },
    redirect: "manual",
  });
  if (response.status !== 200) {
    throw new Error(
      `AllBuilds rejected the token (HTTP ${response.status}). Sign in again and copy a fresh \`token\` cookie.`,
    );
  }

  let existing = "";
  try {
    existing = await readFile(credentialsPath, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const kept = existing
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("ALLBUILDS_TOKEN="));
  kept.push(`ALLBUILDS_TOKEN=${JSON.stringify(token)}`);
  await writeFile(credentialsPath, kept.join("\n") + "\n", { mode: 0o600 });
  await chmod(credentialsPath, 0o600);
  process.stdout.write(
    "AllBuilds token verified and saved to .env.local (mode 0600).\n" +
      "Restart the bug-report-assistant MCP server (/mcp) so it picks up the token.\n",
  );
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Setup failed"}\n`);
  process.exitCode = 1;
});
