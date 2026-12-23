const allBuildsBase = "https://builds.playrix.com";
const site = "allbuilds";
const pageSize = 50;
const maxPages = 5;

export interface AllBuildsRecord {
  buildId: number;
  versionId: number;
  name: string;
  url: string;
  buildDateTime: string;
  branchName: string | null;
  bundleVersion: string;
}

interface RawBuild {
  id: number;
  version_id: number;
  name: string;
  version_url: string;
  push_timestamp?: number | null;
  timestamp?: number | null;
  branch_name?: string | null;
  bundle_version?: string | null;
  bundle_id?: string | null;
  is_visible?: boolean;
  project?: { name?: string } | null;
  store?: { name?: string } | null;
  build_type?: { name?: string } | null;
}

function getToken(): string {
  const token = process.env.ALLBUILDS_TOKEN;
  if (!token) {
    throw new Error(
      "AllBuilds token is not configured. Run `npm run setup:allbuilds` in the terminal, then restart the MCP server (/mcp).",
    );
  }
  return token;
}

export function formatAllBuildsDate(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isFishdomIosEnterprise(build: RawBuild): boolean {
  return (
    build.project?.name === "fishdom" &&
    build.store?.name === "ios" &&
    build.build_type?.name === "enterprise" &&
    build.bundle_id === "com.plr-ent.fishdom" &&
    build.is_visible !== false
  );
}

export function selectAllBuildsRecord(
  builds: RawBuild[],
  buildVersion: string,
  appVersion: string,
  allBuildsUrl?: string,
): AllBuildsRecord {
  const expected = `${buildVersion} ${appVersion}`;
  const versionMatches = builds.filter(
    (build) => isFishdomIosEnterprise(build) && build.bundle_version?.trim() === expected,
  );
  const selectedUrl = allBuildsUrl?.trim();
  const matches = selectedUrl
    ? versionMatches.filter((build) => build.version_url === selectedUrl)
    : versionMatches;
  if (selectedUrl && matches.length === 0 && versionMatches.length > 0) {
    throw new Error(
      `The AllBuilds link ${selectedUrl} is not one of the Fishdom iOS Ent builds with version "${expected}": ${versionMatches
        .map((build) => build.version_url)
        .join("; ")}.`,
    );
  }
  if (matches.length === 0) {
    throw new Error(
      `AllBuilds has no Fishdom iOS Ent build with version "${expected}". Check the build version or find the record manually at ${allBuildsBase}/allbuilds.`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `AllBuilds has ${matches.length} Fishdom iOS Ent builds with version "${expected}": ${matches
        .map(
          (build) =>
            `${build.name.trim()} [branch: ${build.branch_name ?? "unknown"}] (${build.version_url})`,
        )
        .join("; ")}. Ask the user which one to use, then pass its link as allBuildsUrl.`,
    );
  }
  const [build] = matches as [RawBuild];
  const timestamp = build.push_timestamp ?? build.timestamp;
  if (!timestamp || !build.version_url || !build.name) {
    throw new Error(
      `AllBuilds record ${build.id} is missing its name, link, or build date; cannot fill the build header.`,
    );
  }
  return {
    buildId: build.id,
    versionId: build.version_id,
    name: build.name.trim(),
    url: build.version_url,
    buildDateTime: formatAllBuildsDate(timestamp),
    branchName: build.branch_name ?? null,
    bundleVersion: expected,
  };
}

export async function findAllBuildsRecord(
  buildVersion: string,
  appVersion: string,
  allBuildsUrl?: string,
): Promise<AllBuildsRecord> {
  if (!/^\d+$/.test(buildVersion) || !/^\d+(\.\d+)*$/.test(appVersion)) {
    throw new Error(
      `Invalid build version "${buildVersion}" or app version "${appVersion}" for the AllBuilds lookup.`,
    );
  }
  const token = getToken();
  const builds: RawBuild[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const url = `${allBuildsBase}/api/v2/${site}/builds?page_number=${page}&page_size=${pageSize}&version=${encodeURIComponent(buildVersion)}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { "X-Access-Token": token, Accept: "application/json" },
        redirect: "manual",
      });
    } catch (error) {
      throw new Error(
        `AllBuilds is unreachable (${error instanceof Error ? error.message : "network error"}). Check the network/VPN.`,
      );
    }
    if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400)) {
      throw new Error(
        "The AllBuilds token has expired or was rejected. Run `npm run setup:allbuilds` with a fresh `token` cookie, then restart the MCP server (/mcp).",
      );
    }
    if (!response.ok) {
      throw new Error(`AllBuilds build search failed with HTTP ${response.status}.`);
    }
    const data: unknown = await response.json();
    if (!Array.isArray(data)) {
      throw new Error("AllBuilds returned an unexpected build-search response.");
    }
    builds.push(...(data as RawBuild[]));
    if (data.length < pageSize) {
      break;
    }
  }
  return selectAllBuildsRecord(builds, buildVersion, appVersion, allBuildsUrl);
}
