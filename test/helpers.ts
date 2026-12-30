/** Test harness: in-process MCP client against the real server factory with a fake MakerWorld API. */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { loadConfig } from "../src/config.js";
import { ResponseCache, Throttle } from "../src/mw/client.js";
import { createServer } from "../src/server.js";
import * as account from "./fixtures/account.js";
import * as data from "./fixtures/data.js";
import * as fx from "./fixtures/publish.js";

export type Route = (req: {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string;
  headers: Headers;
}) => Response | Promise<Response | undefined> | undefined;

export interface FakeApi {
  fetch: typeof fetch;
  calls: {
    method: string;
    path: string;
    query: URLSearchParams;
    body: string;
    auth: string | null;
    url: string;
  }[];
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Cloudflare's answer to a burst of requests: HTML, not JSON. */
export function challenge(status = 429): Response {
  return new Response("<html><title>Just a moment...</title>challenges.cloudflare.com</html>", {
    status,
    headers: { "content-type": "text/html; charset=UTF-8" },
  });
}

export function fakeApi(routes: Route[]): FakeApi {
  const calls: FakeApi["calls"] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v1/, "");
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({
      method,
      path,
      query: url.searchParams,
      body,
      auth: headers.get("authorization"),
      url: url.href,
    });
    for (const r of routes) {
      const res = await r({ method, path, query: url.searchParams, body, headers });
      if (res) return res;
    }
    return json({ code: 404, error: `no fake route for ${method} ${path}` }, 404);
  }) as typeof fetch;
  return { fetch: f, calls };
}

/** Routes that answer every public read with the fixtures. Put overrides before them. */
export const publicRoutes: Route[] = [
  ({ path }) => {
    if (path === "/search-service/select/design2") return json(data.searchPage);
    if (path === "/search-service/select/design/nav") return json(data.searchPage);
    if (path === "/search-service/homepage/nav") return json(data.homepageNav);
    if (path === "/search-service/cfg2") return json(data.searchConfig);
    if (path === "/design-service/design/category") return json(data.categories);
    if (path === "/design-service/design/40146") return json(data.design);
    if (/^\/search-service\/design\/\d+\/relate$/.test(path)) return json(data.searchPage);
    if (/^\/design-service\/design\/\d+\/remixed$/.test(path)) return json({ total: 0, hits: [] });
    if (path === "/comment-service/commentandrating") return json(data.commentsPage);
    if (path === "/design-user-service/user/profile/1001") return json(data.userProfile);
    if (path === "/search-service/search/user") return json(data.usersPage);
    if (/^\/design-service\/published\/\d+\/design$/.test(path)) return json(data.searchPage);
    if (/^\/design-service\/favorites\/v2\/list\/\d+$/.test(path)) return json(data.collectionsPage);
    if (/^\/design-service\/favorites\/\d+\/designs$/.test(path)) return json(data.searchPage);
    if (path === "/search-service/select/favorites") return json(data.collectionsPage);
    if (path === "/design-service/contest/list") return json(data.contestsPage);
    if (path === "/operation-service/contest/175") return json(data.contestDetail);
    if (path === "/community-service/post/search") return json(data.postsPage);
    return undefined;
  },
];

/** Where the fake API "hosts" files: a signed URL on MakerWorld's CDN. */
export const SIGNED_URL =
  "https://makerworld.bblmw.com/makerworld/model/US40146/instance/file.3mf?at=1&exp=2&key=k&uid=3&sig=SIGNATURE";

/**
 * The account's read endpoints. Like the real API they answer 401 without a token. Put them before
 * `publicRoutes`, and overrides before them.
 */
