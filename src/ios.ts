import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface CopiedIosFile {
  path: string;
  sizeBytes: number;
}

export interface LatestIosVideo {
  remotePath: string;
  modifiedAt: string;
  sizeBytes: number;
}

const helperPath = fileURLToPath(
  new URL("../build/ios-artifact-helper", import.meta.url),
);
const helperSourcePath = fileURLToPath(
  new URL("../scripts/ios-artifact-helper.c", import.meta.url),
);
const helperBuildScript = fileURLToPath(
  new URL("../scripts/build-ios-helper.sh", import.meta.url),
);

function getSingleConnectedDevice(): string {
  const output = execFileSync("idevice_id", ["-l"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const devices = output.split(/\s+/).filter(Boolean);

  if (devices.length !== 1) {
    throw new Error(
      devices.length === 0
        ? "No iOS device is connected over USB."
        : `Found ${devices.length} iOS devices; connect only the target device and retry.`,
    );
  }

  return devices[0]!;
}

function ensureHelperBuilt(): void {
  const needsBuild =
    !existsSync(helperPath) ||
    statSync(helperSourcePath).mtimeMs > statSync(helperPath).mtimeMs ||
    statSync(helperBuildScript).mtimeMs > statSync(helperPath).mtimeMs;
  if (!needsBuild) {
    return;
  }

  const build = spawnSync("sh", [helperBuildScript], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (build.error) {
    throw new Error("Could not start the iOS helper build.", {
      cause: build.error,
    });
  }
  if (build.status !== 0) {
    throw new Error(
      `Could not build the iOS helper: ${build.stderr.trim() || "build failed"}`,
    );
  }
}

function runHelper(args: string[]): string {
  ensureHelperBuilt();
  try {
    return execFileSync(helperPath, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const stderrValue =
      error instanceof Error && "stderr" in error ? error.stderr : undefined;
    const stderr =
      typeof stderrValue === "string"
        ? stderrValue.trim()
        : Buffer.isBuffer(stderrValue)
          ? stderrValue.toString("utf8").trim()
          : "";
    throw new Error(stderr || "The iOS helper failed.", { cause: error });
  }
}

export function listFishdomApps(): string[] {
  const device = getSingleConnectedDevice();
  const output = runHelper(["list", device]);
  return [...new Set(output.split(/\r?\n/).filter(Boolean))];
}

export async function copyIosBugFiles(
  bundleId: string,
): Promise<CopiedIosFile[]> {
  const device = getSingleConnectedDevice();
  const root = join(
    homedir(),
    "Library",
    "Application Support",
    "Bug Report Assistant",
    "staging",
  );
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);

  const destination = await mkdtemp(join(root, "ios-report-"));
  await chmod(destination, 0o700);

  try {
    runHelper(["copy", device, bundleId, destination]);
    const files = [
      join(destination, "GameInfo.xml"),
      join(destination, "Logs", "log.txt"),
    ];
    const copied = await Promise.all(
      files.map(async (path) => {
        const info = await stat(path);
        if (!info.isFile()) {
          throw new Error(`Expected a regular file at ${path}.`);
        }
        return { path, sizeBytes: info.size };
      }),
    );

    return copied;
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

function readLatestIosVideo(device: string): LatestIosVideo {
  const output = runHelper(["latest-video", device]);
  const [remotePath, modifiedAtText, sizeText, ...extra] = output.split("\t");
  if (!remotePath || !modifiedAtText || !sizeText || extra.length > 0) {
    throw new Error("The iOS helper returned invalid video metadata.");
  }

  const modifiedAtSeconds = Number(modifiedAtText);
  const sizeBytes = Number(sizeText);
  const modifiedAt = new Date(modifiedAtSeconds * 1000);
  if (
    !Number.isSafeInteger(modifiedAtSeconds) ||
    modifiedAtSeconds < 0 ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 0 ||
    Number.isNaN(modifiedAt.getTime())
  ) {
    throw new Error("The iOS helper returned invalid video metadata.");
  }

  return { remotePath, modifiedAt: modifiedAt.toISOString(), sizeBytes };
}

export function findLatestIosVideo(): LatestIosVideo {
  return readLatestIosVideo(getSingleConnectedDevice());
}

export async function downloadLatestIosVideo(
  expectedVideo: LatestIosVideo,
): Promise<CopiedIosFile> {
  const device = getSingleConnectedDevice();
  const currentVideo = readLatestIosVideo(device);
  if (
    currentVideo.remotePath !== expectedVideo.remotePath ||
    currentVideo.modifiedAt !== expectedVideo.modifiedAt ||
    currentVideo.sizeBytes !== expectedVideo.sizeBytes
  ) {
    throw new Error(
      "The newest iOS video changed since it was shown. Find and confirm the latest video again.",
    );
  }

  const pathParts = expectedVideo.remotePath.split("/");
  const filename = basename(expectedVideo.remotePath);
  if (
    !expectedVideo.remotePath.startsWith("/DCIM/") ||
    pathParts.some((part) => part === "." || part === "..") ||
    !/\.(mov|mp4|m4v)$/i.test(filename)
  ) {
    throw new Error("The selected video path is not a supported file under /DCIM.");
  }

  const root = join(
    homedir(),
    "Library",
    "Application Support",
    "Bug Report Assistant",
    "staging",
  );
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);

  const destination = await mkdtemp(join(root, "video-report-"));
  await chmod(destination, 0o700);
  const localPath = join(destination, filename);

  try {
    runHelper(["copy-video", device, expectedVideo.remotePath, localPath]);
    const info = await stat(localPath);
    if (!info.isFile() || info.size !== expectedVideo.sizeBytes) {
      throw new Error("The downloaded video does not match the confirmed metadata.");
    }
    return { path: localPath, sizeBytes: info.size };
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
