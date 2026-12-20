/** Runtime configuration from environment variables. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_URL = "https://github.com/JohnnyTheTank/makerworld-mpc-v2";

export interface Config {
  /** Bambu Lab account token from `MAKERWORLD_TOKEN`. It stays on the user's computer. */
  token?: string;
  baseUrl?: string;
  instructions?: string;
  /** Where download_model writes files. */
  downloadDir: string;
  /**
   * Folders publish_model may upload files from (`MW_UPLOAD_DIR`, separated like PATH). Default:
   * the download folder, so a model following planted instructions cannot pick other files of this
   * computer. `/` (or a drive root) allows any file.
   */
  uploadDirs: string[];
  /** Largest file download_model keeps, in bytes (`MW_MAX_DOWNLOAD_MB`, default 1024 MB). */
  maxDownloadBytes: number;
  /** Where `makerworld-mcp login` keeps the token file. */
  configDir: string;
  /** Disallow the `user_confirmed` fallback: consequential actions need a client confirmation dialog. */
  requireElicitation: boolean;
  version: string;
  /** Timeout per MakerWorld API request in ms (`MW_REQUEST_TIMEOUT_MS`, default 30,000). */
  requestTimeoutMs?: number;
  /** Shortest gap between two requests to MakerWorld in ms (`MW_MIN_REQUEST_INTERVAL_MS`, default 300). */
  minRequestIntervalMs?: number;
  /** Most requests to MakerWorld per minute (`MW_MAX_REQUESTS_PER_MINUTE`, default 30; 0 = no budget). */
  maxRequestsPerMinute?: number;
}

/** A whole number ≥ `min` from the environment; anything else is ignored with a warning. */
function intEnv(name: string, raw: string | undefined, min: number): number | undefined {
  if (!raw?.trim()) return undefined;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= min) return n;
  console.error(
    `[makerworld-mcp] ${name}=${JSON.stringify(raw)} is not a whole number ≥ ${min}; ignoring it.`,
  );
  return undefined;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `MW_API_URL`: the token goes with every request, so only https, or plain http to this computer
 * (tests against a fake API). Anything else is ignored with a warning that does not repeat it.
 */
function apiUrlEnv(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const u = new URL(value);
    if (u.protocol === "https:" || (u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname))) return value;
  } catch {
    /* reported below */
  }
  console.error(
    "[makerworld-mcp] MW_API_URL must be an https:// address (or http://localhost for tests); ignoring it.",
  );
  return undefined;
}

/**
 * A path with a leading `~` resolved to the home directory. Hosts that start the server without a
 * shell (Claude Desktop, the MCPB bundle's default folder) pass `~/…` through unexpanded.
 */
export function expandHome(path: string | undefined): string | undefined {
  const value = path?.trim();
  if (!value) return undefined;
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(homedir(), value.slice(2));
  return value;
}

/** An unset setting a host left unreplaced (`${user_config.…}`) counts as empty. */
const unreplaced = (v: string | undefined) => v?.trim().replace(/^\$\{.*\}$/, "") || undefined;

/** `MW_UPLOAD_DIR`: one or more folders, separated like PATH (`:`, on Windows `;`). */
function uploadDirsEnv(raw: string | undefined): string[] | undefined {
  const dirs = (unreplaced(raw) ?? "")
    .split(delimiter)
    .map((d) => expandHome(d))
    .filter((d): d is string => !!d)
    .map((d) => resolve(d));
  return dirs.length ? dirs : undefined;
}

function packageRoot(): string {
  // Works from src/ (tsx) and dist/ (bundled).
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    try {
      readFileSync(resolve(dir, "package.json"));
      return dir;
    } catch {
      dir = resolve(dir, "..");
    }
  }
  return process.cwd();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const root = packageRoot();
  let version = "0.0.0";
  try {
    version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
  } catch {
    /* ignore */
  }
  const xdg = expandHome(env.XDG_CONFIG_HOME) ?? join(homedir(), ".config");
  const downloadDir = resolve(expandHome(env.MW_DOWNLOAD_DIR) ?? join(homedir(), "Downloads", "makerworld"));
  return {
    // `${user_config.…}`: a host that left an unset setting unreplaced. That is no token.
    token: unreplaced(env.MAKERWORLD_TOKEN),
    baseUrl: apiUrlEnv(env.MW_API_URL),
    instructions: env.MW_MCP_INSTRUCTIONS || undefined,
    downloadDir,
    uploadDirs: uploadDirsEnv(env.MW_UPLOAD_DIR) ?? [downloadDir],
    maxDownloadBytes: (intEnv("MW_MAX_DOWNLOAD_MB", env.MW_MAX_DOWNLOAD_MB, 1) ?? 1024) * 1024 * 1024,
    configDir: resolve(expandHome(env.MW_CONFIG_DIR) ?? join(xdg, "makerworld-mcp")),
    requireElicitation: env.MW_REQUIRE_ELICITATION === "true",
    version,
    requestTimeoutMs: intEnv("MW_REQUEST_TIMEOUT_MS", env.MW_REQUEST_TIMEOUT_MS, 1),
    minRequestIntervalMs: intEnv("MW_MIN_REQUEST_INTERVAL_MS", env.MW_MIN_REQUEST_INTERVAL_MS, 0),
    maxRequestsPerMinute: intEnv("MW_MAX_REQUESTS_PER_MINUTE", env.MW_MAX_REQUESTS_PER_MINUTE, 0),
  };
}