export const accountRoutes: Route[] = [
  ({ method, path, headers, query }) => {
    const mine = /\/my\/|\/rating\/my$|\/f3mf$|\/design\/\d+\/model$/.test(path);
    if (!mine) return undefined;
    if (headers.get("authorization") !== `Bearer ${account.TOKEN}`)
      return json({ code: 401, error: "Please log in to continue." }, 401);
    if (method !== "GET") return undefined;
    if (path === "/design-user-service/my/profile") return json(account.myProfile);
    if (path === "/user-service/my/message/count") return json(account.messageCount);
    if (path === "/design-service/my/design/like") return json(account.likes);
    if (path === "/design-service/my/favorites/listlite") return json(account.collections);
    if (path === "/design-service/my/design/history") return json(account.history);
    if (path === "/design-service/my/design/follow") return json(account.followingFeed);
    if (path === "/design-service/my/publisheddesigns") return json(account.published);
    if (path === "/design-service/my/drafts") return json(account.drafts);
    if (path === "/design-service/my/instance/published") return json(account.printProfiles);
    if (path === "/comment-service/rating/my") return json(account.ratings);
    if (path === "/design-service/my/design/favoriteslist")
      return json({ designId: Number(query.get("designId")), favoritesIds: [501] });
    if (/^\/design-service\/instance\/\d+\/f3mf$/.test(path))
      return json({ name: "Benchy A1.3mf", url: SIGNED_URL, highCompression: false });
    if (/^\/design-service\/design\/\d+\/model$/.test(path))
      return json({ name: "", url: SIGNED_URL.replace("file.3mf", "hull.stl"), highCompression: false });
    return undefined;
  },
  // The CDN: no API path, no token.
  ({ path }) =>
    path.startsWith("/makerworld/model/US40146/instance/")
      ? new Response("FILE-BYTES", { headers: { "content-length": "10" } })
      : undefined,
];

/**
 * Answers every change the way the real API does (seen live, 2026-12): 200 with an empty body,
 * except following a user, changing a model's collections and creating a collection. Put it after
 * `accountRoutes`.
 */
export const writeRoutes: Route = ({ method, path, body }) => {
  if (method === "GET") return undefined;
  if (method === "POST" && path.startsWith("/design-user-service/my/follow/"))
    return json({ needSubscriptionToast: false });
  if (path === "/design-service/my/design/favoriteslist") return json({ total: 202 });
  if (method === "POST" && path === "/design-service/my/favorites") {
    const { title, status } = JSON.parse(body) as { title?: string; status?: number };
    return json({ id: 777, favorites: { id: 777, title, status } });
  }
  return new Response("", { status: 200 });
};

export interface Upload {
  url: string;
  contentType: string | null;
  disposition: string | null;
  auth: string | null;
}

function uploadRoute(uploads: Upload[]): Route {
  return ({ method, path, body, headers, query }) => {
    if (method === "POST" && path === "/design-user-service/my/upload")
      return json(fx.uploadUrls(JSON.parse(body).fileNames));
    if (method === "PUT" && path.startsWith("/makerworld/model/")) {
      uploads.push({
        url: path,
        contentType: headers.get("content-type"),
        disposition: headers.get("content-disposition"),
        auth: headers.get("authorization"),
      });
      return new Response("", { status: 200 });
    }
    if (path === "/design-user-service/my/process-files")
      return method === "POST"
        ? json({ taskId: "task-1" })
        : json({ resultList: [{ status: query.get("taskId") ? "SUCCESS" : "" }] });
    return undefined;
  };
}

/** The draft service and the file server, with a draft that starts as `start`. */
export function draftRoutes(start: Record<string, unknown> = fx.draft) {
  const state = { draft: structuredClone(start) as Record<string, unknown>, uploads: [] as Upload[] };
  const uploads = uploadRoute(state.uploads);
  const route: Route = (req) => {
    const up = uploads(req);
    if (up) return up;
    const { method, path, body } = req;
    if (method === "POST" && path === "/design-service/my/draft") {
      state.draft = { ...JSON.parse(body), id: fx.DRAFT_ID };
      return json({ id: fx.DRAFT_ID });
    }
    if (path === `/design-service/my/draft/${fx.DRAFT_ID}`) {
      if (method === "GET") return json(state.draft);
      if (method === "PUT") state.draft = JSON.parse(body);
      return new Response("", { status: 200 });
    }
    if (method === "POST" && path === `/design-service/my/draft/${fx.DRAFT_ID}/submit`)
      return new Response("", { status: 200 });
    return undefined;
  };
  return { state, route };
}

/**
 * Stateful MakerWorld v3 edit-draft fake: opening `editDesign`, inspecting `draft/detail/{id}`,
 * saving `update/design/v3/draft`, submitting, withdrawing and deleting, plus file uploads.
 */
