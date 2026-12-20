/** Account tools of a local server: reading the account, downloads, library changes, public writing. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeToken } from "../../src/mw/auth.js";
import { ACCOUNT_TOOLS, CONFIRMED_TOOLS } from "../../src/tools/groups.js";
import { TOKEN } from "../fixtures/account.js";
import * as data from "../fixtures/data.js";
import {
  accountRoutes,
  type ConnectOptions,
  connect,
  type FakeApi,
  fakeApi,
  json,
  publicRoutes,
  type Route,
  SIGNED_URL,
  writeRoutes,
} from "../helpers.js";

let session: Awaited<ReturnType<typeof connect>> | undefined;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-dl-"));
});
afterEach(async () => {
  await session?.close();
  session = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const api = (...first: Route[]) => fakeApi([...first, ...accountRoutes, writeRoutes, ...publicRoutes]);

async function start(a: FakeApi, opts: ConnectOptions = {}) {
  session = await connect(a, { token: TOKEN, ...opts, env: { MW_DOWNLOAD_DIR: dir, ...opts.env } });
  return session;
}
const changes = (a: FakeApi) => a.calls.filter((c) => c.method !== "GET");
const change = (a: FakeApi) => {
  const c = changes(a).at(-1)!;
  return { method: c.method, path: c.path, body: c.body ? JSON.parse(c.body) : undefined };
};

describe("account tools", () => {
  it("are listed with and without a token", async () => {
    for (const token of ["tok-123456", undefined]) {
      const s = await start(api(), { token });
      const names = (await s.client.listTools()).tools.map((t) => t.name);
      for (const t of ACCOUNT_TOOLS) expect(names).toContain(t);
      expect(names).toContain("search_models");
      await s.close();
    }
  });

  it("answer with how to sign in when there is no token, without calling MakerWorld", async () => {
    const a = api();
    const s = await start(a, { token: undefined });
    for (const [tool, args] of [
      ["whoami", {}],
      ["list_my_library", {}],
      ["download_model", { model: 40146 }],
      ["like_model", { model: 40146 }],
      ["post_comment", { model: 40146, text: "hi", user_confirmed: true }],
    ] as const) {
      const res = await s.call(tool, args);
      expect(res.isError, tool).toBe(true);
      expect(res.text, tool).toContain("makerworld-mcp login");
    }
    expect(a.calls).toHaveLength(0);
  });

  it("every confirmed tool takes user_confirmed and is marked destructive", async () => {
    const s = await start(api());
    const tools = (await s.client.listTools()).tools;
    for (const name of CONFIRMED_TOOLS) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations?.destructiveHint, name).toBe(true);
      expect(Object.keys((t.inputSchema as { properties: object }).properties), name).toContain(
        "user_confirmed",
      );
    }
  });

  it("an expired token is explained and never echoed", async () => {
    const a = api();
    const s = await start(a, { token: "expired-token-value" });
    const res = await s.call("whoami");
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/token|sign in|log in/i);
    expect(res.text).not.toContain("expired-token-value");
  });

  it("whoami says until when a stored sign-in is valid, never the token", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "mw-who-"));
    try {
      const now = Date.now();
      storeToken(configDir, TOKEN, 86_400 * 30, now);
      const until = new Date(now + 86_400 * 30 * 1000).toISOString().slice(0, 10);
      const s = await start(api(), { tokenSource: "file", env: { MW_CONFIG_DIR: configDir } });
      const res = await s.call("whoami");
      expect(res.structured?.account.token_expires).toBe(until);
      expect(res.text).toContain(`Sign-in valid until ${until}`);
      expect(JSON.stringify(res)).not.toContain(TOKEN);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

describe("whoami", () => {
  it("shows the account without its e-mail address", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("whoami");
    expect(res.isError).toBeFalsy();
    expect(res.structured?.user).toMatchObject({ uid: 3003, handle: "testprinter" });
    expect(res.structured?.account).toMatchObject({
      points: 1234,
      boosts: 2,
      liked_models: 37,
      default_license: "BY-NC-SA",
      unread_notifications: 7,
    });
    expect(res.text).toContain("Points: 1,234");
    expect(JSON.stringify(res)).not.toContain("secret.person");
    expect(JSON.stringify(res)).not.toContain(TOKEN);
    expect(a.calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("works when the notification count fails", async () => {
    const s = await start(
      api(({ path }) => (path === "/user-service/my/message/count" ? json({ error: "x" }, 500) : undefined)),
    );
    const res = await s.call("whoami");
    expect(res.isError).toBeFalsy();
    expect(res.text).not.toContain("Unread");
  });
});

describe("list_my_models", () => {
  it("lists published models, drafts and print profiles", async () => {
    const a = api();
    const s = await start(a);
    const published = await s.call("list_my_models");
    expect(published.structured).toMatchObject({ kind: "published", total: 1 });
    expect(published.structured?.models[0]).toMatchObject({ id: 4242, title: "My Own Bracket" });
    expect(a.calls.at(-1)!.query.get("type")).toBe("ALL");

    const drafts = await s.call("list_my_models", { kind: "drafts" });
    expect(drafts.structured?.models[0].id).toBe(4343);
    expect(drafts.text).toContain("Drafts 1–1 of 1");

    const profiles = await s.call("list_my_models", { kind: "print_profiles" });
    expect(profiles.structured?.profiles[0]).toMatchObject({ profile_id: 555 });
  });
});

describe("list_my_library", () => {
  it("lists liked models by default, with paging passed on", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("list_my_library", { limit: 2, offset: 0 });
    expect(res.structured).toMatchObject({ kind: "liked", total: 37, next_offset: 2 });
    expect(res.structured?.models.map((m: { id: number }) => m.id)).toEqual([40146, 777]);
    const q = a.calls.at(-1)!.query;
    expect(q.get("limit")).toBe("2");
    expect(q.get("offset")).toBe("0");
  });

  it("lists collections with ids and privacy", async () => {
    const s = await start(api());
    const res = await s.call("list_my_library", { kind: "collections" });
    expect(res.structured?.collections).toEqual([
      { id: 500, title: "Default", models: 12, is_default: true },
      { id: 501, title: "Workshop", models: 3, private: true },
    ]);
    expect(res.text).toContain("collection 501 · private");
  });

  it("lists history, the following feed and ratings", async () => {
    const s = await start(api());
    expect((await s.call("list_my_library", { kind: "history" })).structured?.models[0].id).toBe(888);
    expect((await s.call("list_my_library", { kind: "following" })).structured?.models[0].id).toBe(999);
    const ratings = await s.call("list_my_library", { kind: "ratings" });
    expect(ratings.structured?.ratings).toMatchObject([
      { rating_id: 9001, profile_id: 109644, pending: true },
      { rating_id: 9002, profile_id: 7001, stars: 4, text: "Printed fine.", printed: true },
    ]);
    expect(ratings.text).toContain("Waiting for your rating");
  });
});

describe("download_model", () => {
  const files = () => readdirSync(dir, { recursive: true }).map(String);

  it("downloads the default print profile below the download folder", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("download_model", { model: "https://makerworld.com/en/models/40146-benchy" });
    expect(res.isError).toBeFalsy();
    const path = res.structured?.path as string;
    expect(path).toBe(join(dir, "40146-benchy-test-boat", "Benchy A1.3mf"));
    expect(readFileSync(path, "utf8")).toBe("FILE-BYTES");
    expect(res.structured).toMatchObject({ bytes: 10, model_id: 40146, license: "BY-ND" });
    expect(res.text).toContain("License: BY-ND");
    // The profile asked for is the model's default one.
    expect(a.calls.some((c) => c.path === "/design-service/instance/109644/f3mf")).toBe(true);
    // The signed URL stays inside the server, and the CDN never sees the account token.
    expect(JSON.stringify(res)).not.toContain("SIGNATURE");
    const cdn = a.calls.find((c) => c.url.startsWith("https://makerworld.bblmw.com/"))!;
    expect(cdn.auth).toBeNull();
    expect(files().some((f) => f.endsWith(".part"))).toBe(false);
  });

  it("falls back to the most downloaded profile when the default one is gone", async () => {
    // Live model 40146 names a default profile that MakerWorld no longer lists.
    const a = api(({ path }) =>
      path === "/design-service/design/40146"
        ? json({ ...data.design, defaultInstanceId: 42179 })
        : undefined,
    );
    const s = await start(a);
    const res = await s.call("download_model", { model: 40146 });
    expect(res.isError, res.text).toBeFalsy();
    expect(a.calls.some((c) => c.path === "/design-service/instance/40704/f3mf")).toBe(true);
  });

  it("takes the profile from the argument or the URL fragment, and rejects foreign profiles", async () => {
    const a = api();
    const s = await start(a);
    await s.call("download_model", { model: 40146, profile_id: 40704 });
    expect(a.calls.some((c) => c.path === "/design-service/instance/40704/f3mf")).toBe(true);
    await s.call("download_model", { model: "https://makerworld.com/en/models/40146#profileId-555" });
    expect(a.calls.some((c) => c.path === "/design-service/instance/555/f3mf")).toBe(true);
    const bad = await s.call("download_model", { model: 40146, profile_id: 1 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Profiles: 40704, 109644, 555");
  });

  it("downloads a model file by name and keeps existing files", async () => {
    const a = api();
    const s = await start(a);
    const first = await s.call("download_model", { model: 40146, file: "hull.stl" });
    expect(first.structured?.path).toBe(join(dir, "40146-benchy-test-boat", "hull.stl"));
    const call = a.calls.find((c) => c.path === "/design-service/design/40146/model")!;
    expect(call.query.get("key")).toBe("aaaaaaaa-0000-4000-8000-000000000002");
    const second = await s.call("download_model", { model: 40146, file: "parts/hull.stl" });
    expect(second.structured?.path).toBe(join(dir, "40146-benchy-test-boat", "hull (2).stl"));
    const third = await s.call("download_model", { model: 40146, file: "HULL.STL", overwrite: true });
    expect(third.structured?.path).toBe(join(dir, "40146-benchy-test-boat", "hull.stl"));
  });

  it("names the files when the wanted one does not exist", async () => {
    const s = await start(api());
    const res = await s.call("download_model", { model: 40146, file: "hul.stl" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/named "hul\.stl"\. Did you mean "[^"]*hull\.stl"/);
    expect(res.text).toContain("Files: ");
    expect(files()).toEqual([]);
  });

  it("keeps file names from MakerWorld inside the download folder", async () => {
    const s = await start(
      api(({ path }) =>
        path.endsWith("/f3mf") ? json({ name: "../../../evil/..\\x.3mf", url: SIGNED_URL }) : undefined,
      ),
    );
    const res = await s.call("download_model", { model: 40146 });
    expect(res.isError).toBeFalsy();
    expect(res.structured?.path).toBe(join(dir, "40146-benchy-test-boat", "x.3mf"));
  });

  it("refuses download addresses outside MakerWorld's file servers", async () => {
    for (const url of [
      "https://evil.example.com/file.3mf",
      "http://makerworld.bblmw.com/file.3mf",
      "https://bblmw.com.evil.example/file.3mf",
      "file:///etc/passwd",
    ]) {
      const a = api(({ path }) => (path.endsWith("/f3mf") ? json({ name: "a.3mf", url }) : undefined));
      const s = await start(a);
      const res = await s.call("download_model", { model: 40146 });
      expect(res.isError, url).toBe(true);
      expect(res.text).toContain("outside its own file servers");
      expect(a.calls.some((c) => c.url === url)).toBe(false);
      await s.close();
    }
    expect(files()).toEqual([]);
  });

  it("stops at the size limit and leaves no partial file", async () => {
    const big = "x".repeat(3 * 1024 * 1024);
    const declared = api(({ path }) =>
      path.startsWith("/makerworld/")
        ? new Response(big, { headers: { "content-length": String(big.length) } })
        : undefined,
    );
    let s = await start(declared, { env: { MW_MAX_DOWNLOAD_MB: "1" } });
    let res = await s.call("download_model", { model: 40146 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("MW_MAX_DOWNLOAD_MB");
    await s.close();
    // A server that does not say how large the file is.
    const undeclared = api(({ path }) => (path.startsWith("/makerworld/") ? new Response(big) : undefined));
    s = await start(undeclared, { env: { MW_MAX_DOWNLOAD_MB: "1" } });
    res = await s.call("download_model", { model: 40146 });
    expect(res.isError).toBe(true);
    expect(files().filter((f) => f.includes("."))).toEqual([]);
  });

  it("explains a refused download and an expired link", async () => {
    let s = await start(
      api(({ path }) =>
        path.endsWith("/f3mf") ? json({ code: 403, error: "Insufficient points" }, 403) : undefined,
      ),
    );
    let res = await s.call("download_model", { model: 40146 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Insufficient points");
    await s.close();
    s = await start(
      api(({ path }) =>
        path.startsWith("/makerworld/") ? new Response("gone", { status: 403 }) : undefined,
      ),
    );
    res = await s.call("download_model", { model: 40146 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("file server answered HTTP 403");
    expect(res.text).not.toContain("SIGNATURE");
  });

  it("does not overwrite a file that is already there", async () => {
    const s = await start(api());
    const first = (await s.call("download_model", { model: 40146 })).structured?.path as string;
    writeFileSync(first, "mine");
    const second = (await s.call("download_model", { model: 40146 })).structured?.path as string;
    expect(second).toBe(join(dir, "40146-benchy-test-boat", "Benchy A1 (2).3mf"));
    expect(readFileSync(first, "utf8")).toBe("mine");
    expect(existsSync(second)).toBe(true);
  });
});

describe("library tools", () => {
  it("like_model likes and unlikes", async () => {
    const a = api();
    const s = await start(a);
    const on = await s.call("like_model", { model: 40146 });
    expect(on.structured).toMatchObject({ model_id: 40146, liked: true });
    expect(change(a)).toEqual({
      method: "POST",
      path: "/design-service/design/40146/like",
      body: { id: 40146 },
    });
    await s.call("like_model", { model: "40146", liked: false });
    expect(change(a).method).toBe("DELETE");
  });

  it("save_to_collection adds to the default collection and keeps the others", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("save_to_collection", { model: 40146 });
    expect(res.structured).toMatchObject({ collection_id: 500, saved: true, changed: true });
    expect(change(a)).toEqual({
      method: "PUT",
      path: "/design-service/my/design/favoriteslist",
      body: { designId: 40146, favoritesIds: [501, 500] },
    });
  });

  it("save_to_collection removes, and does nothing when there is nothing to do", async () => {
    const a = api();
    const s = await start(a);
    const already = await s.call("save_to_collection", { model: 40146, collection_id: 501 });
    expect(already.structured).toMatchObject({ saved: true, changed: false });
    expect(changes(a)).toHaveLength(0);
    const removed = await s.call("save_to_collection", { model: 40146, collection_id: 501, remove: true });
    expect(removed.structured).toMatchObject({ saved: false, changed: true });
    expect(change(a).body).toEqual({ designId: 40146, favoritesIds: [] });
  });

  it("save_to_collection names the account's collections for an unknown id", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("save_to_collection", { model: 40146, collection_id: 1 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('501 "Workshop"');
    expect(changes(a)).toHaveLength(0);
  });

  it("manage_collection creates and updates without a confirmation", async () => {
    const a = api(({ method, path }) =>
      method === "POST" && path === "/design-service/my/favorites"
        ? json({ id: 777, favorites: { id: 777, title: "Jigs", status: 1 } })
        : undefined,
    );
    const s = await start(a);
    const made = await s.call("manage_collection", { action: "create", title: " Jigs ", private: true });
    expect(made.structured).toMatchObject({ collection_id: 777, title: "Jigs" });
    expect(change(a).body).toMatchObject({ title: "Jigs", status: 1 });
    await s.call("manage_collection", { action: "update", collection_id: 777, private: false });
    expect(change(a)).toEqual({
      method: "PUT",
      path: "/design-service/my/favorites/777",
      body: { status: 2 },
    });
    expect((await s.call("manage_collection", { action: "create" })).text).toContain("needs a title");
    expect((await s.call("manage_collection", { action: "update", collection_id: 1 })).isError).toBe(true);
  });

  it("manage_collection deletes only after a confirmation", async () => {
    const a = api();
    const s = await start(a);
    const ask = await s.call("manage_collection", { action: "delete", collection_id: 501 });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain('"Workshop" with 3 models');
    expect(ask.text).toContain("user_confirmed: true");
    expect(changes(a)).toHaveLength(0);
    const ok = await s.call("manage_collection", {
      action: "delete",
      collection_id: 501,
      user_confirmed: true,
    });
    expect(ok.isError).toBeFalsy();
    expect(change(a)).toMatchObject({ method: "DELETE", path: "/design-service/my/favorites/501" });
    const before = changes(a).length;
    const unknown = await s.call("manage_collection", {
      action: "delete",
      collection_id: 999,
      user_confirmed: true,
    });
    expect(unknown.text).toContain("no collection 999");
    expect(changes(a)).toHaveLength(before);
    const def = await s.call("manage_collection", { action: "delete", collection_id: 500 });
    expect(def.text).toContain('"Default" with 12 models');
  });

  it("follow_user resolves a handle", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("follow_user", { user: "@adamaker" });
    expect(res.structured).toEqual(expect.objectContaining({ uid: 1001, following: true }));
    expect(change(a)).toMatchObject({ method: "POST", path: "/design-user-service/my/follow/1001" });
    await s.call("follow_user", { user: 1001, follow: false });
    expect(change(a).method).toBe("DELETE");
    // A display name that happens to match is fine for reading, not for following someone.
    const before = changes(a).length;
    const byName = await s.call("follow_user", { user: "@Ada-Maker" });
    expect(byName.isError).toBe(true);
    expect(changes(a)).toHaveLength(before);
    expect((await s.call("get_user", { user: "@Ada-Maker" })).structured?.user.uid).toBe(1001);
  });

  it("passes MakerWorld's refusal on", async () => {
    const s = await start(
      api(({ method }) =>
        method === "POST" ? json({ code: 400, error: "Operation too frequent" }, 400) : undefined,
      ),
    );
    const res = await s.call("like_model", { model: 40146 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Operation too frequent");
  });
});

describe("public writing", () => {
  it("post_comment shows the text and waits for the user's agreement", async () => {
    const a = api();
    const s = await start(a);
    const ask = await s.call("post_comment", { model: 40146, text: "Great boat!\nSecond line" });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain("> Great boat!\n> Second line");
    expect(ask.text).toContain("Benchy Test Boat");
    expect(ask.text).toContain("user_confirmed: true");
    expect(changes(a)).toHaveLength(0);
  });

  it("post_comment posts after the agreement", async () => {
    const a = api(({ method, path }) =>
      // The real answer is the whole comment.
      method === "POST" && path === "/comment-service/comment"
        ? json({ id: 31337, designId: 40146, content: "Great boat!", images: [], replyCount: 0 })
        : undefined,
    );
    const s = await start(a);
    const res = await s.call("post_comment", { model: 40146, text: "Great boat!", user_confirmed: true });
    expect(res.isError).toBeFalsy();
    expect(res.structured).toMatchObject({ model_id: 40146, comment_id: 31337 });
    expect(change(a)).toEqual({
      method: "POST",
      path: "/comment-service/comment",
      body: { designId: 40146, content: "Great boat!", images: [] },
    });
  });

  it("post_comment replies to a comment", async () => {
    const a = api();
    const s = await start(a);
    await s.call("post_comment", { model: 40146, text: "Thanks", reply_to: 7002, user_confirmed: true });
    expect(change(a)).toMatchObject({ method: "POST", path: "/comment-service/comment/7002/reply" });
    expect(change(a).body.content).toBe("Thanks");
  });

  it("post_comment shows the comment a reply answers, also for a reply id", async () => {
    const s = await start(api());
    const ask = await s.call("post_comment", { model: 40146, text: "Thanks", reply_to: 7002 });
    expect(ask.text).toContain("to comment 7002 by");
    expect(ask.text).toContain('("Thanks for printing!")');
    const toReply = await s.call("post_comment", { model: 40146, text: "Thanks", reply_to: 7003 });
    expect(toReply.text).toContain("You're welcome.");
  });

  it("post_comment refuses a reply to a comment of another model", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("post_comment", {
      model: 40146,
      text: "Hi",
      reply_to: 55,
      user_confirmed: true,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('Comment 55 is not a comment on "Benchy Test Boat"');
    expect(changes(a)).toHaveLength(0);
  });

  it("post_comment says so when a reply's comment is beyond the comments it looks through", async () => {
    // Full pages of other comments: the model has more comments than the lookup reads.
    const page = {
      total: 5000,
      hits: Array.from({ length: 30 }, (_, i) => ({ type: 1, comment: { id: 100 + i, content: "x" } })),
    };
    const a = api(({ path }) => (path === "/comment-service/commentandrating" ? json(page) : undefined));
    const s = await start(a);
    const ask = await s.call("post_comment", { model: 40146, text: "Hi", reply_to: 55 });
    expect(ask.text).toContain("do not include it");
    expect(ask.text).toContain("whichever model comment 55 belongs to");
    expect(a.calls.filter((c) => c.path === "/comment-service/commentandrating")).toHaveLength(4);
    expect(changes(a)).toHaveLength(0);
  });

  it("rating and collection lookups say when they stopped looking", async () => {
    const many = {
      total: 900,
      hits: Array.from({ length: 50 }, (_, i) => ({ id: 20_000 + i, instanceId: 30_000 + i, score: 5 })),
    };
    const a = api(({ path }) => (path === "/comment-service/rating/my" ? json(many) : undefined));
    const s = await start(a);
    const rate = await s.call("rate_print_profile", { rating_id: 1, stars: 3 });
    expect(rate.text).toContain("not among the first 200 rating entries");
    const del = await s.call("delete_comment", { rating_id: 1 });
    expect(del.text).toContain("What it rates cannot be shown");

    const full = {
      total: 300,
      hits: Array.from({ length: 100 }, (_, i) => ({ id: 600 + i, title: `C${i}` })),
    };
    const b = api(({ path }) => (path === "/design-service/my/favorites/listlite" ? json(full) : undefined));
    const t = await start(b);
    const save = await t.call("save_to_collection", { model: 40146, collection_id: 5 });
    expect(save.text).toContain("not among the first 100 collections");
  });

  it("delete_comment refuses a rating the account does not have", async () => {
    const a = api();
    const s = await start(a);
    const res = await s.call("delete_comment", { rating_id: 4242, user_confirmed: true });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("no rating 4242");
    expect(changes(a)).toHaveLength(0);
  });

  it("a confirmation dialog decides when the client has one", async () => {
    const a = api();
    let shown = "";
    let s = await start(a, {
      elicit: (m) => {
        shown = m;
        return { action: "accept", content: { confirm: true } };
      },
    });
    const ok = await s.call("post_comment", { model: 40146, text: "Great boat!" });
    expect(ok.isError).toBeFalsy();
    expect(shown).toContain("> Great boat!");
    expect(changes(a)).toHaveLength(1);
    await s.close();

    const b = api();
    s = await start(b, { elicit: () => ({ action: "decline" }) });
    const no = await s.call("post_comment", { model: 40146, text: "Great boat!" });
    expect(no.isError).toBe(true);
    expect(no.text).toContain("was not posted");
    expect(changes(b)).toHaveLength(0);
    await s.close();

    const c = api();
    s = await start(c, { elicit: () => ({ action: "accept", content: { confirm: false } }) });
    expect((await s.call("delete_comment", { comment_id: 5 })).isError).toBe(true);
    expect(changes(c)).toHaveLength(0);
  });

  it("MW_REQUIRE_ELICITATION ignores the flag", async () => {
    const a = api();
    const s = await start(a, { env: { MW_REQUIRE_ELICITATION: "true" } });
    const res = await s.call("post_comment", { model: 40146, text: "x", user_confirmed: true });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("requires a confirmation dialog");
    expect(changes(a)).toHaveLength(0);
  });

  it("a cancelled dialog stops the action like a declined one", async () => {
    const a = api();
    const s = await start(a, { elicit: () => ({ action: "cancel" }) });
    const res = await s.call("delete_comment", { rating_id: 9002 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("was not deleted");
    expect(changes(a)).toHaveLength(0);
  });

  it("MW_REQUIRE_ELICITATION runs the action after the dialog agreed, also when the flag was passed", async () => {
    const a = api();
    let shown = 0;
    const s = await start(a, {
      env: { MW_REQUIRE_ELICITATION: "true" },
      elicit: () => {
        shown++;
        return { action: "accept", content: { confirm: true } };
      },
    });
    const ok = await s.call("post_comment", { model: 40146, text: "x", user_confirmed: true });
    expect(ok.isError).toBeFalsy();
    expect(shown).toBe(1);
    expect(change(a)).toMatchObject({ method: "POST", path: "/comment-service/comment" });
  });

  it("rate_print_profile and collection deletion go through the dialog", async () => {
    const a = api();
    const shown: string[] = [];
    const s = await start(a, {
      elicit: (m) => {
        shown.push(m);
        return { action: "accept", content: { confirm: true } };
      },
    });
    const rated = await s.call("rate_print_profile", { rating_id: 9002, stars: 5 });
    expect(rated.isError).toBeFalsy();
    expect(shown[0]).toContain("★★★★★");
    expect(change(a)).toMatchObject({ method: "PUT", path: "/comment-service/rating/9002" });
    const deleted = await s.call("manage_collection", { action: "delete", collection_id: 501 });
    expect(deleted.isError).toBeFalsy();
    expect(shown[1]).toContain('"Workshop" with 3 models');
    expect(change(a)).toMatchObject({ method: "DELETE", path: "/design-service/my/favorites/501" });
  });

  it("rate_print_profile finds the rating by profile and saves it after the agreement", async () => {
    const a = api();
    const s = await start(a);
    const ask = await s.call("rate_print_profile", { profile_id: 109644, stars: 5, text: "Flawless." });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain("★★★★★");
    expect(ask.text).toContain("> Flawless.");
    expect(changes(a)).toHaveLength(0);
    const ok = await s.call("rate_print_profile", {
      profile_id: 109644,
      stars: 5,
      text: "Flawless.",
      user_confirmed: true,
    });
    expect(ok.structured).toMatchObject({ rating_id: 9001, model_id: 40146, profile_id: 109644, stars: 5 });
    expect(change(a)).toEqual({
      method: "PUT",
      path: "/comment-service/rating/9001",
      body: {
        score: 5,
        content: "Flawless.",
        successPrinted: true,
        images: [],
        ratingExtension: { lowScoreDetails: [] },
      },
    });
  });

  it("rate_print_profile keeps the text and print result of a changed rating unless given", async () => {
    const a = api();
    const s = await start(a);
    const ask = await s.call("rate_print_profile", { rating_id: 9002, stars: 2 });
    expect(ask.text).toContain("> Printed fine.");
    await s.call("rate_print_profile", { rating_id: 9002, stars: 2, user_confirmed: true });
    expect(change(a)).toMatchObject({
      method: "PUT",
      path: "/comment-service/rating/9002",
      body: { score: 2, content: "Printed fine.", successPrinted: true },
    });
    await s.call("rate_print_profile", {
      rating_id: 9002,
      stars: 3,
      text: "",
      printed: false,
      user_confirmed: true,
    });
    expect(change(a)).toMatchObject({ body: { score: 3, content: "", successPrinted: false } });
    const clash = await s.call("rate_print_profile", { rating_id: 9002, profile_id: 1, stars: 3 });
    expect(clash.text).toContain("belongs to print profile 7001");
  });

  it("rate_print_profile says so when a rating is changed, and when none is offered", async () => {
    const a = api();
    const s = await start(a);
    const ask = await s.call("rate_print_profile", { rating_id: 9002, stars: 2 });
    expect(ask.text).toContain("now 4 stars");
    const none = await s.call("rate_print_profile", { profile_id: 4, stars: 5, user_confirmed: true });
    expect(none.isError).toBe(true);
    expect(none.text).toContain("downloaded or printed");
    expect((await s.call("rate_print_profile", { stars: 3 })).text).toContain("rating_id or profile_id");
    expect(changes(a)).toHaveLength(0);
  });

  it("delete_comment deletes a comment or a rating after the agreement", async () => {
    const a = api();
    const s = await start(a);
    expect((await s.call("delete_comment", { comment_id: 5 })).isError).toBe(true);
    // Checked live: after a deleted rating MakerWorld offers none for that profile again.
    expect((await s.call("delete_comment", { rating_id: 9002 })).text).toContain("no new rating");
    expect((await s.call("delete_comment", {})).text).toContain("exactly one");
    expect((await s.call("delete_comment", { comment_id: 5, rating_id: 6 })).text).toContain("exactly one");
    expect(changes(a)).toHaveLength(0);
    await s.call("delete_comment", { comment_id: 5, user_confirmed: true });
    expect(change(a)).toMatchObject({ method: "DELETE", path: "/comment-service/comment/5" });
    const ask = await s.call("delete_comment", { rating_id: 9002 });
    expect(ask.text).toContain('★★★★☆ for print profile "0.4 nozzle" of "Cable Clip"');
    expect(ask.text).toContain("> Printed fine.");
    await s.call("delete_comment", { rating_id: 9002, user_confirmed: true });
    expect(change(a)).toMatchObject({ method: "DELETE", path: "/comment-service/rating/9002" });
  });
});
