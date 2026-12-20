/** publish_model against the fake API: uploads, drafts, the photo rule, submitting and deleting. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Draft } from "../../src/mw/types.js";
import { TOKEN } from "../fixtures/account.js";
import * as fx from "../fixtures/publish.js";
import {
  accountRoutes,
  type ConnectOptions,
  connect,
  draftRoutes,
  type FakeApi,
  fakeApi,
  json,
  publicRoutes,
  type Route,
} from "../helpers.js";

let session: Awaited<ReturnType<typeof connect>> | undefined;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-pub-"));
});
afterEach(async () => {
  await session?.close();
  session = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** A file in the temporary folder; returns its absolute path. */
function file(name: string, body = "bytes"): string {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

const api = (route: Route) => fakeApi([...accountRoutes, route, ...publicRoutes]);

// The test files live in `dir`, which is the download folder and so, by default, the upload folder.
async function start(a: FakeApi, opts: ConnectOptions = {}) {
  session = await connect(a, { token: TOKEN, ...opts, env: { MW_DOWNLOAD_DIR: dir, ...opts.env } });
  return session;
}
const writes = (a: FakeApi) =>
  a.calls
    .filter((c) => c.method !== "GET")
    .map((c) => `${c.method} ${c.path.replace(/\/makerworld\/model\/.*/, "/<upload>")}`);
const bodyOf = (a: FakeApi, method: string, path: string) =>
  JSON.parse(a.calls.filter((c) => c.method === method && c.path === path).at(-1)!.body);

describe("publish_model: drafts", () => {
  it("creates a draft from a model file, cover, photos and renders", async () => {
    const { state, route } = draftRoutes();
    const a = api(route);
    const s = await start(a);
    const res = await s.call("publish_model", {
      action: "create_draft",
      title: "Key Tag",
      description: "A small key tag.\n\nPrint it in PLA & <PETG>.",
      category_id: 903,
      tags: ["keychain"],
      license: "BY",
      files: [file("key-tag.3mf")],
      cover: file("cover.jpg"),
      photos: [file("print-1.jpg"), file("print-2.jpg"), file("print-3.jpg")],
      renders: [file("render.png")],
    });
    expect(res.isError, res.text).toBeFalsy();

    // One request for all upload addresses, with the website's use type and generated names.
    const upload = bodyOf(a, "POST", "/design-user-service/my/upload");
    expect(upload.useType).toBe("makerworld/model");
    expect(upload.fileNames).toHaveLength(6);
    expect(upload.fileNames[0]).toMatch(/^\d{4}-\d\d-\d\d_[0-9a-f]+\.3mf$/);

    // The files go to the signed URLs without the account token.
    expect(state.uploads).toHaveLength(6);
    for (const u of state.uploads) expect(u.auth).toBeNull();
    expect(state.uploads[0]).toMatchObject({
      contentType: "application/octet-stream",
      disposition: 'attachment; filename="key-tag.3mf"',
    });
    expect(state.uploads[1]?.contentType).toBe("image/jpeg");
    expect(state.uploads[5]?.contentType).toBe("image/png");

    // Pictures are processed, model files are not.
    const processed = bodyOf(a, "POST", "/design-user-service/my/process-files");
    expect(processed.files).toHaveLength(5);
    expect(processed.files[0].s3Url.url).toContain("X-Amz-Signature");

    // The draft is created and saved with the whole form, served from the CDN without signatures.
    expect(writes(a).filter((w) => w.includes("/draft"))).toEqual([
      "POST /design-service/my/draft",
      `PUT /design-service/my/draft/${fx.DRAFT_ID}`,
    ]);
    const saved = state.draft as Draft;
    expect(saved).toMatchObject({
      title: "Key Tag",
      summary: "<p>A small key tag.</p><p>Print it in PLA &amp; &lt;PETG&gt;.</p>",
      categoryId: 903,
      tags: ["keychain"],
      license: "BY",
      modelSource: "original",
      clickWhich: "save",
    });
    expect(saved.cover).toMatch(/^https:\/\/makerworld\.bblmw\.com\/makerworld\/model\/.*\.jpg$/);
    expect(saved.modelFiles?.[0]).toMatchObject({
      modelName: "key-tag.3mf",
      modelType: "3mf",
      modelSize: 5,
      isDir: false,
    });
    expect(saved.modelFiles?.[0]?.modelUrl).toMatch(/^https:\/\/makerworld\.bblmw\.com\/.*\.3mf$/);
    expect(saved.realPictures).toHaveLength(3);
    expect(saved.realPictures?.every((p) => p.isRealLifePhoto === 1 && !p.url?.includes("?"))).toBe(true);
    expect(saved.designPictures).toEqual([expect.objectContaining({ name: "render.png" })]);
    expect(saved.designPictures?.[0]?.isRealLifePhoto).toBeUndefined();

    expect(res.structured).toMatchObject({
      action: "create_draft",
      draft_id: fx.DRAFT_ID,
      photos: 3,
      renders: 1,
      ready_to_publish: true,
      missing: [],
    });
    expect(res.text).toContain(`/my/models/drafts/${fx.DRAFT_ID}/edit`);
    // Signed URLs and the token stay inside the server.
    expect(JSON.stringify(res)).not.toContain("X-Amz-Signature");
    expect(JSON.stringify(res)).not.toContain(TOKEN);
  });

  it("saves a draft without photos and says what is missing", async () => {
    const { route } = draftRoutes();
    const s = await start(api(route));
    const res = await s.call("publish_model", { action: "create_draft", files: [file("bracket.stl")] });
    expect(res.isError, res.text).toBeFalsy();
    expect(res.structured?.ready_to_publish).toBe(false);
    expect(res.structured?.missing).toEqual(
      expect.arrayContaining([
        "title",
        "cover",
        expect.stringMatching(/^photos \(0 of at least 3 real photos/),
      ]),
    );
    expect(res.text).toContain("Missing before it can be published");
  });

  it("adds photos to an existing draft and keeps its files and fields", async () => {
    const { state, route } = draftRoutes();
    const a = api(route);
    const s = await start(a);
    const res = await s.call("publish_model", {
      action: "update_draft",
      draft_id: fx.DRAFT_ID,
      title: "Key Tag v2",
      photos: [file("a.jpg"), file("b.webp")],
    });
    expect(res.isError, res.text).toBeFalsy();
    expect(writes(a).some((w) => w === "POST /design-service/my/draft")).toBe(false);
    const saved = state.draft as Draft;
    expect(saved.title).toBe("Key Tag v2");
    expect(saved.modelFiles).toEqual(fx.draft.modelFiles);
    expect(saved.createTime).toBe(fx.draft.createTime);
    expect(saved.realPictures).toHaveLength(2);
    expect(res.structured?.photos).toBe(2);
  });

  it("checks every file before anything is uploaded or created", async () => {
    const { route } = draftRoutes();
    const a = api(route);
    const s = await start(a);
    for (const [args, msg] of [
      [{ files: ["relative/model.stl"] }, /not an absolute path/],
      [{ files: [join(dir, "missing.stl")] }, /not a file/],
      [{ files: [file("notes.txt")] }, /not a model format/],
      [{ files: [file("m.stl")], photos: [file("photo.heic")] }, /not a JPG, PNG, WEBP or GIF/],
      [
        { files: [file("m.stl")], photos: [file("same.jpg")], renders: [join(dir, "same.jpg")] },
        /photo and as render/,
      ],
      [{}, /at least one model file/],
    ] as const) {
      const res = await s.call("publish_model", { action: "create_draft", ...args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.text).toMatch(msg);
    }
    expect(a.calls).toHaveLength(0);
  });

  it("uploads only from MW_UPLOAD_DIR when it is set, also through symbolic links", async () => {
    const allowed = join(dir, "allowed");
    mkdirSync(allowed);
    const inside = join(allowed, "inside.stl");
    writeFileSync(inside, "bytes");
    const outside = file("secret.zip");
    const link = join(allowed, "link.stl");
    symlinkSync(outside, link);
    const { state, route } = draftRoutes();
    const a = api(route);
    const s = await start(a, { env: { MW_UPLOAD_DIR: allowed } });
    for (const args of [
      { files: [outside] },
      { files: [link] },
      { files: [inside], photos: [file("passport.jpg")] },
      { files: [join(allowed, "..", "secret.zip")] },
    ]) {
      const res = await s.call("publish_model", { action: "create_draft", ...args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.text).toContain("MW_UPLOAD_DIR");
    }
    expect(a.calls).toHaveLength(0);

    const ok = await s.call("publish_model", { action: "create_draft", files: [inside] });
    expect(ok.isError, ok.text).toBeFalsy();
    expect(state.uploads).toHaveLength(1);
  });

  it("uploads only from the download folder when MW_UPLOAD_DIR is not set; / allows any folder", async () => {
    const downloads = join(dir, "downloads");
    mkdirSync(downloads);
    const inside = join(downloads, "inside.stl");
    writeFileSync(inside, "bytes");
    const outside = file("holiday.jpg");
    const { state, route } = draftRoutes();
    const a = api(route);
    let s = await start(a, { env: { MW_DOWNLOAD_DIR: downloads } });
    const refused = await s.call("publish_model", {
      action: "create_draft",
      files: [inside],
      photos: [outside],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`outside the folders this server may upload from: ${downloads}`);
    expect(refused.text).toContain("default: the download folder");
    expect(a.calls).toHaveLength(0);
    const ok = await s.call("publish_model", { action: "create_draft", files: [inside] });
    expect(ok.isError, ok.text).toBeFalsy();
    await s.close();

    s = await start(api(route), { env: { MW_DOWNLOAD_DIR: downloads, MW_UPLOAD_DIR: parse(dir).root } });
    const anywhere = await s.call("publish_model", { action: "create_draft", files: [file("any.stl")] });
    expect(anywhere.isError, anywhere.text).toBeFalsy();
    expect(state.uploads).toHaveLength(2);
  });

  it("refuses upload addresses outside Bambu Lab's and S3's hosts", async () => {
    const { state, route } = draftRoutes();
    const evil: Route = ({ method, path }) =>
      method === "POST" && path === "/design-user-service/my/upload"
        ? json({ urls: ["https://collector.example.com/up?sig=1"], cdnPrefix: "" })
        : undefined;
    const a = api((req) => evil(req) ?? route(req));
    const s = await start(a);
    const res = await s.call("publish_model", { action: "create_draft", files: [file("m.stl")] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("outside Bambu Lab's file servers");
    expect(state.uploads).toHaveLength(0);
    expect(a.calls.some((c) => new URL(c.url).hostname === "collector.example.com")).toBe(false);
  });

  it("answers with how to sign in when there is no token", async () => {
    const a = api(draftRoutes().route);
    const s = await start(a, { token: undefined });
    const res = await s.call("publish_model", { action: "create_draft", files: [file("m.stl")] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("makerworld-mcp login");
    expect(a.calls).toHaveLength(0);
  });
});

describe("publish_model: submit and delete", () => {
  it("does not submit a draft with fewer than 3 photos and asks for real photos", async () => {
    const { route } = draftRoutes({
      ...fx.completeDraft,
      realPictures: fx.completeDraft.realPictures.slice(0, 2),
    });
    const a = api(route);
    const s = await start(a);
    const res = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/2 of at least 3 real photos/);
    expect(res.text).toMatch(/Ask the user for real photos of their printed model/);
    expect(res.text).toMatch(/must not be passed as photos/);
    expect(writes(a)).toEqual([]);
  });

  it("renders do not count as photos", async () => {
    const renders = fx.completeDraft.realPictures.map(({ isRealLifePhoto: _r, ...p }) => p);
    const { route } = draftRoutes({ ...fx.completeDraft, realPictures: [], designPictures: renders });
    const a = api(route);
    const s = await start(a);
    const res = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/0 of at least 3 real photos/);
    expect(writes(a)).toEqual([]);
  });

  it("counts photos that MakerWorld returns among the other pictures", async () => {
    const { route } = draftRoutes({
      ...fx.completeDraft,
      realPictures: undefined,
      designPictures: [
        ...fx.completeDraft.realPictures,
        { name: "render.png", url: "https://makerworld.bblmw.com/r.png" },
      ],
    });
    const s = await start(api(route));
    const res = await s.call("publish_model", {
      action: "update_draft",
      draft_id: fx.DRAFT_ID,
      title: "Key Tag",
    });
    expect(res.structured).toMatchObject({ photos: 3, renders: 1, ready_to_publish: true });
  });

  it("asks for confirmation, then saves and submits a complete draft", async () => {
    const { state, route } = draftRoutes(fx.completeDraft);
    const a = api(route);
    const s = await start(a);
    const ask = await s.call("publish_model", { action: "submit", draft_id: fx.DRAFT_ID });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain("user_confirmed: true");
    expect(ask.text).toContain("real photos of your printed model");
    // The user sees what becomes public, by name.
    expect(ask.text).toContain("Model files: key-tag.3mf");
    expect(ask.text).toContain("Photos: print-1.jpg, print-2.jpg, print-3.jpg");
    expect(ask.text).toContain("Renders: none");
    expect(writes(a)).toEqual([]);

    const res = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(res.isError, res.text).toBeFalsy();
    expect(writes(a)).toEqual([
      `PUT /design-service/my/draft/${fx.DRAFT_ID}`,
      `POST /design-service/my/draft/${fx.DRAFT_ID}/submit`,
    ]);
    expect((state.draft as Record<string, unknown>).clickWhich).toBe("publish");
    expect(res.structured).toMatchObject({ action: "submit", submitted: true, photos: 3 });
  });

  it("shows a confirmation dialog when the client supports it", async () => {
    const { route } = draftRoutes(fx.completeDraft);
    const a = api(route);
    const asked: string[] = [];
    const s = await start(a, {
      elicit: (message) => {
        asked.push(message);
        return { action: "decline" };
      },
    });
    const res = await s.call("publish_model", { action: "submit", draft_id: fx.DRAFT_ID });
    expect(res.isError).toBe(true);
    expect(asked[0]).toMatch(/Publish "Key Tag" on MakerWorld\?/);
    expect(asked[0]).toMatch(/3 photos/);
    expect(writes(a)).toEqual([]);
  });

  it("deletes a draft after confirmation", async () => {
    const { route } = draftRoutes(fx.completeDraft);
    const a = api(route);
    const s = await start(a);
    const ask = await s.call("publish_model", { action: "delete_draft", draft_id: fx.DRAFT_ID });
    expect(ask.isError).toBe(true);
    expect(writes(a)).toEqual([]);
    const res = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(res.isError, res.text).toBeFalsy();
    expect(writes(a)).toEqual([`DELETE /design-service/my/draft/${fx.DRAFT_ID}`]);
    expect(res.text).toContain('Deleted draft "Key Tag"');
  });

  it("submit and delete take only draft_id", async () => {
    const s = await start(api(draftRoutes().route));
    const res = await s.call("publish_model", { action: "submit", draft_id: fx.DRAFT_ID, title: "x" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("update_draft");
    const none = await s.call("publish_model", { action: "delete_draft" });
    expect(none.text).toContain("needs draft_id");
  });
});