export function v3DraftRoutes(seed: Record<string, unknown> = fx.v3DraftInfo) {
  const state = { v3: structuredClone(seed) as Record<string, unknown>, uploads: [] as Upload[] };
  const uploads = uploadRoute(state.uploads);
  const draftId = Number(state.v3.draftId ?? fx.V3_DRAFT_ID);
  const route: Route = (req) => {
    const up = uploads(req);
    if (up) return up;
    const { method, path, body } = req;
    if (method === "GET" && path === `/design-service/my/draft/${draftId}`) {
      return json({
        id: draftId,
        designId: state.v3.designId ?? 0,
        title: state.v3.title ?? "",
        license: "",
        modelSource: "",
        modelFiles: [],
        designPictures: [],
      });
    }
    if (method === "GET" && path === "/design-service/my/design/draft/v3/count") {
      return json({
        countList: [
          { status: "Editing", count: 1 },
          { status: "Booking", count: 0 },
          { status: "Reviewing", count: 0 },
          { status: "Fail", count: 0 },
        ],
        editDraftId: draftId,
      });
    }
    if (method === "POST" && path === "/design-service/edit/my/design/draft") {
      return json({ id: draftId });
    }
    if (method === "GET" && path === `/design-service/my/draft/detail/${draftId}`) {
      return json({ draftInfo: state.v3 });
    }
    if (method === "POST" && path === "/design-service/update/design/v3/draft") {
      const parsed = JSON.parse(body) as { draftId: number; draftExtInfo: Record<string, unknown> };
      state.v3 = { ...state.v3, draftExtInfo: parsed.draftExtInfo };
      return json({ id: draftId });
    }
    if (method === "POST" && path === `/design-service/my/draft/${draftId}/submit`) {
      return json({});
    }
    if (method === "POST" && path === `/design-service/my/draft/${draftId}/withdraw`) {
      return new Response("", { status: 200 });
    }
    if (method === "DELETE" && path === `/design-service/my/draft/${draftId}`) {
      return new Response("", { status: 200 });
    }
    return undefined;
  };
  return { state, route };
}

/**
 * Stateful fake for `manage_print_profile`: IoT compatibility, cloud slice queue, newInstance/editInstance
 * drafts, own-model design ownership (`OWN_DESIGN_ID`), and direct profile endpoints.
 */
export function profileRoutes(opts: { sliceQueryResponses?: unknown[]; sliceStart?: unknown } = {}) {
  const state = {
    v3NewInstance: undefined as Record<string, unknown> | undefined,
    v3EditInstance: structuredClone(fx.thirdPartyInstanceDraftInfo) as Record<string, unknown>,
    sliceQueries: 0,
  };
  const route: Route = ({ method, path, body }) => {
    if (method === "GET" && path === `/design-service/design/${fx.OWN_DESIGN_ID}`) {
      return json({ ...data.design, id: fx.OWN_DESIGN_ID, designCreator: account.myProfile });
    }
    if (method === "GET" && path === "/iot-service/api/slicer/device/compatibility") {
      return json(fx.slicerCompat);
    }
    if (method === "POST" && path === "/design-service/generate/design/modelid") {
      return json({ modelId: fx.GENERATED_MODEL_ID });
    }
    if (method === "POST" && path === "/design-service/create/design/v3/draft") {
      state.v3NewInstance = JSON.parse(body) as Record<string, unknown>;
      return json({ id: fx.NEW_INSTANCE_DRAFT_ID });
    }
    if (method === "POST" && path === "/design-service/batch/my/model/slice") {
      return json(opts.sliceStart ?? { errCode: 0 });
    }
    if (method === "POST" && path === "/design-service/batch/my/model/query") {
      const parsed = JSON.parse(body) as {
        modelId?: string;
        requestList?: { bizType?: string; bizKey?: string }[];
      };
      const bizKey = parsed.requestList?.[0]?.bizKey ?? "k";
      const custom = opts.sliceQueryResponses?.[state.sliceQueries];
      state.sliceQueries++;
      if (custom) {
        if (typeof custom === "function")
          return json((custom as (k: string, m?: string) => unknown)(bizKey, parsed.modelId));
        return json(custom);
      }
      return json({
        errCode: 0,
        modelSliceEntityList: [
          { bizKey, status: "success", profileId: 777001, sliceResult: fx.sliceResultJson },
        ],
      });
    }
    if (method === "POST" && path === "/design-service/edit/my/design/draft") {
      const parsed = JSON.parse(body) as { draftType?: string };
      if (parsed.draftType === "editInstance") return json({ id: Number(state.v3EditInstance.draftId) });
      return undefined;
    }
    if (
      method === "GET" &&
      path === `/design-service/my/draft/detail/${Number(state.v3EditInstance.draftId)}`
    ) {
      return json({ draftInfo: state.v3EditInstance });
    }
    if (method === "POST" && path === "/design-service/update/design/v3/draft") {
      const parsed = JSON.parse(body) as { draftId: number; draftExtInfo: Record<string, unknown> };
      if (parsed.draftId === Number(state.v3EditInstance.draftId)) {
        state.v3EditInstance = { ...state.v3EditInstance, draftExtInfo: parsed.draftExtInfo };
        return json({ id: parsed.draftId });
      }
      return undefined;
    }
    if (method === "POST" && path === `/design-service/my/draft/${fx.NEW_INSTANCE_DRAFT_ID}/submit`) {
      return json({});
    }
    if (
      method === "POST" &&
      path === `/design-service/my/draft/${Number(state.v3EditInstance.draftId)}/submit`
    ) {
      return json({});
    }
    if (method === "DELETE" && /^\/design-service\/my\/instance\/\d+$/.test(path)) {
      return new Response("", { status: 200 });
    }
    if (
      method === "PUT" &&
      (/^\/design-service\/my\/instance\/\d+\/(offline|online|offlineByAuthor|setting)$/.test(path) ||
        /^\/design-service\/design\/\d+\/instancesOrder$/.test(path))
    ) {
      return new Response("", { status: 200 });
    }
    if (method === "GET" && /^\/design-service\/my\/instance\/\d+\/profilefile$/.test(path)) {
      return json({ f3mf: { name: "benchy.3mf", url: SIGNED_URL } });
    }
    return undefined;
  };
  return { state, route };
}

