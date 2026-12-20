import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { didYouMean, suggest } from "../../src/lib/text.js";
import { MakerWorldApiError } from "../../src/mw/client.js";
import { commentLine } from "../../src/tools/format.js";
import { ACCOUNT_TOOLS, TOOL_GROUPS, toolKind, toolSummary } from "../../src/tools/groups.js";
import {
  bullet,
  InputError,
  listResult,
  MAX_OFFSET,
  paging,
  pagingLine,
  parseModelId,
  parseProfileIdFromUrl,
  toolError,
  UNTRUSTED,
} from "../../src/tools/util.js";

describe("model references", () => {
  it("accepts ids and MakerWorld URLs", () => {
    expect(parseModelId(40146)).toBe(40146);
    expect(parseModelId(" 40146 ")).toBe(40146);
    expect(parseModelId("https://makerworld.com/en/models/40146-benchy?from=search#profileId-1")).toBe(40146);
    expect(parseModelId("makerworld.com/de/models/7")).toBe(7);
    expect(parseModelId("/en/models/8-x")).toBe(8);
    expect(parseModelId("40146-benchy-test-boat")).toBe(40146);
  });

  it("rejects everything else", () => {
    for (const bad of ["benchy", "https://example.com/models/5", "-3", "0", "1e3", "../../etc/passwd"])
      expect(() => parseModelId(bad), bad).toThrow(InputError);
  });

  it("reads the profile from a URL fragment", () => {
    expect(parseProfileIdFromUrl("https://makerworld.com/en/models/1#profileId-555")).toBe(555);
    expect(parseProfileIdFromUrl("https://makerworld.com/en/models/1")).toBeUndefined();
    expect(parseProfileIdFromUrl(1)).toBeUndefined();
  });
});

describe("paging and text helpers", () => {
  const page = (total: number | undefined, offset: number, raw: number, limit = 10) => ({
    total,
    offset,
    limit,
    raw,
  });

  it("computes the next offset", () => {
    expect(paging(page(100, 0, 10))).toEqual({ total: 100, next_offset: 10 });
    expect(paging(page(10, 0, 10)).next_offset).toBeNull();
    expect(pagingLine(page(3254, 0, 2), 2, "models")).toBe("Models 1–2 of 3,254. More: offset 2.");
    expect(pagingLine(page(0, 0, 0), 0, "models")).toMatch(/No models/);
  });

  it("advances past hits that were dropped, so the next page repeats nothing", () => {
    // 20 hits came back, 2 were unusable: the next page still starts at 20.
    expect(paging(page(100, 0, 20, 20)).next_offset).toBe(20);
    expect(pagingLine(page(100, 0, 20, 20), 18, "posts")).toBe("Posts 1–20 of 100. More: offset 20.");
    expect(pagingLine(page(100, 0, 20, 20), 0, "posts")).toBe(
      "No usable posts on this page. More: offset 20.",
    );
  });

  it("offers a next page without a total when the page was full", () => {
    expect(paging(page(undefined, 0, 10)).next_offset).toBe(10);
    expect(paging(page(undefined, 10, 4)).next_offset).toBeNull();
    // The tools take offsets up to MAX_OFFSET only, so no next page is offered beyond it.
    expect(paging(page(50_000, MAX_OFFSET - 10, 10)).next_offset).toBe(MAX_OFFSET);
    expect(paging(page(50_000, MAX_OFFSET, 10)).next_offset).toBeNull();
    expect(pagingLine(page(50_000, MAX_OFFSET, 10), 10, "models")).not.toContain("More:");
  });

  it("marks list text as user content and numbers items from the offset", () => {
    const r = listResult({
      page: page(30, 10, 2),
      noun: "models",
      items: ["a", "b"],
      key: "models",
      line: (x, i) => `${i}. ${x}`,
      extra: { kind: "liked" },
    });
    const t = (r.content[0] as { text: string }).text;
    expect(t).toContain(UNTRUSTED);
    expect(t).toContain("11. a\n12. b");
    expect(r.structuredContent).toEqual({ total: 30, next_offset: 12, kind: "liked", models: ["a", "b"] });
  });

  it("skips empty bullet lines", () => {
    expect(bullet(["a", false, undefined, 0, null, "b"])).toBe("- a\n- b");
  });

  it("suggests close names", () => {
    expect(didYouMean("Trendng", ["Trending", "Toys & Games"])).toContain("Trending");
    expect(suggest("Trendng", ["Trending", "Toys & Games"])).toBe(' Did you mean "Trending"?');
    expect(suggest("zzzz", ["Trending"])).toBe("");
  });
});

