import { chmod, readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const credentialsPath = fileURLToPath(new URL("../.env.local", import.meta.url));

async function ask(question) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (await prompt.question(question)).trim();
  } finally {
    prompt.close();
  }
}

function askSecret(question) {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Run `npm run setup` in a terminal to enter the Asana token securely.");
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
      process.stdout.write("\n");
      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    };

    const onData = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3) {
          finish(new Error("Setup cancelled."));
          return;
        }
        if (byte === 4) {
          finish(new Error("Setup cancelled."));
          return;
        }
        if (byte === 10 || byte === 13) {
          finish();
          return;
        }
        if (byte === 8 || byte === 127) {
          value = value.slice(0, -1);
        } else if (byte >= 32 && byte <= 126) {
          value += String.fromCharCode(byte);
        }
      }
    };

    input.on("data", onData);
  });
}

function readExistingValue(contents, key) {
  const line = contents
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith(`${key}=`));
  if (!line) {
    return undefined;
  }
  const raw = line.slice(key.length + 1);
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return raw;
}

function parseDriveFolderId(value) {
  const input = value.trim();
  let folderId = input;
  if (/^https?:\/\//i.test(input)) {
    const url = new URL(input);
    if (url.hostname !== "drive.google.com") {
      throw new Error("Use a Google Drive folder URL or paste its ID.");
    }
    folderId =
      url.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1] ??
      url.searchParams.get("id") ??
      "";
  }
  if (!/^[A-Za-z0-9_-]{10,256}$/.test(folderId)) {
    throw new Error("Enter a valid Google Drive folder ID or folder URL.");
  }
  return folderId;
}

function validateDriveFolderPath(value) {
  const path = value.trim();
  const parts = path.split("/");
  if (
    path.length > 2048 ||
    /[\r\n\\\0]/.test(path) ||
    parts.length < 3 ||
    parts[0] !== "VideoAddQA" ||
    parts[1] !== "Fishdom" ||
    parts.some((part) => !part.trim() || part === "." || part === "..")
  ) {
    throw new Error("Use the full path `VideoAddQA/Fishdom/<your folder>`.");
  }
  return path;
}

async function askUntilValid(question, validate) {
  while (true) {
    const value = await ask(question);
    try {
      return validate(value);
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : "Invalid value"}\n`,
      );
    }
  }
}

async function saveLocalConfig(values) {
  let existing = "";
  try {
    existing = await readFile(credentialsPath, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }

  const previousClientId = readExistingValue(existing, "GOOGLE_OAUTH_CLIENT_ID");
  const previousRefreshToken = readExistingValue(
    existing,
    "GOOGLE_DRIVE_REFRESH_TOKEN",
  );
  const resetDriveAuthorization = Boolean(
    values.GOOGLE_OAUTH_CLIENT_ID &&
      previousRefreshToken &&
      previousClientId !== values.GOOGLE_OAUTH_CLIENT_ID,
  );
  const replacedKeys = new Set([
    ...Object.keys(values),
    ...(resetDriveAuthorization ? ["GOOGLE_DRIVE_REFRESH_TOKEN"] : []),
  ]);
  const lines = existing
    .split(/\r?\n/)
    .filter(
      (line) =>
        ![...replacedKeys].some((key) => line.startsWith(`${key}=`)),
    );
  const preserved = lines.join("\n").replace(/\n+$/, "");
  const additions = Object.entries(values).map(
    ([key, value]) => `${key}=${JSON.stringify(value)}`,
  );
  const contents =
    [...(preserved ? [preserved] : []), ...additions].join("\n") + "\n";

  await writeFile(credentialsPath, contents, { mode: 0o600 });
  await chmod(credentialsPath, 0o600);
  return resetDriveAuthorization;
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run `npm run setup` in an interactive terminal.");
  }

  process.stdout.write(
    "Bug Report Assistant setup\n" +
      "Create a personal access token in your Asana Developer Console and locate your company-shared Drive folder first.\n" +
      "The Asana token is entered without echo and stored only in this machine's .env.local.\n\n",
  );

  const token =
    process.env.ASANA_ACCESS_TOKEN?.trim() || (await askSecret("Asana personal access token: "));
  if (!token || /[\r\n]/.test(token)) {
    throw new Error("A valid single-line Asana token is required.");
  }

  const folderId = await askUntilValid(
    "Your Google Drive folder URL or ID: ",
    parseDriveFolderId,
  );
  const folderPath = await askUntilValid(
    "Full folder path (VideoAddQA/Fishdom/<your folder>): ",
    validateDriveFolderPath,
  );

  const configureDriveApi =
    (await ask("Configure the optional local Drive API fallback? [y/N] "))
      .toLowerCase()
      .startsWith("y");
  const values = {
    ASANA_ACCESS_TOKEN: token,
    GOOGLE_DRIVE_FOLDER_ID: folderId,
    GOOGLE_DRIVE_FOLDER_PATH: folderPath,
  };
  if (configureDriveApi) {
    let clientId = "";
    while (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      clientId = await ask("Google OAuth Desktop client ID: ");
      if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
        process.stderr.write("Enter the public client ID for a Google Desktop OAuth app.\n");
      }
    }
    values.GOOGLE_OAUTH_CLIENT_ID = clientId;
  }

  const resetDriveAuthorization = await saveLocalConfig(values);
  if (resetDriveAuthorization) {
    process.stdout.write(
      "The saved Google client changed; the previous Drive authorization was cleared.\n",
    );
  }

  process.stdout.write(
    "\nConfiguration saved to .env.local with owner-only permissions.\n" +
      `Drive destination: ${folderPath}\n` +
      "Confirm that this folder already inherits the company's reader access; setup does not change sharing.\n" +
      "Next: run `npm test`, then `npm run check:asana`, and start the MCP server from VS Code.\n" +
      (configureDriveApi
        ? "After starting the server, complete the optional Drive OAuth flow with its start/complete authorization tools.\n"
        : "Drive API OAuth setup was skipped; the normal workflow does not require it, and LiteLLM is not required.\n"),
  );
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Setup failed"}\n`,
  );
  process.exitCode = 1;
});