/** Answer of a fake client to a confirmation dialog (`elicitation/create`). */
export type Elicit = (message: string) => {
  action: "accept" | "decline" | "cancel";
  content?: { confirm: boolean };
};

export interface ConnectOptions {
  env?: Record<string, string>;
  /** Bambu Lab token of the fake account; undefined = anonymous. */
  token?: string;
  /** Where the server believes the token came from (default: MAKERWORLD_TOKEN). */
  tokenSource?: "env" | "file";
  /** Gap between requests to MakerWorld in ms (0 in tests against the fake API). */
  throttleMs?: number;
  /** Makes the client declare elicitation support and answer every dialog with it. */
  elicit?: Elicit;
}

export async function connect(api: FakeApi | null, opts: ConnectOptions = {}) {
  const config = {
    ...loadConfig({ MW_CONFIG_DIR: "/nonexistent/makerworld-mcp-test", ...opts.env }),
    token: opts.tokenSource === "file" ? undefined : opts.token,
  };
  // Per connection: no pacing between requests and no answers left over from another test.
  const throttle = new Throttle({ minIntervalMs: opts.throttleMs ?? 0 });
  const cache = new ResponseCache();
  const handler = createMcpHandler((ctx) =>
    createServer({ config, tokenFor: () => opts.token, fetch: api?.fetch, throttle, cache }, ctx),
  );
  const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  const client = new Client(
    { name: "test", version: "1.0.0" },
    {
      versionNegotiation: { mode: "auto" },
      ...(opts.elicit ? { capabilities: { elicitation: { form: {} } } } : {}),
    },
  );
  const { elicit } = opts;
  if (elicit) client.setRequestHandler("elicitation/create", async (req) => elicit(req.params.message));
  await client.connect(transport);
  return {
    client,
    throttle,
    async call(name: string, args: Record<string, unknown> = {}) {
      const res = await client.callTool({ name, arguments: args });
      const content = res.content as { type: string; text?: string; mimeType?: string }[];
      const textOut = content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      return {
        ...res,
        content,
        text: textOut,
        // biome-ignore lint/suspicious/noExplicitAny: tests read nested fields of tool results freely
        structured: res.structuredContent as Record<string, any> | undefined,
      };
    },
    async close() {
      await client.close();
      await handler.close();
    },
  };
}
