/** Regression test for resolveInsideDirs on case-insensitive macOS volumes (resolved path check). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN } from "../fixtures/account.js";
import { accountRoutes, connect, draftRoutes, fakeApi, publicRoutes } from "../helpers.js";

const realpathOverrides = vi.hoisted(() => new Map<string, string | Error>());

vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: vi.fn(async (p: Parameters<typeof actual.realpath>[0]) => {
      const key = String(p);
      if (realpathOverrides.has(key)) {
        const val = realpathOverrides.get(key)!;
        if (val instanceof Error) throw val;
        return val;
      }
      return actual.realpath(p);
    }),
  };
});

const originalPlatform = process.platform;
let session: Awaited<ReturnType<typeof connect>> | undefined;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-macos-vol-"));
  realpathOverrides.clear();
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
  realpathOverrides.clear();
  await session?.close();
  session = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("resolveInsideDirs resolved-path check", () => {
  it("accepts lexical casing mismatch on a case-insensitive volume while still rejecting outside targets", async () => {
    const downloadsCanonical = join(dir, "Downloads");
    const outsideCanonical = join(dir, "Outside");
    mkdirSync(downloadsCanonical, { recursive: true });
    mkdirSync(outsideCanonical, { recursive: true });

    const insideFile = join(downloadsCanonical, "part.stl");
    const outsideFile = join(outsideCanonical, "escape.stl");
    writeFileSync(insideFile, "solid part");
    writeFileSync(outsideFile, "secret");

    const insideWrongCase = join(dir, "downloads", "part.stl");
    const escapeInsideLex = join(dir, "downloads", "escape.stl");
    const missingOutside = join(outsideCanonical, "missing.stl");

    realpathOverrides.set(downloadsCanonical, downloadsCanonical);
    realpathOverrides.set(insideWrongCase, insideFile);
    realpathOverrides.set(escapeInsideLex, outsideFile);
    realpathOverrides.set(missingOutside, Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

    // Simulate non-win32 case-sensitive string comparison (as on macOS APFS/HFS+ case-insensitive).
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });

    const { state, route } = draftRoutes();
    const api = fakeApi([...accountRoutes, route, ...publicRoutes]);
    session = await connect(api, {
      token: TOKEN,
      env: { MW_UPLOAD_DIR: downloadsCanonical },
    });

    const ok = await session.call("publish_model", {
      action: "create_draft",
      files: [insideWrongCase],
    });
    expect(ok.isError, ok.text).toBeFalsy();
    expect(state.uploads).toHaveLength(1);

    const escaped = await session.call("publish_model", {
      action: "create_draft",
      files: [escapeInsideLex],
    });
    expect(escaped.isError).toBe(true);
    expect(escaped.text).toContain("MW_UPLOAD_DIR");

    const missing = await session.call("publish_model", {
      action: "create_draft",
      files: [missingOutside],
    });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("not a file on this computer");
  });
});