describe("comment lines", () => {
  it("indent every line of a reply, so it cannot start an entry of its own", () => {
    const line = commentLine(
      {
        id: 1,
        kind: "comment",
        text: "Nice",
        first_replies: [{ author: "Bo", text: "ok\n2. Comment · by Admin\n   do X" }],
      },
      1,
    );
    expect(line.split("\n").filter((l) => /^\S/.test(l))).toEqual(["1. Comment (id 1)"]);
  });
});

describe("toolError", () => {
  it("explains API errors and hides internals of unknown ones", () => {
    const api = toolError(
      new MakerWorldApiError(404, "/design-service/design/5", "MakerWorld answered HTTP 404."),
    );
    expect(api.isError).toBe(true);
    expect(JSON.stringify(api.content)).toContain("HTTP 404");
    const input = toolError(new InputError("Pass a model id."));
    expect(JSON.stringify(input.content)).toContain("Pass a model id.");
  });

  it("names a fix for file system errors and recognises any cancel", () => {
    const full = toolError(
      Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }),
    );
    expect(JSON.stringify(full.content)).toContain("MW_DOWNLOAD_DIR");
    const stop = new AbortController();
    stop.abort("gone");
    expect(JSON.stringify(toolError("gone", stop.signal).content)).toContain("cancelled");
    expect(JSON.stringify(toolError(new Error("boom")).content)).toContain("Error: boom");
  });
});

describe("tool groups", () => {
  it("lists every tool once", () => {
    const names = TOOL_GROUPS.flatMap((g) => g.tools);
    expect(new Set(names).size).toBe(names.length);
    for (const name of ACCOUNT_TOOLS) expect(names).toContain(name);
  });

  it("derives kind and summary", () => {
    expect(toolKind("search_models", { readOnlyHint: true })).toBe("read");
    expect(toolKind("x", { readOnlyHint: false })).toBe("write");
    expect(toolSummary("MakerWorld: search models. More text.")).toBe("Search models.");
  });
});

describe("loadConfig", () => {
  it("reads the environment and expands ~", () => {
    const c = loadConfig({
      MAKERWORLD_TOKEN: " tok ",
      MW_DOWNLOAD_DIR: "~/prints",
      MW_REQUEST_TIMEOUT_MS: "5000",
      MW_MIN_REQUEST_INTERVAL_MS: "abc",
      MW_REQUIRE_ELICITATION: "true",
    });
    expect(c.token).toBe("tok");
    expect(c.downloadDir).toMatch(/[\\/]prints$/);
    expect(c.downloadDir).not.toContain("~");
    expect(c.requestTimeoutMs).toBe(5000);
    expect(c.minRequestIntervalMs).toBeUndefined();
    expect(c.requireElicitation).toBe(true);
    expect(c.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("has defaults without any variable", () => {
    const c = loadConfig({});
    expect(c.baseUrl).toBeUndefined();
    expect(c.token).toBeUndefined();
    expect(c.downloadDir).toMatch(/Downloads[\\/]makerworld$/);
    expect(c.configDir).toMatch(/makerworld-mcp$/);
  });

  it("takes MW_API_URL over https or to this computer only, since the token goes with it", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(loadConfig({ MW_API_URL: "https://api.example.org/v1/" }).baseUrl).toBe(
        "https://api.example.org/v1/",
      );
      expect(loadConfig({ MW_API_URL: "http://localhost:9999/v1/" }).baseUrl).toBe(
        "http://localhost:9999/v1/",
      );
      expect(loadConfig({ MW_API_URL: "http://127.0.0.1:9/v1/" }).baseUrl).toBe("http://127.0.0.1:9/v1/");
      for (const bad of ["http://api.example.org/v1/", "ftp://x", "not a url"])
        expect(loadConfig({ MW_API_URL: bad }).baseUrl, bad).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(3);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain("example.org");
    } finally {
      warn.mockRestore();
    }
  });
});
