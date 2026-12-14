import { chmod, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const token = process.env.ASANA_ACCESS_TOKEN;
if (!token || /[\r\n]/.test(token)) {
  throw new Error("A single-line ASANA_ACCESS_TOKEN must be available in the environment.");
}

const path = fileURLToPath(new URL("../.env.local", import.meta.url));
const contents = `ASANA_ACCESS_TOKEN=${JSON.stringify(token)}\n`;
await writeFile(path, contents, { mode: 0o600 });
await chmod(path, 0o600);
process.stdout.write("Asana token saved to the local .env.local file (mode 0600).\n");
