/** publish_model against the fake API: uploads, drafts, the photo rule, submitting and deleting. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Draft, DraftExtInfo } from "../../src/mw/types.js";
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
  v3DraftRoutes,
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

describe("publish_model published model editing (v3)", () => {
  const writes = (a: FakeApi) =>
    a.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

  it("opens edit draft without writing when only design_id is supplied", async () => {
    const { route } = v3DraftRoutes();
    const a = api(route);
    const s = await start(a);

    const res = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(res.isError, res.text).toBeFalsy();
    expect(writes(a)).toEqual(["POST /design-service/edit/my/design/draft"]);
    expect(res.structured).toMatchObject({
      action: "edit_published",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      photos: 3,
      has_cover: true,
      ready_to_publish: true,
    });
    expect(res.text).toContain(`/my/creator-center/upload/${fx.V3_DRAFT_ID}/info`);
  });

  it("updates metadata, visibility, cover, photos/renders and files while preserving profiles and flags", async () => {
    const seed = structuredClone(fx.v3DraftInfo);
    seed.draftExtInfo.modelAssets.originModelFiles.push({
      isDir: true,
      dirName: "CAD",
      unikey: "dir-1",
      modelName: "",
      modelFileName: "",
      modelSize: 0,
      modelType: "",
      modelUpdateTime: "",
      modelUrl: "",
      protected: false,
      children: [
        {
          modelName: "inside-dir.stl",
          modelFileName: "inside-dir.stl",
          modelSize: 4000,
          modelType: "stl",
          modelUpdateTime: "2026-12-02T12:52:29.992Z",
          modelUrl: "https://makerworld.bblmw.com/makerworld/model/20261202/3003/inside-dir.stl",
          protected: false,
          isDir: false,
          unikey: "leaf-in-dir-1",
        },
      ],
    } as never);
    seed.draftExtInfo.modelBaseInfo.designPictures = [
      {
        name: "old-render.png",
        url: "https://makerworld.bblmw.com/makerworld/model/20261202/3003/old-render.png",
        isRealLifePhoto: -1,
        isCompression: 0,
      },
    ] as never;

    const { state, route } = v3DraftRoutes(seed);
    const a = api(route);
    const s = await start(a);

    const res = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      title: "Key Tag Revised",
      description: "Line one\n\nLine two",
      category_id: 903,
      tags: ["updated", "edc"],
      license: "CC0",
      visibility: "private",
      remove_files: ["inside-dir.stl"],
      files: [file("revised.step", "step-bytes")],
      cover: file("new-cover.jpg"),
      remove_pictures: ["PRINT-1.JPG", "old-render.png"],
      photos: [file("new-print.jpg")],
      renders: [file("new-render.png")],
    });
    expect(res.isError, res.text).toBeFalsy();
    const ext = state.v3.draftExtInfo as DraftExtInfo;
    expect(ext.modelBaseInfo?.title).toBe("Key Tag Revised");
    expect(ext.modelBaseInfo?.summary).toBe("<p>Line one</p><p>Line two</p>");
    expect(ext.modelBaseInfo?.tags).toEqual(["updated", "edc"]);
    expect(ext.modelBaseInfo?.cover).toMatch(/\.jpg$/);
    expect(ext.modelSetting?.licenseId).toBe(1);
    expect(ext.modelSetting?.designPrivate).toBe(3);
    // Untouched existing realPictures keep isRealLifePhoto: 0; new photo gets 1.
    expect(ext.modelBaseInfo?.realPictures).toHaveLength(3);
    expect(ext.modelBaseInfo?.realPictures?.[0]?.isRealLifePhoto).toBe(0);
    expect(ext.modelBaseInfo?.realPictures?.[2]).toMatchObject({ name: "new-print.jpg", isRealLifePhoto: 1 });
    expect(ext.modelBaseInfo?.designPictures).toHaveLength(1);
    expect(ext.modelBaseInfo?.designPictures?.[0]).toMatchObject({
      name: "new-render.png",
      isRealLifePhoto: -1,
    });
    // Directory emptied by remove_files is dropped; original key-tag.step stays + revised.step added.
    expect(ext.modelAssets?.originModelFiles?.map((f) => f.modelName)).toEqual([
      "key-tag.step",
      "revised.step",
    ]);
    // Print profiles remain untouched.
    expect(ext.modelInstanceList).toHaveLength(1);
    expect(res.structured).toMatchObject({
      action: "edit_published",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      photos: 3,
      renders: 1,
      ready_to_publish: true,
    });
  });

  it("supports replace_files and replace_pictures on edit_published", async () => {
    const { state, route } = v3DraftRoutes();
    const a = api(route);
    const s = await start(a);
    const res = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      replace_files: true,
      files: [file("only.stl")],
      replace_pictures: true,
      photos: [file("p1.jpg"), file("p2.jpg"), file("p3.jpg")],
    });
    expect(res.isError, res.text).toBeFalsy();
    const ext = state.v3.draftExtInfo as DraftExtInfo;
    expect(ext.modelAssets?.originModelFiles?.map((f) => f.modelName)).toEqual(["only.stl"]);
    expect(ext.modelBaseInfo?.realPictures?.map((p) => p.name)).toEqual(["p1.jpg", "p2.jpg", "p3.jpg"]);
  });

  it("rejects invalid edit_published inputs before calling upload or draft save", async () => {
    const { route } = v3DraftRoutes();
    const a = api(route);
    const s = await start(a);

    expect((await s.call("publish_model", { action: "edit_published" })).text).toContain("needs design_id");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          draft_id: 1,
        })
      ).text,
    ).toContain("omit draft_id");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          replace_files: true,
        })
      ).text,
    ).toContain("replace_files needs files");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          replace_pictures: true,
        })
      ).text,
    ).toContain("replace_pictures needs");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          tags: Array.from({ length: 11 }, (_, i) => `t${i}`),
        })
      ).text,
    ).toContain("at most 10 tags");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          remove_files: ["nope.stl"],
        })
      ).text,
    ).toContain("Could not find file(s)");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          remove_pictures: ["nope.jpg"],
        })
      ).text,
    ).toContain("Could not find picture(s)");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          files: [file("key-tag.step")],
        })
      ).text,
    ).toContain("already has a raw file");
    expect(
      (
        await s.call("publish_model", {
          action: "edit_published",
          design_id: fx.PUBLISHED_DESIGN_ID,
          renders: Array.from({ length: 14 }, (_, i) => file(`r${i}.png`)),
        })
      ).text,
    ).toContain("16 total media");
    expect(
      (
        await s.call("publish_model", {
          action: "create_draft",
          design_id: fx.PUBLISHED_DESIGN_ID,
          files: [file("a.stl")],
        })
      ).text,
    ).toContain("use edit_published");
  });

  it("submits, withdraws and discards a v3 edit_published draft with confirmations and cache reset", async () => {
    const seedIncomplete = structuredClone(fx.v3DraftInfo);
    seedIncomplete.draftExtInfo.modelBaseInfo.realPictures = [];
    const badRoute = v3DraftRoutes(seedIncomplete).route;
    let s = await start(api(badRoute));
    const incomplete = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(incomplete.isError).toBe(true);
    expect(incomplete.text).toContain("at least 3 real photos");

    const { route } = v3DraftRoutes();
    const a = api(route);
    s = await start(a);
    // Warm public model cache, verify mismatch check, decline, then submit & withdraw & delete.
    await s.call("get_model", { model: fx.PUBLISHED_DESIGN_ID });
    const readsBefore = a.calls.filter(
      (c) => c.path === `/design-service/design/${fx.PUBLISHED_DESIGN_ID}`,
    ).length;

    const mismatch = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: 999999,
      user_confirmed: true,
    });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.text).toContain("belongs to model");

    const ask = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain("review queue");

    const sub = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(sub.isError, sub.text).toBeFalsy();
    expect(sub.structured).toMatchObject({
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      submitted: true,
    });
    // Public cache was invalidated by submit: next get_model fetches again.
    await s.call("get_model", { model: fx.PUBLISHED_DESIGN_ID });
    expect(a.calls.filter((c) => c.path === `/design-service/design/${fx.PUBLISHED_DESIGN_ID}`).length).toBe(
      readsBefore + 1,
    );

    const w = await s.call("publish_model", {
      action: "withdraw_draft",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(w.isError, w.text).toBeFalsy();
    expect(w.structured).toMatchObject({
      action: "withdraw_draft",
      draft_id: fx.V3_DRAFT_ID,
      submitted: false,
    });

    const delAsk = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(delAsk.isError).toBe(true);

    const del = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(del.isError, del.text).toBeFalsy();
    expect(del.text).toContain(`Published model ${fx.PUBLISHED_DESIGN_ID} is unchanged`);
  });

  it("handles folder/URL removals, replace_pictures renders, Reviewing note and strict edge guards", async () => {
    const seedReview = structuredClone(fx.v3DraftInfo);
    seedReview.status = 10;
    seedReview.draftExtInfo.modelAssets.originModelFiles.push({
      isDir: true,
      dirName: "STEP_Source",
      unikey: "dir-step-1",
      modelName: "",
      modelFileName: "",
      modelSize: 0,
      modelType: "",
      modelUpdateTime: "",
      modelUrl: "",
      protected: false,
      children: [],
    } as never);
    seedReview.draftExtInfo.modelBaseInfo.designPictures = [
      {
        name: "r1.png",
        url: "https://makerworld.bblmw.com/makerworld/model/20261202/3003/r1.png",
        isRealLifePhoto: -1,
        isCompression: 0,
      },
    ] as never;

    const { state, route } = v3DraftRoutes(seedReview);
    const a = api(route);
    const s = await start(a);

    // Open-only shows Reviewing notice when draft status is 10.
    const opened = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(opened.isError, opened.text).toBeFalsy();
    expect(opened.text).toContain("currently in MakerWorld review");

    // Refuses edits when draft status is 10 without uploading or calling updateV3Draft.
    const blockedEdit = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      title: "Unconfirmed change",
      files: [file("should-not-upload.stl")],
    });
    expect(blockedEdit.isError).toBe(true);
    expect(blockedEdit.text).toContain("withdraw_draft");
    expect(blockedEdit.text).toContain(String(fx.V3_DRAFT_ID));
    expect(a.calls.some((c) => c.path === "/design-service/update/design/v3/draft")).toBe(false);
    expect(a.calls.some((c) => c.path === "/design-user-service/my/upload")).toBe(false);

    // After withdrawing (status back to 1), edits succeed again.
    state.v3.status = 1;

    // Remove folder by dirName, remove picture by URL + duplicate case filename, replace_pictures with renders.
    const edited = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      remove_files: ["STEP_Source", "step_source"],
      remove_pictures: [
        "https://makerworld.bblmw.com/makerworld/model/20261202/3003/photo1.jpg",
        "print-2.jpg",
        "PRINT-2.JPG",
      ],
      photos: [file("np1.jpg"), file("np2.jpg"), file("np3.jpg")],
      replace_pictures: true,
      renders: [file("nr1.png")],
      files: [file("extra-part.stl")],
    });
    expect(edited.isError, edited.text).toBeFalsy();
    const ext = state.v3.draftExtInfo as DraftExtInfo;
    expect(ext.modelAssets?.originModelFiles?.some((f) => f.isDir)).toBe(false);
    expect(ext.modelAssets?.originModelFiles?.find((f) => f.modelFileName === "extra-part.stl")).toBeTruthy();
    expect(ext.modelBaseInfo?.designPictures?.map((p) => p.name)).toEqual(["nr1.png"]);

    // Reject IMAGE_TYPES prototype property bypass (.constructor) and max origin files > 100.
    const protoBypass = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      photos: [file("bad.constructor")],
    });
    expect(protoBypass.isError).toBe(true);
    expect(protoBypass.text).toContain("JPG, PNG, WEBP or GIF");

    (state.v3.draftExtInfo as DraftExtInfo).modelAssets!.originModelFiles = Array.from(
      { length: 100 },
      (_, i) => ({
        modelName: `f${i}.stl`,
        modelFileName: `f${i}.stl`,
        modelSize: 10,
        modelUrl: "https://makerworld.bblmw.com/x.stl",
        isDir: false,
      }),
    );
    const tooManyFiles = await s.call("publish_model", {
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      files: [file("one-too-many.stl")],
    });
    expect(tooManyFiles.isError).toBe(true);
    expect(tooManyFiles.text).toContain("100 raw model files");

    // Reject standalone draft (designId: 0) when paired with design_id on submit / delete_draft.
    state.v3.designId = 0;
    const spoofSubmit = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(spoofSubmit.isError).toBe(true);
    expect(spoofSubmit.text).toContain("not an edit draft");

    const spoofDelete = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(spoofDelete.isError).toBe(true);
    expect(spoofDelete.text).toContain("not an edit draft");

    // withdraw_draft validation checks.
    expect((await s.call("publish_model", { action: "withdraw_draft" })).text).toContain("needs draft_id");
    expect(
      (await s.call("publish_model", { action: "withdraw_draft", draft_id: 1, title: "x" })).text,
    ).toContain("takes only draft_id");

    // submit confirmation shows visibility, license and real-photos warning; < 3 photos points to edit_published.
    state.v3.designId = fx.PUBLISHED_DESIGN_ID;
    (state.v3.draftExtInfo as DraftExtInfo).modelSetting!.licenseId = 1;
    (state.v3.draftExtInfo as DraftExtInfo).modelSetting!.designPrivate = 3;
    const ask = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
    });
    expect(ask.isError).toBe(true);
    expect(ask.text).toContain("private page (CC0)");
    expect(ask.text).toContain("suspend the account");

    (state.v3.draftExtInfo as DraftExtInfo).modelBaseInfo!.realPictures = [];
    const needPhotos = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    });
    expect(needPhotos.isError).toBe(true);
    expect(needPhotos.text).toContain("edit_published (photos)");
  });

  it("detects v3 edit drafts when submit or delete_draft omits design_id without affecting empty v2 drafts", async () => {
    const { route } = v3DraftRoutes();
    const a = api(route);
    let s = await start(a);

    const subMissingId = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.V3_DRAFT_ID,
      user_confirmed: true,
    });
    expect(subMissingId.isError).toBe(true);
    expect(subMissingId.text).toContain(`design_id: ${fx.PUBLISHED_DESIGN_ID}`);
    expect(a.calls.some((c) => c.path.endsWith("/submit"))).toBe(false);

    const delMissingId = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      user_confirmed: true,
    });
    expect(delMissingId.isError).toBe(true);
    expect(delMissingId.text).toContain(`design_id: ${fx.PUBLISHED_DESIGN_ID}`);
    expect(a.calls.some((c) => c.method === "DELETE")).toBe(false);

    await session?.close();
    session = undefined;

    // Empty v2 draft (designId: 0, no license/modelFiles) still uses the v2 path.
    const emptyV2 = {
      ...fx.draft,
      designId: 0,
      license: "",
      modelFiles: [],
    } as Draft;
    const { route: v2Route } = draftRoutes(emptyV2);
    s = await start(api(v2Route));
    const emptySubmit = await s.call("publish_model", {
      action: "submit",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(emptySubmit.isError).toBe(true);
    expect(emptySubmit.text).toContain("cannot be published yet");
    expect(emptySubmit.text).not.toContain("design_id");

    const emptyDelete = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.DRAFT_ID,
      user_confirmed: true,
    });
    expect(emptyDelete.isError, emptyDelete.text).toBeFalsy();
    expect(emptyDelete.text).toContain("Deleted draft");
  });

  it("update_draft refuses a v3 edit draft before uploading or saving anything", async () => {
    const { state, route } = v3DraftRoutes();
    const a = api(route);
    const s = await start(a);
    const before = structuredClone(state.v3);

    const res = await s.call("publish_model", {
      action: "update_draft",
      draft_id: fx.V3_DRAFT_ID,
      title: "Key Tag v2",
      files: [file("extra.stl")],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain(`edit_published (design_id: ${fx.PUBLISHED_DESIGN_ID}`);
    expect(writes(a)).toEqual([]);
    expect(state.uploads).toEqual([]);
    expect(state.v3).toEqual(before);
  });

  it("update_draft still changes an empty v2 draft", async () => {
    const { state, route } = draftRoutes({ ...fx.draft, designId: 0, license: "", modelFiles: [] });
    const s = await start(api(route));

    const res = await s.call("publish_model", {
      action: "update_draft",
      draft_id: fx.DRAFT_ID,
      title: "Key Tag v2",
    });
    expect(res.isError, res.text).toBeFalsy();
    expect(state.draft.title).toBe("Key Tag v2");
  });

  it("recognises an edit draft by its type when no design id comes back", async () => {
    const { route } = v3DraftRoutes({ ...fx.v3DraftInfo, designId: 0 });
    const a = api(route);
    const s = await start(a);

    for (const args of [{ action: "update_draft", title: "Key Tag v2" }, { action: "submit" }]) {
      const res = await s.call("publish_model", { ...args, draft_id: fx.V3_DRAFT_ID });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("edit draft");
      expect(res.text).toContain("design_id");
    }
    expect(writes(a)).toEqual([]);
  });

  it("update_draft leaves a new model's draft from the newer upload form alone", async () => {
    const seed = structuredClone(fx.v3DraftInfo);
    seed.designId = 0;
    seed.draftExtInfo.otherInfo.draftType = "newDesign";
    const { state, route } = v3DraftRoutes(seed);
    const a = api(route);
    const s = await start(a);

    const res = await s.call("publish_model", {
      action: "update_draft",
      draft_id: fx.V3_DRAFT_ID,
      title: "Key Tag v2",
      files: [file("extra.stl")],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("newer upload form");
    expect(res.text).toContain(`/upload/${fx.V3_DRAFT_ID}/info`);
    expect(writes(a)).toEqual([]);
    expect(state.uploads).toEqual([]);

    const del = await s.call("publish_model", {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      user_confirmed: true,
    });
    expect(del.isError, del.text).toBeFalsy();
  });
});
