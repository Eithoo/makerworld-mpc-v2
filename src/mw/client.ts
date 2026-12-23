/**
 * Client for the MakerWorld API (`api.bambulab.com/v1`, the API behind makerworld.com and the
 * Bambu Handy app). The API is not documented by Bambu Lab; paths and fields can change.
 *
 * - Reading public data needs no token. With a token the same calls carry the account's view
 *   (liked, collected) and the `/my/…` paths and downloads work.
 * - Every call takes an AbortSignal and has a timeout.
 * - Requests are spaced out and repeated reads are cached: MakerWorld answers bursts with HTTP 429
 *   for the whole IP address, and after one the client stops calling for a while.
 * - Errors become `MakerWorldApiError`s whose message tells the model how to recover.
 * - The token never appears in messages, errors or logs.
 */
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sleep, withTimeout } from "../lib/abort.js";
import { TtlCache } from "../lib/cache.js";
import type {
  CategoryNode,
  CollectionHit,
  CommentHit,
  ContestDetail,
  ContestHit,
  CreatedCollection,
  CreatedComment,
  CreatedDraft,
  DesignCollections,
  DesignDetail,
  DesignHit,
  DownloadInfo,
  Draft,
  DraftExtInfo,
  GenerateModelIdRequest,
  GenerateModelIdResponse,
  HistoryHit,
  HomepageNav,
  Instance,
  MessageCount,
  MyCollections,
  MyProfile,
  MyRating,
  Page,
  PostHit,
  ProcessStatus,
  ProcessTask,
  ProfileFileResponse,
  QuerySliceRequest,
  QuerySliceResponse,
  SearchConfig,
  SlicerCompatibilityResponse,
  StartSliceRequest,
  StartSliceResponse,
  UploadUrls,
  UserHit,
  UserProfile,
  V3DraftCountResponse,
  V3DraftDetailResponse,
  V3DraftInfo,
  V3DraftType,
} from "./types.js";

export const DEFAULT_BASE_URL = "https://api.bambulab.com/v1";
export const SITE_URL = "https://makerworld.com";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MIN_INTERVAL_MS = 300;
/**
 * Requests per minute this process sends at most. MakerWorld publishes no limit; a burst of about
 * 30 searches within half a minute was answered with HTTP 429 for several minutes (2026-12).
 */
export const DEFAULT_MAX_PER_MINUTE = 30;
/** After an HTTP 429 no request goes out for this long. */
export const RATE_LIMIT_PAUSE_MS = 60_000;
/** Bounds for the pause after HTTP 429: `Retry-After: 0` must not lift it, a day must not stop the server. */
const MIN_RATE_LIMIT_PAUSE_MS = 5_000;
const MAX_RATE_LIMIT_PAUSE_MS = 15 * 60_000;

export class MakerWorldApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly details: unknown;
  constructor(status: number, path: string, message: string, details?: unknown) {
    super(message);
    this.name = "MakerWorldApiError";
    this.status = status;
    this.path = path;
    this.details = details;
  }
}

/** `Retry-After` in ms: delta seconds or an HTTP date. Undefined when missing or unreadable. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Exponential backoff with ±25 % jitter, so clients that failed together do not retry together. */
export function backoffMs(baseMs: number, attempt: number, random = Math.random): number {
  return Math.round(baseMs * 2 ** attempt * (0.75 + random() * 0.5));
}

export interface ThrottleOptions {
  /** Shortest gap between two requests in ms. */
  minIntervalMs?: number;
  /** Most requests started within any 60 seconds; 0 = no budget. */
  maxPerMinute?: number;
  /** A request that would wait longer than this for its turn fails instead. */
  maxWaitMs?: number;
  /**
   * File through which the pause after HTTP 429 is shared with the other server processes of this
   * computer (every MCP client starts its own, and MakerWorld blocks the whole IP address). Holds
   * only `{ "pausedUntil": <epoch ms> }`. Unset: the pause stays inside this process.
   */
  stateFile?: string;
  now?: () => number;
}

/** The request budget is used up and the wait for a free slot would be too long. */
export class ThrottleBusyError extends Error {
  constructor(
    readonly waitMs: number,
    readonly maxPerMinute: number,
  ) {
    super("request budget used up");
    this.name = "ThrottleBusyError";
  }
}

/**
 * Spaces requests to MakerWorld, keeps them within a budget per minute and remembers a rate-limit
 * answer. One instance is shared by all clients of a process, because MakerWorld limits by IP
 * address: a burst is answered with HTTP 429 for every caller behind that address, for minutes.
 */
export class Throttle {
  readonly minIntervalMs: number;
  readonly maxPerMinute: number;
  readonly maxWaitMs: number;
  readonly stateFile?: string;
  private readonly now: () => number;
  private next = 0;
  private pausedUntil = 0;
  /** Start times of the requests of the last minute (including reserved future slots), ascending. */
  private readonly starts: number[] = [];

