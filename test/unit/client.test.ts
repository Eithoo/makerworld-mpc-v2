import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  isUploadHost,
  MakerWorldApiError,
  MakerWorldClient,
  parseRetryAfter,
  ResponseCache,
  servedUrl,
  Throttle,
} from "../../src/mw/client.js";
import { TOKEN } from "../fixtures/account.js";
import { challenge, fakeApi, json } from "../helpers.js";

function client(
  api: ReturnType<typeof fakeApi>,
  extra: ConstructorParameters<typeof MakerWorldClient>[0] = {},
) {
  return new MakerWorldClient({
    fetch: api.fetch,
    throttle: new Throttle({ minIntervalMs: 0 }),
    cache: new ResponseCache(),
    ...extra,
  });
}

async function failure(p: Promise<unknown>): Promise<MakerWorldApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof MakerWorldApiError) return e;
    throw e;
  }
  throw new Error("expected the request to fail");
}

describe("parseRetryAfter and backoffMs", () => {
  it("reads seconds and dates", () => {
    expect(parseRetryAfter("7")).toBe(7000);
    expect(parseRetryAfter("Wed, 02 Dec 2026 10:00:10 GMT", Date.parse("2026-12-02T10:00:00Z"))).toBe(10_000);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("doubles per attempt with jitter", () => {
    expect(backoffMs(100, 0, () => 0.5)).toBe(100);
    expect(backoffMs(100, 2, () => 0)).toBe(300);
    expect(backoffMs(100, 2, () => 1)).toBe(500);
  });
});

describe("Throttle", () => {
  it("spaces requests", async () => {
    vi.useFakeTimers();
    try {
      const t = new Throttle({ minIntervalMs: 300 });
      const order: number[] = [];
      const all = Promise.all([1, 2, 3].map((i) => t.turn().then(() => order.push(i))));
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toEqual([1]);
      await vi.advanceTimersByTimeAsync(300);
      expect(order).toEqual([1, 2]);
      await vi.advanceTimersByTimeAsync(300);
      await all;
      expect(order).toEqual([1, 2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a budget per minute: short waits are served, long ones refused", async () => {
    vi.useFakeTimers();
    try {
      const t = new Throttle({ minIntervalMs: 0, maxPerMinute: 2, maxWaitMs: 20_000 });
      await t.turn();
      await t.turn();
      // The third request would have to wait a minute.
      await expect(t.turn()).rejects.toMatchObject({ name: "ThrottleBusyError", maxPerMinute: 2 });
      await vi.advanceTimersByTimeAsync(45_000);
      let done = false;
      const third = t.turn().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(14_000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await third;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the slot back when a waiting request is cancelled", async () => {
    vi.useFakeTimers();
    try {
      const t = new Throttle({ minIntervalMs: 0, maxPerMinute: 1, maxWaitMs: 120_000 });
      await t.turn();
      const stop = new AbortController();
      const waiting = t.turn(stop.signal);
      stop.abort(new DOMException("cancelled", "AbortError"));
      await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
      // Without the give-back, the next request would wait two minutes instead of one.
      let done = false;
      const next = t.turn().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await next;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("remembers a pause until it is over", () => {
    let now = 1000;
    const t = new Throttle({ minIntervalMs: 0, now: () => now });
    expect(t.pausedFor()).toBe(0);
    t.pause(5000);
    t.pause(1000);
    expect(t.pausedFor()).toBe(5000);
    now += 5000;
    expect(t.pausedFor()).toBe(0);
  });

  it("shares a pause with other processes through the state file", () => {
    const dir = mkdtempSync(join(tmpdir(), "mw-throttle-"));
    try {
      const stateFile = join(dir, "sub", "ratelimit.json");
      let now = 1000;
      const a = new Throttle({ minIntervalMs: 0, stateFile, now: () => now });
      const b = new Throttle({ minIntervalMs: 0, stateFile, now: () => now });
      expect(b.pausedFor()).toBe(0);
      a.pause(60_000);
      expect(b.pausedFor()).toBe(60_000);
      // A shorter pause of the other process does not shorten the shared one.
      b.pause(5_000);
      expect(a.pausedFor()).toBe(60_000);
      now += 60_000;
      expect(a.pausedFor()).toBe(0);
      expect(b.pausedFor()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores a missing, broken or excessive state file", () => {
    const dir = mkdtempSync(join(tmpdir(), "mw-throttle-"));
    try {
      const stateFile = join(dir, "ratelimit.json");
      const now = 1000;
      const t = new Throttle({ minIntervalMs: 0, stateFile, now: () => now });
      expect(t.pausedFor()).toBe(0);
      writeFileSync(stateFile, "{not json");
      expect(t.pausedFor()).toBe(0);
      writeFileSync(stateFile, JSON.stringify({ pausedUntil: "soon" }));
      expect(t.pausedFor()).toBe(0);
      // At most the longest pause a rate-limit answer can cause (15 minutes).
      writeFileSync(stateFile, JSON.stringify({ pausedUntil: now + 24 * 3_600_000 }));
      expect(t.pausedFor()).toBe(15 * 60_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the pause in memory when the state file cannot be written", () => {
    const dir = mkdtempSync(join(tmpdir(), "mw-throttle-"));
    try {
      // The parent of the state file is a file, so it cannot be created.
      const blocker = join(dir, "blocker");
      writeFileSync(blocker, "");
      const t = new Throttle({ minIntervalMs: 0, stateFile: join(blocker, "ratelimit.json"), now: () => 0 });
      t.pause(10_000);
      expect(t.pausedFor()).toBe(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MakerWorldClient", () => {
  it("builds the URL, drops empty parameters and identifies itself", async () => {
    const api = fakeApi([() => json({ total: 0, hits: [] })]);
    const c = client(api, { userAgent: "makerworld-mcp/test" });
    await c.searchModels({ keyword: "hook", orderBy: "score", limit: 5, offset: 0, licenses: undefined });
    const call = api.calls[0]!;
    expect(call.url).toMatch(/^https:\/\/api\.bambulab\.com\/v1\/search-service\/select\/design2\?/);
    expect(call.query.get("keyword")).toBe("hook");
    expect(call.query.has("licenses")).toBe(false);
    expect(call.auth).toBeNull();
    expect(c.authenticated).toBe(false);
  });

  it("honours a custom base URL", async () => {
    const api = fakeApi([() => json({})]);
    await client(api, { baseUrl: "http://localhost:9999/v1/" }).categories();
    expect(api.calls[0]!.url).toBe("http://localhost:9999/v1/design-service/design/category");
  });

  it("turns 401 and 403 into login hints and never echoes the token", async () => {
    const token = "secret-token-123456";
    const api = fakeApi([() => json({ code: 2, error: `Please log in. token=${token}` }, 403)]);
    const anon = await failure(client(api).design(1));
    expect(anon.status).toBe(403);
    expect(anon.message).toContain("makerworld-mcp login");
    const authed = await failure(client(api, { token }).design(2));
    expect(authed.message).not.toContain(token);
    const expired = await failure(client(fakeApi([() => json({ error: "x" }, 401)]), { token }).design(3));
    expect(expired.message).toMatch(/expired|sign in again/i);
  });

  it("pauses after a rate-limit answer and does not retry it", async () => {
    const api = fakeApi([() => challenge(429)]);
    const throttle = new Throttle({ minIntervalMs: 0 });
    const c = client(api, { throttle });
    const e = await failure(c.categories());
    expect(e.status).toBe(429);
    expect(api.calls).toHaveLength(1);
    expect(throttle.pausedFor()).toBeGreaterThan(50_000);
    const again = await failure(c.categories());
    expect(again.message).toContain("no request was sent");
    expect(api.calls).toHaveLength(1);
  });

  it("refuses calls beyond the budget without sending them", async () => {
    const api = fakeApi([() => json({ id: 1 })]);
    const c = client(api, { throttle: new Throttle({ minIntervalMs: 0, maxPerMinute: 2, maxWaitMs: 0 }) });
    await c.design(1);
    await c.design(2);
    const e = await failure(c.design(3));
    expect(e.status).toBe(429);
    expect(e.message).toContain("at most 2 requests per minute");
    expect(e.message).toContain("no request was sent");
    expect(api.calls).toHaveLength(2);
    // Cached answers cost nothing.
    await c.design(1);
    expect(api.calls).toHaveLength(2);
  });

  it("does not send a waiting request once another one was rate-limited", async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi([() => challenge(429), () => json({ id: 2 })]);
      const c = client(api, { throttle: new Throttle({ minIntervalMs: 1000 }) });
      const first = failure(c.design(1));
      const second = failure(c.design(2));
      await vi.advanceTimersByTimeAsync(1000);
      expect((await first).status).toBe(429);
      const e = await second;
      expect(e.message).toContain("no request was sent");
      expect(api.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the pause after a rate-limit answer within bounds", async () => {
    for (const [header, min, max] of [
      ["0", 4000, 5000],
      ["86400", 14 * 60_000, 15 * 60_000],
    ] as const) {
      const api = fakeApi([() => new Response("{}", { status: 429, headers: { "retry-after": header } })]);
      const throttle = new Throttle({ minIntervalMs: 0 });
      await failure(client(api, { throttle }).categories());
      expect(throttle.pausedFor()).toBeGreaterThan(min);
      expect(throttle.pausedFor()).toBeLessThanOrEqual(max);
    }
  });

  it("uses Retry-After when MakerWorld sends one", async () => {
    const api = fakeApi([
      () =>
        new Response("{}", {
          status: 429,
          headers: { "retry-after": "5", "content-type": "application/json" },
        }),
    ]);
    const throttle = new Throttle({ minIntervalMs: 0 });
    await failure(client(api, { throttle }).categories());
    expect(throttle.pausedFor()).toBeLessThanOrEqual(5000);
    expect(throttle.pausedFor()).toBeGreaterThan(4000);
  });

  it("retries reads after 5xx and network errors, but not writes", async () => {
    let n = 0;
    const flaky = fakeApi([() => (n++ === 0 ? json({ error: "bad gateway" }, 502) : json({ id: 1 }))]);
    expect(await client(flaky).design(1)).toEqual({ id: 1 });
    expect(flaky.calls).toHaveLength(2);

    let m = 0;
    const net = {
      calls: [],
      fetch: (async () => {
        if (m++ === 0) throw new TypeError("fetch failed");
        return json({ id: 2 });
      }) as typeof fetch,
    };
    expect(await client(net).design(2)).toEqual({ id: 2 });

    const down = fakeApi([() => json({ error: "boom" }, 500)]);
    const e = await failure(client(down).request("/x", { method: "POST", body: { a: 1 } }));
    expect(e.status).toBe(500);
    expect(down.calls).toHaveLength(1);
    expect(down.calls[0]!.body).toBe('{"a":1}');
  });

  it("gives up after the retries", async () => {
    const api = fakeApi([() => json({ error: "boom" }, 503)]);
    const e = await failure(client(api, { retries: 1 }).categories());
    expect(e.status).toBe(503);
    expect(api.calls).toHaveLength(2);
  });

  it("reports answers that are not JSON", async () => {
    const api = fakeApi([() => new Response("<html>maintenance</html>", { status: 200 })]);
    const e = await failure(client(api, { retries: 0 }).categories());
    expect(e.message).toMatch(/not JSON|unexpected/i);
  });

  it("times out slow requests", async () => {
    const slow = {
      calls: [],
      fetch: ((_u: unknown, init?: RequestInit) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => rej(init.signal?.reason ?? new Error("aborted")));
        })) as typeof fetch,
    };
    const e = await failure(client(slow, { timeoutMs: 20, retries: 0 }).categories());
    expect(e.message).toMatch(/timed out|did not answer/i);
  });

  it("caches per account and forgets on request", async () => {
    const api = fakeApi([() => json({ id: 1 })]);
    const cache = new ResponseCache();
    const anon = client(api, { cache });
    await anon.design(1);
    await anon.design(1);
    expect(api.calls).toHaveLength(1);
    const ada = client(api, { cache, token: "token-of-ada-1234" });
    await ada.design(1);
    expect(api.calls).toHaveLength(2);
    expect(ada.cacheScope).not.toContain("token-of-ada");
    anon.forget("/design-service/design/1");
    await anon.design(1);
    expect(api.calls).toHaveLength(3);
  });
});

describe("MakerWorldClient error paths", () => {
  const TOKEN = "tok-123456";
  const netError = (code: string, message = "fetch failed") =>
    Object.assign(new TypeError(message), { cause: Object.assign(new Error(code), { code }) });

  it("repeats a write whose connection was never made, but not one that may have arrived", async () => {
    let n = 0;
    const refused = fakeApi([
      () => {
        if (n++ === 0) throw netError("ECONNREFUSED");
        return json({ id: 1 });
      },
    ]);
    await client(refused, { token: TOKEN }).postComment(1, "x");
    expect(refused.calls).toHaveLength(2);

    const reset = fakeApi([
      () => {
        throw netError("ECONNRESET", `socket hang up token=${TOKEN}`);
      },
    ]);
    const e = await failure(client(reset, { token: TOKEN }).postComment(1, "x"));
    expect(reset.calls).toHaveLength(1);
    expect(e.message).toContain("Could not reach the MakerWorld API");
    expect(e.message).not.toContain(TOKEN);
  });

  it("does not take a bot-protection page or a non-JSON page with status 200 for an answer", async () => {
    const page = fakeApi([() => challenge(200)]);
    const blocked = await failure(client(page).categories());
    expect(blocked.status).toBe(403);
    expect(blocked.message).toContain("bot-protection");
    const html = fakeApi([
      () => new Response("<h1>Maintenance</h1>", { headers: { "content-type": "text/html" } }),
    ]);
    const down = await failure(client(html).categories());
    expect(down.status).toBe(502);
    expect(down.message).toContain("not JSON");
  });

  it("passes a plain-text error on and reads an empty answer as nothing", async () => {
    const plain = fakeApi([
      () =>
        new Response("Operation too frequent", { status: 400, headers: { "content-type": "text/plain" } }),
    ]);
    const e = await failure(client(plain, { token: TOKEN }).postComment(1, "x"));
    expect(e.status).toBe(400);
    expect(e.message).toContain("Operation too frequent");
    const empty = fakeApi([() => new Response(null, { status: 204 })]);
    await expect(client(empty, { token: TOKEN }).setFollow(1, true)).resolves.toBeUndefined();
  });

  it("gives up on a request that takes too long", async () => {
    const slow = fakeApi([
      (req) =>
        new Promise<Response>(() => {
          void req;
        }),
    ]);
    // The fake API ignores the signal, so wrap its fetch in one that honours it like the real one.
    const honouring: typeof fetch = (input, init) =>
      new Promise((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        slow.fetch(input, init).then(resolve, reject);
      });
    const e = await failure(
      client({ ...slow, fetch: honouring }, { timeoutMs: 20, retries: 0 }).categories(),
    );
    expect(e.message).toContain("did not answer within");
  });
});

describe("uploads", () => {
  it("accepts Bambu Lab hosts and S3 buckets over https only", () => {
    for (const ok of [
      "https://or-cloud-makerworld-prod.s3.us-west-2.amazonaws.com/makerworld/model/a.3mf?X-Amz-Signature=1",
      "https://bucket.s3.amazonaws.com/a.png",
      "https://makerworld.bblmw.com/makerworld/model/a.png",
    ])
      expect(isUploadHost(ok), ok).toBe(true);
    for (const bad of [
      "http://or-cloud-makerworld-prod.s3.us-west-2.amazonaws.com/a",
      "https://evil.example.com/a",
      "https://lambda-url.us-east-1.on.aws/a",
      "https://ec2-1-2-3-4.compute.amazonaws.com/a",
      "https://bblmw.com.evil.example/a",
      "not a url",
    ])
      expect(isUploadHost(bad), bad).toBe(false);
  });

  it("serves an upload from the CDN host without its signature", () => {
    expect(
      servedUrl(
        "https://or-cloud-makerworld-prod.s3.us-west-2.amazonaws.com/makerworld/model/20261202/1/a.3mf?X-Amz-Signature=x",
        "https://makerworld.bblmw.com",
      ),
    ).toBe("https://makerworld.bblmw.com/makerworld/model/20261202/1/a.3mf");
    expect(servedUrl("https://b.s3.amazonaws.com/x.png?sig=1", "")).toBe("https://b.s3.amazonaws.com/x.png");
  });

  it("scrubs putFile network errors to error code only without leaking presigned query params", async () => {
    const signedUrl =
      "https://or-cloud-makerworld-prod.s3.us-west-2.amazonaws.com/makerworld/model/a.png?X-Amz-Signature=SECRET_SIG";
    const netFail = fakeApi([
      () => {
        const err = new Error(`request to ${signedUrl} failed`);
        (err as { cause?: unknown }).cause = { code: "ECONNRESET" };
        throw err;
      },
    ]);
    const e = await failure(
      client(netFail, { token: TOKEN }).putFile(signedUrl, new Blob(["x"]), {
        name: "a.png",
        contentType: "image/png",
      }),
    );
    expect(e.message).toContain("ECONNRESET");
    expect(e.message).not.toContain("SECRET_SIG");
    expect(e.message).not.toContain("X-Amz-Signature");
  });
});

describe("v3 draft client methods", () => {
  it("reads v3DraftCount, omits X-BBL-* headers, and unwraps draftDetail responses safely", async () => {
    const seenBblHeaders: (string | null)[] = [];
    const api = fakeApi([
      ({ path, query, headers }) => {
        for (const name of [
          "x-bbl-client-type",
          "x-bbl-client-version",
          "x-bbl-app-source",
          "x-bbl-client-name",
        ]) {
          seenBblHeaders.push(headers.get(name));
        }
        if (path === "/design-service/my/design/draft/v3/count")
          return json({
            countList: [{ status: "Reviewing", count: 1 }],
            editDraftId: 0,
            designId: query.get("designId"),
          });
        if (path === "/design-service/edit/my/design/draft") return json({ id: 10 });
        if (path === "/design-service/my/draft/detail/10")
          return json({ draftInfo: { draftId: 10, modelId: "M1" } });
        if (path === "/design-service/my/draft/detail/11") return json({ draftId: 11, modelId: "M2" });
        if (path === "/design-service/my/draft/detail/12") return new Response(null, { status: 204 });
        return undefined;
      },
    ]);
    const c = client(api, { token: TOKEN });
    const count = await c.v3DraftCount(40146, "editDesign");
    expect(count.countList?.[0]).toEqual({ status: "Reviewing", count: 1 });
    await expect(c.openEditDraft({ designId: 40146, draftType: "editDesign" })).resolves.toEqual({ id: 10 });
    await expect(c.draftDetail(10)).resolves.toMatchObject({ draftId: 10, modelId: "M1" });
    await expect(c.draftDetail(11)).resolves.toMatchObject({ draftId: 11, modelId: "M2" });
    await expect(c.draftDetail(12)).resolves.toEqual({});
    expect(seenBblHeaders.every((v) => v === null)).toBe(true);
  });
});

describe("print profile client methods", () => {
  it("caches IoT slicer compatibility and invalidates design cache on profile mutations", async () => {
    let compatHits = 0;
    let designHits = 0;
    const api = fakeApi([
      ({ method, path }) => {
        if (method === "GET" && path === "/iot-service/api/slicer/device/compatibility") {
          compatHits++;
          return json({ compatibility: { dev_model_name: "BL-P001", nozzle_diameter: 0.4 } });
        }
        if (method === "GET" && path === "/design-service/design/40999") {
          designHits++;
          return json({ id: 40999, title: "Test" });
        }
        if (method === "POST" && path === "/design-service/generate/design/modelid")
          return json({ modelId: "M99" });
        if (method === "POST" && path === "/design-service/create/design/v3/draft") return json({ id: 55 });
        if (method === "POST" && path === "/design-service/batch/my/model/slice") return json({ errCode: 0 });
        if (method === "POST" && path === "/design-service/batch/my/model/query")
          return json({ errCode: 0, modelSliceEntityList: [{ status: "success", profileId: 10 }] });
        if (method === "GET" && path === "/design-service/my/instance/77/profilefile")
          return json({ f3mf: { name: "a.3mf", url: "https://makerworld.bblmw.com/a.3mf" } });
        if (
          (method === "DELETE" && path === "/design-service/my/instance/77") ||
          (method === "PUT" &&
            /^\/design-service\/(my\/instance\/77\/.+|design\/40999\/instancesOrder)$/.test(path))
        ) {
          return new Response("", { status: 200 });
        }
        return undefined;
      },
    ]);

    const c = client(api, { token: TOKEN });
    await c.slicerCompatibility("X1C 0.4");
    await c.slicerCompatibility("X1C 0.4");
    expect(compatHits).toBe(1);

    await c.design(40999);
    await c.setPrintProfileOnline(77, false, undefined, 40999);
    await c.design(40999);
    expect(designHits).toBe(2);

    await c.setPrintProfileAuthorsChoice(77, true, undefined, 40999);
    await c.removeThirdPartyProfile(77, undefined, 40999);
    await c.deletePrintProfile(77, undefined, 40999);
    await c.reorderPrintProfiles(40999, [78, 77]);
    await expect(
      c.generateModelId({ title: "T", draftType: "newInstance", designId: 40999 }),
    ).resolves.toEqual({
      modelId: "M99",
    });
    await expect(
      c.createV3Draft({ draftType: "newInstance", originDesignId: 40999, modelId: "M99", draftExtInfo: {} }),
    ).resolves.toEqual({ id: 55 });
    await expect(
      c.startModelSlice({
        bizType: "draft_submit",
        draftType: "newInstance",
        modelId: "M99",
        requestList: [{ bizKey: "b1", modelFile: "u", title: "T" }],
      }),
    ).resolves.toEqual({ errCode: 0 });
    await expect(
      c.queryModelSlice({ modelId: "M99", requestList: [{ bizType: "draft_submit", bizKey: "b1" }] }),
    ).resolves.toMatchObject({ errCode: 0 });
    await expect(c.myProfileFile(77)).resolves.toMatchObject({ f3mf: { name: "a.3mf" } });
  });
});