  constructor(opts: ThrottleOptions = {}) {
    this.minIntervalMs = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    this.maxPerMinute = opts.maxPerMinute ?? DEFAULT_MAX_PER_MINUTE;
    this.maxWaitMs = opts.maxWaitMs ?? 20_000;
    this.stateFile = opts.stateFile;
    this.now = opts.now ?? Date.now;
  }

  /** Milliseconds until requests may go out again after a rate-limit answer (0 = now). */
  pausedFor(): number {
    this.readSharedPause();
    return Math.max(0, this.pausedUntil - this.now());
  }

  pause(ms: number): void {
    this.readSharedPause();
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
    this.writeSharedPause();
  }

  /** Takes over a longer pause another process wrote. A missing or broken file is no pause. */
  private readSharedPause(): void {
    if (!this.stateFile) return;
    try {
      const until = (JSON.parse(readFileSync(this.stateFile, "utf8")) as { pausedUntil?: unknown })
        .pausedUntil;
      if (typeof until !== "number" || !Number.isFinite(until)) return;
      // A file from elsewhere must not stop the server for longer than a 429 itself could.
      this.pausedUntil = Math.max(this.pausedUntil, Math.min(until, this.now() + MAX_RATE_LIMIT_PAUSE_MS));
    } catch {
      /* no shared pause */
    }
  }

  /** Written to a new file and renamed, so a reader never sees half a file. Errors are ignored. */
  private writeSharedPause(): void {
    if (!this.stateFile) return;
    const tmp = `${this.stateFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, `${JSON.stringify({ pausedUntil: this.pausedUntil })}\n`, { flag: "wx" });
      renameSync(tmp, this.stateFile);
    } catch {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* the folder itself is unusable */
      }
    }
  }

  /** Waits for this request's turn; throws ThrottleBusyError when the wait would be too long. */
  async turn(signal?: AbortSignal): Promise<void> {
    const now = this.now();
    let at = Math.max(now, this.next);
    if (this.maxPerMinute > 0) {
      while (this.starts.length && this.starts[0]! <= now - 60_000) this.starts.shift();
      const blocking = this.starts[this.starts.length - this.maxPerMinute];
      if (blocking !== undefined) at = Math.max(at, blocking + 60_000);
    }
    if (at - now > this.maxWaitMs) throw new ThrottleBusyError(at - now, this.maxPerMinute);
    this.next = at + this.minIntervalMs;
    if (this.maxPerMinute > 0) this.starts.push(at);
    if (at <= now) return;
    try {
      await sleep(at - now, signal);
    } catch (err) {
      this.release(at);
      throw err;
    }
  }

  /** Gives back the slot of a request that was cancelled while it waited. */
  private release(at: number): void {
    const i = this.starts.lastIndexOf(at);
    if (i >= 0) this.starts.splice(i, 1);
    if (this.next === at + this.minIntervalMs) this.next = at;
  }
}

export type CacheTtl = "short" | "medium" | "long";
const TTL_MS: Record<CacheTtl, number> = { short: 60_000, medium: 5 * 60_000, long: 60 * 60_000 };
const CACHE_BYTES = 48 * 1024 * 1024;

interface Cached {
  value: unknown;
  size: number;
}

/** Answers of read calls, kept for a short time. Shared by all clients of a process. */
export class ResponseCache {
  private readonly caches: Record<CacheTtl, TtlCache<Cached>>;
  constructor(maxBytes = CACHE_BYTES) {
    const make = (ttl: CacheTtl) =>
      new TtlCache<Cached>(TTL_MS[ttl], 2000, { maxWeight: maxBytes / 3, weigh: (c) => c.size });
    this.caches = { short: make("short"), medium: make("medium"), long: make("long") };
  }
  of(ttl: CacheTtl): TtlCache<Cached> {
    return this.caches[ttl];
  }
}

export interface MakerWorldClientOptions {
  /** Bambu Lab account token. Without it only public data is readable. */
  token?: string;
  baseUrl?: string;
  fetch?: FetchLike;
  /** Max retries for transient failures (5xx, network) of read calls. */
  retries?: number;
  userAgent?: string;
  timeoutMs?: number;
  throttle?: Throttle;
  cache?: ResponseCache;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Keep the answer of this GET for a while (per account). */
  cache?: CacheTtl;
}

export interface PageParams {
  offset?: number;
  limit?: number;
}

export interface SearchParams extends PageParams {
  /** Without a keyword the call lists models (of a category), as the site's "All models" page does. */
  keyword?: string;
  /** Category id. */
  categories?: number;
  orderBy?: string;
  /** 0 = 3D models, 1 = laser & cutting (2D) models. */
  designType?: number;
  licenses?: string[];
  designCreateSince?: number;
  devModelNames?: string;
  nozzleDiameters?: string;
  multiColor?: boolean;
  print_duration?: string;
  total_weight?: string;
  model_tag?: string;
}

/**
 * Hosts the presigned upload URLs of `/my/upload` may point to: Bambu Lab's own, and Amazon S3
 * buckets (seen live 2026-12-02: `or-cloud-makerworld-prod.s3.us-west-2.amazonaws.com`). Anything
 * else is refused before a byte is sent.
 */
const UPLOAD_HOSTS = [".bblmw.com", ".bambulab.com", ".bambulab.cn"];
const S3_HOST = /^[a-z0-9.-]+\.s3[.-](?:[a-z0-9-]+\.)*amazonaws\.com$/;

export function isUploadHost(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      (UPLOAD_HOSTS.some((h) => u.hostname.endsWith(h)) || S3_HOST.test(u.hostname))
    );
  } catch {
    return false;
  }
}

/** Where an uploaded file is served: the upload URL on the CDN host, without its signature. */
export function servedUrl(uploadUrl: string, cdnPrefix?: string): string {
  const u = new URL(uploadUrl);
  if (cdnPrefix) {
    try {
      const cdn = new URL(cdnPrefix);
      u.protocol = cdn.protocol;
      u.hostname = cdn.hostname;
      u.port = "";
    } catch {
      /* keep the upload host */
    }
  }
  u.search = "";
  return u.toString();
}

/** Uploads take longer than API calls: at least this long per file. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const isTimeout = (err: unknown) => (err as { name?: string })?.name === "TimeoutError";

const CONNECT_ERRORS = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
function neverConnected(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined, i = 0; e && i < 4; i++) {
    if (e.code && CONNECT_ERRORS.has(e.code)) return true;
    e = e.cause as typeof e;
  }
  return false;
}

/** Cloudflare's challenge page instead of an API answer. */
function isChallenge(contentType: string, body: string): boolean {
  return contentType.includes("text/html") && /just a moment|challenges\.cloudflare\.com/i.test(body);
}

export const LOGIN_HINT =
  "This needs a Bambu Lab account. Run `makerworld-mcp login` in a terminal (or set MAKERWORLD_TOKEN) and restart the server.";

function hintFor(status: number, authenticated: boolean, challenge: boolean): string {
  if (challenge)
    return status === 429
      ? "MakerWorld is rate limiting this server's IP address. Wait a minute before the next call and make fewer calls."
      : "MakerWorld's bot protection blocked this request. Wait a few minutes; if it keeps happening, this network cannot reach the MakerWorld API.";
  switch (status) {
    case 400:
      return "MakerWorld rejected the request. Check the ids and values.";
    case 401:
      return authenticated
        ? "The Bambu Lab token is invalid or expired (tokens last about three months). Run `makerworld-mcp login` again, or set a fresh MAKERWORLD_TOKEN."
        : LOGIN_HINT;
    case 403:
      return authenticated ? "The account has no access to this resource or action." : LOGIN_HINT;
    case 404:
      return "Not found. Check the id; the model, user or collection may be private or deleted.";
    case 429:
      return "MakerWorld's rate limit was hit. Wait a minute before the next call and make fewer calls.";
    default:
      return status >= 500 ? "MakerWorld had a temporary server error. Retry in a few seconds." : "";
  }
}

/** New in every process, so a `cacheScope` means nothing outside the process that made it. */
const SCOPE_SALT = randomBytes(16).toString("hex");
const SHARED_THROTTLE = new Throttle();
const SHARED_CACHE = new ResponseCache();

export class MakerWorldClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  /** The injected fetch. It adds no token, so it may be used for third-party requests. */
  readonly fetchImpl: FetchLike;
  /** Whether a token is set (it may still be expired). */
  readonly authenticated: boolean;
  /** "anon", or an HMAC keyed with the token: what an account fetched is never served to another. */
  readonly cacheScope: string;
  private readonly token: string | undefined;
  private readonly retries: number;
  private readonly userAgent: string;
  private readonly throttle: Throttle;
  private readonly cache: ResponseCache;

  constructor(opts: MakerWorldClientOptions = {}) {
    this.token = opts.token?.trim() || undefined;
    this.authenticated = !!this.token;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.cacheScope = this.token
      ? createHmac("sha256", this.token).update(`${SCOPE_SALT}\n${this.baseUrl}`).digest("hex").slice(0, 32)
      : "anon";
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.retries = opts.retries ?? 1;
    this.userAgent = opts.userAgent ?? "makerworld-mcp";
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.throttle = opts.throttle ?? SHARED_THROTTLE;
    this.cache = opts.cache ?? SHARED_CACHE;
  }

  /** Remove the token from any string (defence in depth for error messages). */
  scrub(text: string): string {
    return this.token ? text.split(this.token).join("[REDACTED]") : text;
  }

  private timeoutError(method: string, path: string, ms: number): MakerWorldApiError {
    return new MakerWorldApiError(
      0,
      path,
      `MakerWorld API ${method} ${path} did not answer within ${Math.round(ms / 1000)} seconds. MakerWorld may be slow or unreachable right now; retry in a minute.`,
    );
  }

  private rateLimited(path: string, waitMs: number): MakerWorldApiError {
    const secs = Math.max(1, Math.ceil(waitMs / 1000));
    return new MakerWorldApiError(
      429,
      path,
      `MakerWorld is rate limiting this server's IP address, so no request was sent. Retry in ${secs} second${secs === 1 ? "" : "s"} and make fewer calls.`,
    );
  }

  private budgetUsedUp(path: string, e: ThrottleBusyError): MakerWorldApiError {
    const secs = Math.max(1, Math.ceil(e.waitMs / 1000));
    return new MakerWorldApiError(
      429,
      path,
      `This server sends MakerWorld at most ${e.maxPerMinute} requests per minute (MakerWorld blocks IP addresses that send more), and that budget is used up, so no request was sent. Retry in ${secs} seconds and make fewer calls.`,
    );
  }

  async request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    const method = opts.method ?? "GET";
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
    if (opts.cache && method === "GET") {
      const cached = await this.cache
        .of(opts.cache)
        .getOrSet(
          `${this.cacheScope}\n${url.href}`,
          (signal) => this.send(method, path, url, { ...opts, signal }),
          opts.signal,
        );
      return cached.value as T;
    }
    return (await this.send(method, path, url, opts)).value as T;
  }

  /** Forget the cached answers of a path (with any query) after a change, so the next read shows it. */
  forget(path: string): void {
    // Keys hold `URL.href`, which normalises the address (case of the host, default port).
    const prefix = `${this.cacheScope}\n${new URL(this.baseUrl + path).href}`;
    for (const ttl of ["short", "medium", "long"] as const) this.cache.of(ttl).deletePrefix(prefix);
  }

  private async send(method: string, path: string, url: URL, opts: RequestOptions): Promise<Cached> {
    const headers: Record<string, string> = {
      "User-Agent": this.userAgent,
      Accept: "application/json, */*",
      "X-BBL-Client-Type": "web",
      "X-BBL-Client-Version": "00.00.00.01",
      "X-BBL-App-Source": "makerworld",
      "X-BBL-Client-Name": "MakerWorld",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const idempotent = method === "GET";
    let attempt = 0;
    for (;;) {
      const paused = this.throttle.pausedFor();
      if (paused > 0) throw this.rateLimited(path, paused);
      try {
        await this.throttle.turn(opts.signal);
      } catch (err) {
        if (err instanceof ThrottleBusyError) throw this.budgetUsedUp(path, err);
        throw err;
      }
      // Another request may have been rate-limited while this one waited for its turn.
      const pausedNow = this.throttle.pausedFor();
      if (pausedNow > 0) throw this.rateLimited(path, pausedNow);
      const limit = withTimeout(opts.signal, timeoutMs);
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body, signal: limit.signal });
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        if (limit.timedOut()) throw this.timeoutError(method, path, timeoutMs);
        // A write that failed after it was sent may have happened, so only reads are repeated
        // (and writes whose connection was never made).
        if (attempt < this.retries && (idempotent || neverConnected(err))) {
          await sleep(backoffMs(400, attempt), opts.signal);
          attempt++;
          continue;
        }
        throw new MakerWorldApiError(
          0,
          path,
          `Could not reach the MakerWorld API (${this.scrub(String((err as Error)?.message ?? err))}). Check network connectivity and retry.`,
        );
      }
      if (res.status >= 500 && idempotent && attempt < this.retries) {
        await res.body?.cancel().catch(() => undefined);
        await sleep(backoffMs(500, attempt), opts.signal);
        attempt++;
        continue;
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok) {
        let details: unknown;
        let upstream = "";
        let challenge = false;
        try {
          const text = await res.text();
          challenge = isChallenge(contentType, text);
          if (!challenge) {
            try {
              details = JSON.parse(text);
              const d = details as { message?: string; error?: string };
              upstream = String(d.error ?? d.message ?? "");
            } catch {
              upstream = contentType.includes("text/html") ? "" : text.slice(0, 300);
            }
          }
        } catch {
          /* ignore */
        }
        if (res.status === 429) {
          // Not repeated: a burst limit for the whole IP only gets longer with more requests.
          const wanted = parseRetryAfter(res.headers.get("retry-after")) ?? RATE_LIMIT_PAUSE_MS;
          this.throttle.pause(Math.min(MAX_RATE_LIMIT_PAUSE_MS, Math.max(MIN_RATE_LIMIT_PAUSE_MS, wanted)));
        }
        const hint = hintFor(res.status, this.authenticated, challenge);
        throw new MakerWorldApiError(
          res.status,
          path,
          this.scrub(
            `MakerWorld API ${method} ${path} failed with HTTP ${res.status}${upstream ? `: ${upstream.trim().replace(/[.\s]+$/, "")}` : ""}.${hint ? ` ${hint}` : ""}`,
          ),
          details,
        );
      }
      if (res.status === 204) return { value: undefined, size: 0 };
      try {
        const text = await res.text();
        if (isChallenge(contentType, text))
          throw new MakerWorldApiError(
            403,
            path,
            `MakerWorld API ${method} ${path} answered with a bot-protection page. ${hintFor(403, this.authenticated, true)}`,
          );
        if (!text) return { value: undefined, size: 0 };
        try {
          return { value: JSON.parse(text), size: text.length };
        } catch {
          // A maintenance or error page with status 200 must not read as "nothing found".
          throw new MakerWorldApiError(
            502,
            path,
            `MakerWorld API ${method} ${path} answered with something that is not JSON (${contentType || "no content type"}). The service may be down or its API changed; retry later.`,
          );
        }
      } catch (err) {
        if (err instanceof MakerWorldApiError) throw err;
        if (limit.timedOut() || isTimeout(err)) throw this.timeoutError(method, path, timeoutMs);
        throw err;
      }
    }
  }

  // ---------------------------------------------------------------- models
  searchModels(p: SearchParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>("/search-service/select/design2", {
      query: {
        keyword: p.keyword,
        categories: p.categories,
        orderBy: p.orderBy,
        designType: p.designType,
        licenses: p.licenses?.join(","),
        designCreateSince: p.designCreateSince,
        devModelNames: p.devModelNames,
        nozzleDiameters: p.nozzleDiameters,
        multiColor: p.multiColor,
        print_duration: p.print_duration,
        total_weight: p.total_weight,
        model_tag: p.model_tag,
        offset: p.offset ?? 0,
        limit: p.limit ?? 20,
      },
      signal,
      cache: "short",
    });
  }
  /** Models of a homepage section (`Trending`, `category_400`, a campaign key). */
  navModels(navKey: string, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>("/search-service/select/design/nav", {
      query: { navKey, offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  homepageNav(signal?: AbortSignal) {
    return this.request<HomepageNav>("/search-service/homepage/nav", { signal, cache: "long" });
  }
  /** Sort orders and filter options of the search, as the site shows them. */
  searchConfig(signal?: AbortSignal) {
    return this.request<SearchConfig>("/search-service/cfg2", { signal, cache: "long" });
  }
  categories(signal?: AbortSignal) {
    return this.request<CategoryNode>("/design-service/design/category", { signal, cache: "long" });
  }
  design(id: number, signal?: AbortSignal) {
    return this.request<DesignDetail>(`/design-service/design/${id}`, { signal, cache: "medium" });
  }
  relatedModels(id: number, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>(`/search-service/design/${id}/relate`, {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 20, scene: 1 },
      signal,
      cache: "medium",
    });
  }
  /** `{contest: {...}}` with rules, prizes and awarded models. */
  contest(id: number, signal?: AbortSignal) {
    return this.request<ContestDetail>(`/operation-service/contest/${id}`, { signal, cache: "medium" });
  }
  remixes(id: number, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>(`/design-service/design/${id}/remixed`, {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "medium",
    });
  }
  /** `type`: 0 all, 1 comments, 2 ratings. `sort`: 3 top, 0 most liked, 1 newest, 2 most replies. */
  comments(designId: number, p: PageParams & { type?: number; sort?: number }, signal?: AbortSignal) {
    return this.request<Page<CommentHit>>("/comment-service/commentandrating", {
      query: { designId, offset: p.offset ?? 0, limit: p.limit ?? 20, type: p.type ?? 0, sort: p.sort ?? 3 },
      signal,
      cache: "short",
    });
  }

  // ---------------------------------------------------------------- people & collections
  userProfile(uid: number, signal?: AbortSignal) {
    return this.request<UserProfile>(`/design-user-service/user/profile/${uid}`, { signal, cache: "medium" });
  }
  searchUsers(keyword: string, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<UserHit>>("/search-service/search/user", {
      query: { keyword, offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  publishedDesigns(uid: number, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>(`/design-service/published/${uid}/design`, {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  userCollections(uid: number, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<CollectionHit>>(`/design-service/favorites/v2/list/${uid}`, {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  collectionDesigns(collectionId: number, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<DesignHit>>(`/design-service/favorites/${collectionId}/designs`, {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  searchCollections(keyword: string, p: PageParams & { orderBy?: string }, signal?: AbortSignal) {
    return this.request<Page<CollectionHit>>("/search-service/select/favorites", {
      query: { keyword, orderBy: p.orderBy, offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }

  // ---------------------------------------------------------------- contests & community
  contests(p: PageParams, signal?: AbortSignal) {
    return this.request<Page<ContestHit>>("/design-service/contest/list", {
      query: { offset: p.offset ?? 0, limit: p.limit ?? 10 },
      signal,
      cache: "medium",
    });
  }
  searchPosts(keyword: string, p: PageParams, signal?: AbortSignal) {
    return this.request<Page<PostHit>>("/community-service/post/search", {
      query: { keyword, offset: p.offset ?? 0, limit: p.limit ?? 20 },
      signal,
      cache: "short",
    });
  }
  // ---------------------------------------------------------------- account (needs a token)
  // Not cached: these are the account's own lists, and the user expects a change to show at once.

  /** Fails before any request when no token is set. */
  private mine<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    if (!this.authenticated) return Promise.reject(new MakerWorldApiError(401, path, LOGIN_HINT));
    return this.request<T>(path, opts);
  }
  private page(p: PageParams, def = 20) {
    return { offset: p.offset ?? 0, limit: p.limit ?? def };
  }

  myProfile(signal?: AbortSignal) {
    return this.mine<MyProfile>("/design-user-service/my/profile", { signal });
  }
  myLikes(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<DesignHit>>("/design-service/my/design/like", { query: this.page(p), signal });
  }
  myCollections(p: PageParams, signal?: AbortSignal) {
    return this.mine<MyCollections>("/design-service/my/favorites/listlite", {
      query: this.page(p, 50),
      signal,
    });
  }
  myHistory(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<HistoryHit>>("/design-service/my/design/history", { query: this.page(p), signal });
  }
  /** New models of the creators the account follows. */
  myFollowingFeed(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<DesignHit>>("/design-service/my/design/follow", { query: this.page(p), signal });
  }
  /** `type`: ALL, 3D or 2D. */
  myPublished(type: "ALL" | "3D" | "2D", p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<DesignHit>>("/design-service/my/publisheddesigns", {
      query: { type, ...this.page(p) },
      signal,
    });
  }
  myDrafts(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<DesignHit>>("/design-service/my/drafts", { query: this.page(p), signal });
  }
  /** Print profiles the account uploaded (to its own or other people's models). */
  myPrintProfiles(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<Instance>>("/design-service/my/instance/published", {
      query: this.page(p),
      signal,
    });
  }
  /** The account's ratings: given ones and print profiles that wait for one. */
  myRatings(p: PageParams, signal?: AbortSignal) {
    return this.mine<Page<MyRating>>("/comment-service/rating/my", { query: this.page(p), signal });
  }
  messageCount(signal?: AbortSignal) {
    return this.mine<MessageCount>("/user-service/my/message/count", { signal });
  }
  /** The collections of the account that contain a model. */
  designCollections(designId: number, signal?: AbortSignal) {
    return this.mine<DesignCollections>("/design-service/my/design/favoriteslist", {
      query: { designId },
      signal,
    });
  }

  /** A signed URL of a print profile's 3MF. Counts as a download at MakerWorld. */
  profileDownload(instanceId: number, signal?: AbortSignal) {
    return this.mine<DownloadInfo>(`/design-service/instance/${instanceId}/f3mf`, {
      query: { type: "download" },
      signal,
    });
  }
  /** A signed URL of one of the creator's model files (`key` = the file's `unikey`). */
  modelFileDownload(designId: number, key: string, signal?: AbortSignal) {
    return this.mine<DownloadInfo>(`/design-service/design/${designId}/model`, { query: { key }, signal });
  }

  // ---------------------------------------------------------------- account: changes
  // Method and path of each call are the website's own (read from its code, 2026-12).
  // Checked against a live account on 2026-12-02: like, follow and all collection calls. They
  // answer 200 with an empty body, except follow (`{needSubscriptionToast}`), the membership update
  // (`{total}`) and collection create (`{id, favorites}`). Posting a comment answers with the whole
  // comment (`id`, `content`, `user`, …) and needs no `message` field; deleting it with
  // `{commentId}` answers 200 with an empty body. Replies and rating update/delete were checked
  // live on the same day; a deleted rating is gone for good (no new one is offered for the profile).

  async setLike(designId: number, on: boolean, signal?: AbortSignal) {
    await this.mine(`/design-service/design/${designId}/like`, {
      method: on ? "POST" : "DELETE",
      body: { id: designId },
      signal,
    });
    this.forget(`/design-service/design/${designId}`);
  }
  async setFollow(uid: number, on: boolean, signal?: AbortSignal) {
    await this.mine(`/design-user-service/my/follow/${uid}`, {
      method: on ? "POST" : "DELETE",
      body: {},
      signal,
    });
    this.forget(`/design-user-service/user/profile/${uid}`);
  }
  /** Sets the complete list of the account's collections that contain the model. */
  async setDesignCollections(designId: number, favoritesIds: number[], signal?: AbortSignal) {
    await this.mine("/design-service/my/design/favoriteslist", {
      method: "PUT",
      body: { designId, favoritesIds },
      signal,
    });
    this.forget(`/design-service/design/${designId}`);
    this.forget("/design-service/favorites/");
  }
  async createCollection(c: { title: string; description?: string; status: number }, signal?: AbortSignal) {
    const made = await this.mine<CreatedCollection>("/design-service/my/favorites", {
      method: "POST",
      body: {
        title: c.title,
        status: c.status,
        description: c.description ?? "",
        cover: "",
        tags: [],
        setAsDefault: false,
      },
      signal,
    });
    this.forget("/design-service/favorites/");
    return made;
  }
  async updateCollection(
    id: number,
    c: { title?: string; description?: string; status?: number },
    signal?: AbortSignal,
  ) {
    await this.mine(`/design-service/my/favorites/${id}`, { method: "PUT", body: c, signal });
    this.forget("/design-service/favorites/");
  }
  async deleteCollection(id: number, signal?: AbortSignal) {
    await this.mine(`/design-service/my/favorites/${id}`, { method: "DELETE", body: {}, signal });
    this.forget("/design-service/favorites/");
  }
  async postComment(designId: number, content: string, signal?: AbortSignal) {
    const res = await this.mine<CreatedComment>("/comment-service/comment", {
      method: "POST",
      body: { designId, content, images: [] },
      signal,
    });
    this.forget("/comment-service/commentandrating");
    return res;
  }
  async replyToComment(commentId: number, content: string, signal?: AbortSignal) {
    const res = await this.mine<CreatedComment>(`/comment-service/comment/${commentId}/reply`, {
      method: "POST",
      body: { content, images: [], atCommentId: 0 },
      signal,
    });
    this.forget("/comment-service/commentandrating");
    return res;
  }
  async deleteComment(commentId: number, signal?: AbortSignal) {
    await this.mine(`/comment-service/comment/${commentId}`, {
      method: "DELETE",
      body: { commentId },
      signal,
    });
    this.forget("/comment-service/commentandrating");
  }
  async updateRating(
    ratingId: number,
    r: { score: number; content: string; successPrinted: boolean },
    signal?: AbortSignal,
  ) {
    const res = await this.mine<MyRating>(`/comment-service/rating/${ratingId}`, {
      method: "PUT",
      body: { ...r, images: [], ratingExtension: { lowScoreDetails: [] } },
      signal,
    });
    this.forget("/comment-service/commentandrating");
    return res;
  }
  async deleteRating(ratingId: number, signal?: AbortSignal) {
    await this.mine(`/comment-service/rating/${ratingId}`, { method: "DELETE", body: { ratingId }, signal });
    this.forget("/comment-service/commentandrating");
  }

  // ---------------------------------------------------------------- account: drafts and uploads
  // Read from the website's code on 2026-12-02 (draft form and upload helpers): presigned URLs from
  // `/my/upload`, a PUT of the bytes, `/my/process-files` for pictures, then the draft calls. The
  // website saves a draft by sending the whole form, so `updateDraft` takes the complete draft.

  /** Presigned PUT URLs for up to 20 file names (the website's batch size). */
  uploadUrls(fileNames: string[], signal?: AbortSignal) {
    return this.mine<UploadUrls>("/design-user-service/my/upload", {
      method: "POST",
      body: { useType: "makerworld/model", fileNames },
      signal,
    });
  }

  /**
   * Sends a file to a presigned upload URL. The URL carries its own signature: no token is sent,
   * and only Bambu Lab and S3 hosts are accepted.
   */
  async putFile(
    url: string,
    body: Blob,
    file: { name: string; contentType: string },
    signal?: AbortSignal,
  ): Promise<void> {
    if (!isUploadHost(url))
      throw new MakerWorldApiError(
        502,
        "",
        "MakerWorld answered with an upload address outside Bambu Lab's file servers; nothing was uploaded.",
      );
    const ms = Math.max(this.timeoutMs, UPLOAD_TIMEOUT_MS);
    const limit = withTimeout(signal, ms);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "PUT",
        headers: {
          "Content-Type": file.contentType,
          "Content-Disposition": `attachment; filename="${encodeURIComponent(file.name)}"`,
        },
        body,
        redirect: "error",
        signal: limit.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const errObj = err as { cause?: { code?: string }; code?: string };
      const code = errObj?.cause?.code ?? errObj?.code;
      throw new MakerWorldApiError(
        0,
        "",
        limit.timedOut()
          ? `Uploading ${file.name} took longer than ${Math.round(ms / 60_000)} minutes. Check the connection and retry.`
          : `Could not upload ${file.name}${code ? ` (${code})` : ""}. Check network connectivity and retry.`,
      );
    }
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok)
      throw new MakerWorldApiError(
        res.status,
        "",
        `The file server refused ${file.name} with HTTP ${res.status}. Upload links are valid for a short time only; retry.`,
      );
  }

  /** Lets MakerWorld process uploaded pictures (the website does this for every image). */
  processFiles(uploadUrls: string[], signal?: AbortSignal) {
    return this.mine<ProcessTask>("/design-user-service/my/process-files", {
      method: "POST",
      body: { source: "makerworld", files: uploadUrls.map((url) => ({ s3Url: { url } })), options: [1] },
      signal,
    });
  }
  processStatus(taskId: string | number, signal?: AbortSignal) {
    return this.mine<ProcessStatus>("/design-user-service/my/process-files", {
      query: { taskId },
      signal,
    });
  }

  draft(id: number, signal?: AbortSignal) {
    return this.mine<Draft>(`/design-service/my/draft/${id}`, { signal });
  }
  createDraft(draft: Draft, signal?: AbortSignal) {
    return this.mine<CreatedDraft>("/design-service/my/draft", { method: "POST", body: draft, signal });
  }
  async updateDraft(id: number, draft: Draft, signal?: AbortSignal) {
    await this.mine(`/design-service/my/draft/${id}`, { method: "PUT", body: draft, signal });
  }
  /** Hands the draft to MakerWorld's review; after it the model is public. */
  async submitDraft(id: number, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/draft/${id}/submit`, { method: "POST", body: {}, signal });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }
  async deleteDraft(id: number, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/draft/${id}`, { method: "DELETE", body: {}, signal });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }

  v3DraftCount(designId: number, draftType: V3DraftType, signal?: AbortSignal) {
    return this.mine<V3DraftCountResponse>("/design-service/my/design/draft/v3/count", {
      query: { designId, draftType },
      signal,
    });
  }
  openEditDraft(
    req: { designId: number; instanceId?: number; draftType: "editDesign" | "editInstance" },
    signal?: AbortSignal,
  ) {
    return this.mine<CreatedDraft>("/design-service/edit/my/design/draft", {
      method: "POST",
      body: req,
      signal,
    });
  }
  async draftDetail(id: number, signal?: AbortSignal): Promise<V3DraftInfo> {
    const res = await this.mine<V3DraftDetailResponse | V3DraftInfo | undefined>(
      `/design-service/my/draft/detail/${id}`,
      { signal },
    );
    return (res as V3DraftDetailResponse | undefined)?.draftInfo ?? (res as V3DraftInfo | undefined) ?? {};
  }
  updateV3Draft(draftId: number, draftExtInfo: DraftExtInfo, signal?: AbortSignal) {
    return this.mine<CreatedDraft>("/design-service/update/design/v3/draft", {
      method: "POST",
      body: { draftId, draftExtInfo },
      signal,
    });
  }
  async withdrawDraft(id: number, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/draft/${id}/withdraw`, { method: "POST", body: {}, signal });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }

  // ---------------------------------------------------------------- account: print profiles
  slicerCompatibility(devSettingName: string, signal?: AbortSignal) {
    return this.mine<SlicerCompatibilityResponse>("/iot-service/api/slicer/device/compatibility", {
      query: { dev_setting_name: devSettingName },
      signal,
      cache: "long",
    });
  }
  generateModelId(req: GenerateModelIdRequest, signal?: AbortSignal) {
    return this.mine<GenerateModelIdResponse>("/design-service/generate/design/modelid", {
      method: "POST",
      body: req,
      signal,
    });
  }
  async createV3Draft(
    req: { draftType: V3DraftType; originDesignId?: number; modelId: string; draftExtInfo: DraftExtInfo },
    signal?: AbortSignal,
  ) {
    const res = await this.mine<CreatedDraft>("/design-service/create/design/v3/draft", {
      method: "POST",
      body: req,
      signal,
    });
    if (req.originDesignId) this.forget(`/design-service/design/${req.originDesignId}`);
    return res;
  }
  startModelSlice(req: StartSliceRequest, signal?: AbortSignal) {
    return this.mine<StartSliceResponse>("/design-service/batch/my/model/slice", {
      method: "POST",
      body: req,
      signal,
    });
  }
  queryModelSlice(req: QuerySliceRequest, signal?: AbortSignal) {
    return this.mine<QuerySliceResponse>("/design-service/batch/my/model/query", {
      method: "POST",
      body: req,
      signal,
    });
  }
  async deletePrintProfile(instanceId: number, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/instance/${instanceId}`, {
      method: "DELETE",
      body: { id: instanceId },
      signal,
    });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }
  async removeThirdPartyProfile(instanceId: number, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/instance/${instanceId}/offlineByAuthor`, {
      method: "PUT",
      body: {},
      signal,
    });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }
  async setPrintProfileOnline(instanceId: number, online: boolean, signal?: AbortSignal, designId?: number) {
    await this.mine(`/design-service/my/instance/${instanceId}/${online ? "online" : "offline"}`, {
      method: "PUT",
      body: { id: instanceId },
      signal,
    });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }
  async setPrintProfileAuthorsChoice(
    instanceId: number,
    recommended: boolean,
    signal?: AbortSignal,
    designId?: number,
  ) {
    await this.mine(`/design-service/my/instance/${instanceId}/setting`, {
      method: "PUT",
      body: { authorsChoice: recommended ? 1 : -1 },
      signal,
    });
    if (designId) this.forget(`/design-service/design/${designId}`);
  }
  async reorderPrintProfiles(designId: number, instanceIds: number[], signal?: AbortSignal) {
    await this.mine(`/design-service/design/${designId}/instancesOrder`, {
      method: "PUT",
      body: { instanceIds },
      signal,
    });
    this.forget(`/design-service/design/${designId}`);
  }
  myProfileFile(instanceId: number, signal?: AbortSignal) {
    return this.mine<ProfileFileResponse>(`/design-service/my/instance/${instanceId}/profilefile`, {
      signal,
    });
  }
}
