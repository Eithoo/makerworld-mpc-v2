/**
 * Publishing models with the signed-in account: drafts with model files, cover and pictures, and
 * handing a draft to MakerWorld's review. Local servers only.
 *
 * A draft is private and can be deleted, so creating and changing one needs no confirmation.
 * Submitting makes the model public under the user's name and deleting cannot be undone: both ask.
 *
 * MakerWorld wants at least three real photos of a printed copy before it publishes a model, and
 * removes uploads that pass renders off as photos (repeat cases can cost the account). Photos and
 * renders are therefore separate inputs, and submitting refuses a draft with fewer than three photos.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, sep } from "node:path";
import * as z from "zod/v4";
import { expandHome } from "../config.js";
import { sleep } from "../lib/abort.js";
import { MakerWorldApiError, type MakerWorldClient, SITE_URL, servedUrl } from "../mw/client.js";
import { dialogTitle, fileSize, htmlToText, modelUrl, oneLine } from "../mw/mappers.js";
import {
  type Draft,
  type DraftExtInfo,
  type DraftModelFile,
  type DraftPicture,
  V3_LICENSE_IDS,
  type V3OriginModelFile,
  type V3PictureEntry,
  v3LicenseName,
} from "../mw/types.js";
import { requireAccount } from "./account.js";
import { LICENSES, resolveCategory } from "./discovery.js";
import { toolInput } from "./input.js";
import {
  bullet,
  confirmAction,
  declinedText,
  InputError,
  notConfirmed,
  PUBLIC_WRITE,
  safe,
  type ToolEnv,
  text,
  userConfirmed,
} from "./util.js";

/** Model formats the website accepts (its upload field, 2026-12). */
export const MODEL_EXTENSIONS = new Set(
  "3ds amf dwg dxf f3d factory fcstd iges ipt obj ply rsdoc scad shape shapr skp sldasm sldprt slvs step stl stp studio3 zip 3mf stpz".split(
    " ",
  ),
);
export const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};
/** MakerWorld's limits: 30 MB per picture, 16 pictures and 16 photos, 1.5 GB of model files. */
export const MAX_PICTURE_BYTES = 30 * 1024 * 1024;
export const MAX_MODEL_BYTES = 1610612736;
export const MAX_PICTURES = 16;
export const MIN_PHOTOS = 3;
export const MAX_TITLE = 50;
const MAX_ORIGIN_FILES = 100;
const MAX_V3_TAGS = 10;

export const draftUrl = (id: number) => `${SITE_URL}/en/my/models/drafts/${id}/edit`;
export const v3DraftUrl = (id: number) => `${SITE_URL}/en/my/creator-center/upload/${id}/info`;

export interface LocalFile {
  path: string;
  name: string;
  ext: string;
  size: number;
}

export type Kind = "model" | "picture";

function isWithinDir(target: string, root: string): boolean {
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  const t = norm(target);
  const r = norm(root);
  const prefix = r.endsWith(sep) ? r : r + sep;
  return t === r || t.startsWith(prefix);
}

async function resolveInsideDirs(
  path: string,
  dirs: readonly string[],
): Promise<{ missing: boolean; real?: string }> {
  const real = await realpath(path).catch(() => undefined);
  if (!real) return { missing: true, real: undefined };
  const roots = await Promise.all(dirs.map((d) => realpath(d).catch(() => undefined)));
  if (!roots.some((r) => r && isWithinDir(real, r))) return { missing: false, real: undefined };
  return { missing: false, real };
}

function checkExtension(fileName: string, kind: Kind, what: string): string {
  const ext = extname(fileName).slice(1).toLowerCase();
  if (kind === "picture") {
    if (!Object.hasOwn(IMAGE_TYPES, ext))
      throw new InputError(`${what} "${fileName}" is not a JPG, PNG, WEBP or GIF image.`);
  } else if (!MODEL_EXTENSIONS.has(ext)) {
    throw new InputError(
      `"${fileName}" is not a model format MakerWorld accepts (${[...MODEL_EXTENSIONS].join(", ")}).`,
    );
  }
  return ext;
}

export async function localFile(
  raw: string,
  kind: Kind,
  what: string,
  uploadDirs: readonly string[],
): Promise<LocalFile> {
  const path = expandHome(raw) ?? "";
  if (!isAbsolute(path))
    throw new InputError(`${what} "${raw}" is not an absolute path. Pass the full path of the file.`);
  const resolved = await resolveInsideDirs(path, uploadDirs);
  if (resolved.missing) throw new InputError(`${what} "${raw}" is not a file on this computer.`);
  if (!resolved.real)
    throw new InputError(
      `${what} "${raw}" is outside the folders this server may upload from: ${uploadDirs.join(", ")} (MW_UPLOAD_DIR; default: the download folder). Ask the user to move the file there or to change MW_UPLOAD_DIR.`,
    );
  const info = await stat(resolved.real).catch(() => undefined);
  if (!info?.isFile()) throw new InputError(`${what} "${raw}" is not a file on this computer.`);
  const name = basename(path);
  const ext = checkExtension(name, kind, what);
  const realExt = checkExtension(basename(resolved.real), kind, what);
  if (realExt !== ext && (kind === "picture" ? IMAGE_TYPES[ext] !== IMAGE_TYPES[realExt] : false)) {
    throw new InputError(`${what} "${name}" points to a different file type (${basename(resolved.real)}).`);
  }
  if (kind === "picture" && info.size > MAX_PICTURE_BYTES)
    throw new InputError(`${what} "${name}" is larger than MakerWorld's 30 MB limit for pictures.`);
  if (!info.size) throw new InputError(`${what} "${name}" is empty.`);
  return { path: resolved.real, name, ext, size: info.size };
}

/** The website's upload names: `yyyy-MM-dd_<random>.<ext>`. */
function uploadName(ext: string): string {
  return `${new Date().toISOString().slice(0, 10)}_${randomBytes(6).toString("hex")}.${ext}`;
}

export interface Uploaded extends LocalFile {
  /** Where MakerWorld serves the file. */
  url: string;
  /** The presigned URL; it stays inside this module. */
  uploadUrl: string;
}

export interface BufferUpload {
  name: string;
  ext: string;
  data: Buffer;
  kind: Kind;
}

export interface UploadedBuffer {
  name: string;
  ext: string;
  size: number;
  url: string;
  uploadUrl: string;
}

async function uploadBatch<T extends { name: string; ext: string; kind: Kind }>(
  c: MakerWorldClient,
  items: T[],
  toBlob: (item: T, contentType: string) => Promise<Blob>,
  signal: AbortSignal,
): Promise<{ item: T; url: string; uploadUrl: string }[]> {
  const out: { item: T; url: string; uploadUrl: string }[] = [];
  for (let i = 0; i < items.length; i += 20) {
    const batch = items.slice(i, i + 20);
    const res = await c.uploadUrls(
      batch.map((f) => uploadName(f.ext)),
      signal,
    );
    const urls = res.urls ?? [];
    if (urls.length !== batch.length)
      throw new MakerWorldApiError(502, "", "MakerWorld returned no upload addresses. Retry in a minute.");
    for (const [j, f] of batch.entries()) {
      const uploadUrl = urls[j]!;
      const contentType =
        f.kind === "picture" && Object.hasOwn(IMAGE_TYPES, f.ext)
          ? IMAGE_TYPES[f.ext]!
          : "application/octet-stream";
      await c.putFile(uploadUrl, await toBlob(f, contentType), { name: f.name, contentType }, signal);
      out.push({ item: f, uploadUrl, url: servedUrl(uploadUrl, res.cdnPrefix) });
    }
  }
  const pictures = out.filter((r) => r.item.kind === "picture");
  if (pictures.length) await processPictures(c, pictures, signal);
  return out;
}

/** Uploads local files the way the website does and returns where MakerWorld serves them. */
export async function uploadFiles(
  c: MakerWorldClient,
  files: (LocalFile & { kind: Kind })[],
  signal: AbortSignal,
): Promise<Uploaded[]> {
  const uploaded = await uploadBatch(c, files, (f) => openAsBlob(f.path), signal);
  return uploaded.map(({ item, url, uploadUrl }) => ({ ...item, url, uploadUrl }));
}

/** Uploads in-memory buffers (such as PNGs extracted from a `.3mf`) without writing to disk. */
export async function uploadBuffers(
  c: MakerWorldClient,
  files: BufferUpload[],
  signal: AbortSignal,
): Promise<UploadedBuffer[]> {
  const uploaded = await uploadBatch(
    c,
    files,
    async (f, contentType) => new Blob([new Uint8Array(f.data)], { type: contentType }),
    signal,
  );
  return uploaded.map(({ item, url, uploadUrl }) => ({
    name: item.name,
    ext: item.ext,
    size: item.data.length,
    url,
    uploadUrl,
  }));
}

/**
 * The website lets MakerWorld process every uploaded image and waits for it. Best effort: the
 * draft works without it, so a failure here does not stop the upload.
 */
async function processPictures(c: MakerWorldClient, pictures: { uploadUrl: string }[], signal: AbortSignal) {
  try {
    const { taskId } = await c.processFiles(
      pictures.map((p) => p.uploadUrl),
      signal,
    );
    if (taskId === undefined || taskId === "") return;
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(1500, signal);
      const res = await c.processStatus(taskId, signal);
      const states = (res.resultList ?? []).map((r) => r.status ?? "");
      if (states.every((s) => ["SUCCESS", "FAILED", "NOT_EXIST"].includes(s))) return;
    }
  } catch (e) {
    if (signal.aborted) throw e;
  }
}

export function modelFileEntry(f: Uploaded): DraftModelFile {
  return {
    modelName: f.name,
    modelSize: f.size,
    modelUrl: f.url,
    modelType: f.ext,
    modelUpdateTime: new Date().toISOString(),
    thumbnailName: `${f.name.slice(0, f.name.length - f.ext.length - 1)}.jpeg`,
    thumbnailSize: 0,
    thumbnailUrl: "",
    isAutoGenerated: false,
    isDir: false,
    unikey: randomUUID(),
    note: "",
    scadConfig: "",
    protected: false,
  };
}

export function v3OriginFileEntry(f: Uploaded): V3OriginModelFile {
  return {
    ...modelFileEntry(f),
    modelFileName: f.name,
    dirName: "",
    scadStatus: 0,
    children: [],
    hasAssemblyPic: false,
  };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Plain text → the HTML the website's editor stores (a paragraph per blank-line block). */
export function textToHtml(s: string): string {
  return s
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** A new draft with the website's defaults (its empty form, 2026-12). */
function emptyDraft(): Draft {
  return {
    title: "",
    summary: "",
    categoryId: null,
    tags: [],
    cover: "",
    coverPortrait: "",
    license: "",
    modelSource: "original",
    original: [],
    nsfw: false,
    isAIGC: false,
    modelFiles: [],
    model3Mf: { name: "", size: 0, url: "" },
    designPictures: [],
    realPictures: [],
    designVideo: [],
    details: [],
    auxiliaryPictures: [],
    auxiliaryBom: [],
    auxiliaryGuide: [],
    auxiliaryOther: [],
    designBom: [],
    designGuide: [],
    designOther: [],
    otherCompatibility: [],
    bomsNeeded: false,
    boms: [],
    bomsOfFilaments: [],
    bomsOfOtherPartList: [],
    syncToMWGlobal: true,
    paidSetting: { isPaid: false },
    designSetting: { submitAsPrivate: false },
    draftSetting: { createStep: "", createWith3mf: false },
    instanceSetting: { submitAsPrivate: false },
    mode: "uploadFile",
  };
}

const withUrl = <T extends { url?: string }>(list: T[] | null | undefined) =>
  (list ?? []).filter((p) => p.url);
const modelFiles = (d: Draft) => (d.modelFiles ?? []).filter((f) => !f.isDir && f.modelUrl);
/**
 * Photos of the print: `realPictures`, and pictures marked `isRealLifePhoto` should MakerWorld
 * return them among the others. A draft without photos has no `realPictures` field at all (live).
 */
const photosOf = (d: Draft) => [
  ...withUrl(d.realPictures),
  ...withUrl(d.designPictures).filter((p) => p.isRealLifePhoto === 1),
];
const rendersOf = (d: Draft) => withUrl(d.designPictures).filter((p) => p.isRealLifePhoto !== 1);

/** What MakerWorld's form asks for before it publishes (the website's checks, 2026-12). */
export function missingForPublish(d: Draft): string[] {
  const photos = photosOf(d).length;
  return [
    !d.title?.trim() && "title",
    !htmlToText(d.summary ?? "").trim() && "description",
    !d.categoryId && "category_id",
    !d.license && "license",
    !d.cover && "cover",
    !modelFiles(d).length && "files (at least one model file)",
    photos < MIN_PHOTOS &&
      `photos (${photos} of at least ${MIN_PHOTOS} real photos of a printed copy; renders do not count)`,
    photos > MAX_PICTURES && `photos (at most ${MAX_PICTURES})`,
    rendersOf(d).length > MAX_PICTURES && `renders (at most ${MAX_PICTURES})`,
  ].filter((x): x is string => !!x);
}

function draftFacts(id: number, d: Draft) {
  const missing = missingForPublish(d);
  return {
    draft_id: id,
    url: draftUrl(id),
    title: dialogTitle(d.title, "") || null,
    model_files: modelFiles(d).map((f) => f.modelName ?? ""),
    photos: photosOf(d).length,
    renders: rendersOf(d).length,
    has_cover: !!d.cover,
    missing,
    ready_to_publish: missing.length === 0,
  };
}

function draftText(head: string, f: ReturnType<typeof draftFacts>): string {
  return [
    head,
    bullet([
      `Draft id: ${f.draft_id} (private until submitted)`,
      `Edit on the website: ${f.url}`,
      `Model files: ${f.model_files.length ? f.model_files.join(", ") : "none"}`,
      `Cover: ${f.has_cover ? "yes" : "none"} · photos of the print: ${f.photos} · renders: ${f.renders}`,
      f.missing.length
        ? `Missing before it can be published: ${f.missing.join("; ")}.`
        : "Complete: action submit hands it to MakerWorld's review (asks the user first).",
    ]),
  ].join("\n");
}

/** Up to `max` names on one line, so the user sees what a confirmation is about. */
function nameList(names: (string | undefined)[], max = 50): string {
  const clean = names.map((x) => oneLine(x)?.slice(0, 120) || "(unnamed)");
  if (!clean.length) return "none";
  const more = clean.length > max ? `, … and ${clean.length - max} more` : "";
  return `${clean.slice(0, max).join(", ")}${more}`;
}

/** What submitting publishes: every model file and picture of the draft by name. */
function contentsOf(d: Draft): string {
  return [
    `Model files: ${nameList(modelFiles(d).map((f) => f.modelName))}`,
    `Photos: ${nameList(photosOf(d).map((p) => p.name))}`,
    `Renders: ${nameList(rendersOf(d).map((p) => p.name))}`,
  ].join("\n");
}

const pathList = (what: string) =>
  z.array(z.string().min(1).max(1000)).max(MAX_PICTURES).optional().describe(what);

type Role = "file" | "cover" | "photo" | "render";

async function collectLocalAssets(
  a: { files?: string[]; cover?: string; photos?: string[]; renders?: string[] },
  uploadDirs: readonly string[],
): Promise<(LocalFile & { kind: Kind; role: Role })[]> {
  const photoPaths = new Set((a.photos ?? []).map((p) => expandHome(p)));
  const both = (a.renders ?? []).find((p) => photoPaths.has(expandHome(p)));
  if (both)
    throw new InputError(`"${basename(both)}" is listed as photo and as render; it is one or the other.`);

  return [
    ...(await Promise.all((a.files ?? []).map((p) => localFile(p, "model", "Model file", uploadDirs)))).map(
      (f) => ({ ...f, kind: "model" as const, role: "file" as const }),
    ),
    ...(a.cover
      ? [
          {
            ...(await localFile(a.cover, "picture", "Cover", uploadDirs)),
            kind: "picture" as const,
            role: "cover" as const,
          },
        ]
      : []),
    ...(await Promise.all((a.photos ?? []).map((p) => localFile(p, "picture", "Photo", uploadDirs)))).map(
      (f) => ({ ...f, kind: "picture" as const, role: "photo" as const }),
    ),
    ...(await Promise.all((a.renders ?? []).map((p) => localFile(p, "picture", "Render", uploadDirs)))).map(
      (f) => ({ ...f, kind: "picture" as const, role: "render" as const }),
    ),
  ];
}

function flattenOriginFiles(list: V3OriginModelFile[] | null | undefined): V3OriginModelFile[] {
  const leaves: V3OriginModelFile[] = [];
  for (const node of list ?? []) {
    if (node.isDir) leaves.push(...flattenOriginFiles(node.children));
    else leaves.push(node);
  }
  return leaves;
}

const byRole = (local: { role: Role }[], uploaded: Uploaded[], role: Role) =>
  uploaded.filter((_u, i) => local[i]!.role === role);

function removeOriginFiles(
  list: V3OriginModelFile[] | null | undefined,
  targets: string[],
  matchedLower: Set<string>,
): V3OriginModelFile[] {
  const targetSet = new Set(targets.map((t) => t.toLowerCase()));
  const check = (candidate: string | undefined): boolean => {
    if (!candidate) return false;
    const lower = candidate.toLowerCase();
    if (!targetSet.has(lower)) return false;
    matchedLower.add(lower);
    return true;
  };
  const visit = (items: V3OriginModelFile[]): V3OriginModelFile[] => {
    const kept: V3OriginModelFile[] = [];
    for (const node of items) {
      const hitId = check(node.unikey);
      const hitName = check(node.modelName);
      const hitFile = check(node.modelFileName);
      const hitDir = node.isDir ? check(node.dirName) : false;
      if (hitId || hitName || hitFile || hitDir) continue;
      if (node.isDir) {
        const children = visit(node.children ?? []);
        if (children.length || !(node.children ?? []).length) kept.push({ ...node, children });
        continue;
      }
      kept.push(node);
    }
    return kept;
  };
  return visit(list ?? []);
}

function filterV3Pictures(
  list: V3PictureEntry[] | null | undefined,
  targets: string[],
  matchedLower: Set<string>,
): V3PictureEntry[] {
  const targetSet = new Set(targets.map((t) => t.toLowerCase()));
  return withUrl(list).filter((pic) => {
    let hit = false;
    if (pic.url && targetSet.has(pic.url.toLowerCase())) {
      matchedLower.add(pic.url.toLowerCase());
      hit = true;
    }
    if (pic.name && targetSet.has(pic.name.toLowerCase())) {
      matchedLower.add(pic.name.toLowerCase());
      hit = true;
    }
    return !hit;
  });
}

function missingForPublishV3(ext: DraftExtInfo): string[] {
  const base = ext.modelBaseInfo ?? {};
  const assets = ext.modelAssets ?? {};
  const setting = ext.modelSetting ?? {};
  const photos = withUrl(base.realPictures);
  const renders = withUrl(base.designPictures);
  const videos = withUrl(base.designVideo);
  const hasOriginFiles = flattenOriginFiles(assets.originModelFiles).some((f) => !!f.modelUrl);
  const has3mfFiles = (assets.modelFiles ?? []).some((f) => !!f.url);
  return [
    !base.title?.trim() && "title",
    !htmlToText(base.summary ?? "").trim() && "description",
    !base.categoryId && "category_id",
    !setting.licenseId && "license",
    !base.cover && "cover",
    !hasOriginFiles && !has3mfFiles && "files (at least one model file or print profile)",
    photos.length < MIN_PHOTOS &&
      `photos (${photos.length} of at least ${MIN_PHOTOS} real photos of a printed copy; renders do not count)`,
    photos.length + renders.length + videos.length > MAX_PICTURES &&
      `pictures (at most ${MAX_PICTURES} total media items)`,
  ].filter((x): x is string => !!x);
}

function v3DraftFacts(draftId: number, designId: number, ext: DraftExtInfo) {
  const base = ext.modelBaseInfo ?? {};
  const assets = ext.modelAssets ?? {};
  const rawNames = flattenOriginFiles(assets.originModelFiles)
    .filter((f) => !!f.modelUrl)
    .map((f) => f.modelName || f.modelFileName || "");
  const profileNames = (assets.modelFiles ?? []).filter((f) => !!f.url).map((f) => f.name ?? "");
  const missing = missingForPublishV3(ext);
  return {
    draft_id: draftId,
    design_id: designId,
    url: v3DraftUrl(draftId),
    title: dialogTitle(base.title, "") || null,
    model_files: [...profileNames, ...rawNames].filter(Boolean),
    photos: withUrl(base.realPictures).length,
    renders: withUrl(base.designPictures).length,
    has_cover: !!base.cover,
    missing,
    ready_to_publish: missing.length === 0,
  };
}

function v3ContentsOf(ext: DraftExtInfo): string {
  const base = ext.modelBaseInfo ?? {};
  const assets = ext.modelAssets ?? {};
  const files = [
    ...(assets.modelFiles ?? []).filter((f) => !!f.url).map((f) => f.name),
    ...flattenOriginFiles(assets.originModelFiles)
      .filter((f) => !!f.modelUrl)
      .map((f) => f.modelName || f.modelFileName),
  ];
  return [
    `Model files: ${nameList(files)}`,
    `Photos: ${nameList(withUrl(base.realPictures).map((p) => p.name))}`,
    `Renders: ${nameList(withUrl(base.designPictures).map((p) => p.name))}`,
  ].join("\n");
}

function v3EditText(head: string, f: ReturnType<typeof v3DraftFacts>, extraNote?: string): string {
  return [
    head,
    bullet(
      [
        `Edit draft id: ${f.draft_id} for published model ${f.design_id} (private until action: submit)`,
        `Edit on the website: ${f.url}`,
        `Model & profile files: ${f.model_files.length ? f.model_files.join(", ") : "none"}`,
        `Cover: ${f.has_cover ? "yes" : "none"} · photos of the print: ${f.photos} · renders: ${f.renders}`,
        extraNote,
        f.missing.length
          ? `Missing before submitting: ${f.missing.join("; ")}.`
          : "Complete: action submit (with draft_id and design_id) sends these edits to MakerWorld's review (asks the user first).",
      ].filter((x): x is string => !!x),
    ),
  ].join("\n");
}

export function registerPublishTools(env: ToolEnv) {
  const { server, config } = env;

  server.registerTool(
    "publish_model",
    {
      title: "Publish or edit model",
      description:
        "MakerWorld: upload a new model or edit an already-published model of the signed-in account. New drafts: create_draft makes a private draft from local files (inside MW_UPLOAD_DIR, default download folder), update_draft (draft_id) updates it. Published models: edit_published (design_id) opens or updates the v3 edit draft (metadata, cover, add/remove/replace photos, renders and raw files, visibility). submit (draft_id; also pass design_id for edit_published drafts) hands a complete draft to MakerWorld's review (asks the user); withdraw_draft (draft_id) pulls a submitted draft back; delete_draft (draft_id; also design_id for v3) deletes a draft (asks the user). Publishing needs at least 3 photos: real photos of a printed copy taken by the user. Renders, screenshots and generated images go to renders, never to photos; MakerWorld removes models that pass them off as photos and can suspend the account.",
      inputSchema: toolInput(
        z.object({
          action: z.enum([
            "create_draft",
            "update_draft",
            "edit_published",
            "submit",
            "withdraw_draft",
            "delete_draft",
          ]),
          draft_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("For update_draft, submit, withdraw_draft and delete_draft."),
          design_id: z
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER)
            .optional()
            .describe("Published model id (required for edit_published; also pass with v3 draft_id)."),
          title: z.string().trim().min(1).max(MAX_TITLE).optional(),
          description: z.string().trim().min(1).max(20_000).optional().describe("Plain text."),
          category_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("From list_categories (a subcategory)."),
          tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
          license: z.enum(LICENSES).optional(),
          files: pathList("Model files (3MF, STL, STEP, …) to add."),
          cover: z.string().min(1).max(1000).optional().describe("Cover image, 4:3 (replaces the cover)."),
          photos: pathList(
            "Real photos of a printed copy, taken by the user (JPG, PNG, WEBP, GIF; ≤ 30 MB).",
          ),
          renders: pathList("Other pictures: renders, screenshots, drawings."),
          remove_files: z
            .array(z.string().trim().min(1).max(200))
            .max(50)
            .optional()
            .describe("edit_published: raw model filenames or unikeys to remove."),
          remove_pictures: z
            .array(z.string().trim().min(1).max(1000))
            .max(32)
            .optional()
            .describe("edit_published: photo/render filenames or URLs to remove."),
          replace_files: z
            .boolean()
            .optional()
            .describe("edit_published: replace raw model files with files instead of appending."),
          replace_pictures: z
            .boolean()
            .optional()
            .describe("edit_published: with photos/renders, replace existing list(s) instead of appending."),
          visibility: z
            .enum(["public", "private"])
            .optional()
            .describe("edit_published: set model visibility."),
          user_confirmed: userConfirmed,
        }),
      ),
      annotations: PUBLIC_WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;
      const adds = [a.files, a.cover, a.photos, a.renders].some((x) => (Array.isArray(x) ? x.length : x));
      const edits = [a.title, a.description, a.category_id, a.tags, a.license].some((x) => x !== undefined);
      const publishedMutators = [
        a.remove_files?.length,
        a.remove_pictures?.length,
        a.replace_files,
        a.replace_pictures,
        a.visibility,
      ].some(Boolean);

      if (a.action === "withdraw_draft") {
        if (!a.draft_id) throw new InputError("withdraw_draft needs draft_id.");
        if (adds || edits || publishedMutators)
          throw new InputError("withdraw_draft takes only draft_id (and optional design_id).");
        await c.withdrawDraft(a.draft_id, signal, a.design_id);
        return text(`Withdrew draft ${a.draft_id} from review.`, {
          structuredContent: {
            action: a.action,
            draft_id: a.draft_id,
            ...(a.design_id ? { design_id: a.design_id } : {}),
            submitted: false,
          },
        });
      }

      if (a.action === "submit" || a.action === "delete_draft") {
        if (!a.draft_id) throw new InputError(`${a.action} needs draft_id (list_my_models, kind: drafts).`);
        if (adds || edits || publishedMutators)
          throw new InputError(
            a.design_id
              ? `${a.action} takes only draft_id and design_id. Change the draft with edit_published first.`
              : `${a.action} takes only draft_id. Change the draft with update_draft first.`,
          );
        const id = a.draft_id;

        if (a.design_id) {
          const detail = await c.draftDetail(id, signal);
          if (detail.designId !== a.design_id)
            throw new InputError(
              detail.designId
                ? `Draft ${id} belongs to model ${detail.designId}, not ${a.design_id}.`
                : `Draft ${id} is not an edit draft for published model ${a.design_id}; omit design_id for standalone drafts.`,
            );
          const ext = detail.draftExtInfo;
          if (!ext)
            throw new MakerWorldApiError(502, "", `MakerWorld returned no draftExtInfo for draft ${id}.`);
          const v3Type = ext.otherInfo?.draftType;
          const isProfileDraft = v3Type === "newInstance" || v3Type === "editInstance";
          const facts = v3DraftFacts(id, a.design_id, ext);
          const name = facts.title ? `"${facts.title}"` : `model ${a.design_id}`;
          if (a.action === "delete_draft") {
            const stop = notConfirmed(
              confirmAction(
                server,
                ctx,
                `Discard the unpublished MakerWorld edit draft ${id} for ${name}? Your live published model stays untouched.`,
                a.user_confirmed,
                config.requireElicitation,
              ),
              declinedText(`Edit draft ${id} was not deleted.`, config.requireElicitation),
              `Discarding edit draft ${id} for ${name} cannot be undone. Ask the user, then call again with user_confirmed: true.`,
            );
            if (stop) return stop;
            await c.deleteDraft(id, signal, a.design_id);
            return text(
              `Discarded edit draft ${id} for ${name}. Published model ${a.design_id} is unchanged.`,
              {
                structuredContent: { action: a.action, draft_id: id, design_id: a.design_id },
              },
            );
          }
          if (isProfileDraft) {
            const instances = ext.modelInstanceList ?? [];
            if (!instances.length) {
              throw new InputError(
                `Print profile draft ${id} has no profile entries. Update it with manage_print_profile first.`,
              );
            }
            const profName = dialogTitle(instances[0]?.instanceBaseInfo?.instanceName, `draft ${id}`);
            const msg = `Submit print profile "${profName}" on MakerWorld model ${a.design_id} (draft ${id})? Changes enter MakerWorld's review queue before appearing publicly.`;
            const stop = notConfirmed(
              confirmAction(server, ctx, msg, a.user_confirmed, config.requireElicitation),
              declinedText(`Print profile draft ${id} was not submitted.`, config.requireElicitation),
              `${msg}\n\nShow the user this, and call again with user_confirmed: true only after they agreed.`,
            );
            if (stop) return stop;
            await c.submitDraft(id, signal, a.design_id);
            return text(
              [
                `Submitted print profile "${profName}" (draft ${id}) for model ${a.design_id} to MakerWorld's review.`,
                bullet([
                  "MakerWorld places print profile submissions into review before publishing them.",
                  `Model URL: ${modelUrl(a.design_id)} · withdraw anytime before approval with withdraw_draft.`,
                ]),
              ].join("\n"),
              {
                structuredContent: {
                  action: a.action,
                  draft_id: id,
                  design_id: a.design_id,
                  url: v3DraftUrl(id),
                  title: profName,
                  submitted: true,
                },
              },
            );
          }
          if (facts.missing.length)
            throw new InputError(
              `${v3EditText(`Edit draft ${id} for ${name} cannot be submitted yet.`, facts)}\n${
                facts.photos < MIN_PHOTOS
                  ? `Ask the user for real photos of their printed model (at least ${MIN_PHOTOS}) and add them with edit_published (photos). Renders or generated images must not be passed as photos.`
                  : "Add the missing details with edit_published first."
              }`,
            );
          const visibilityLabel = ext.modelSetting?.designPrivate === 3 ? "private" : "public";
          const licenseLabel = v3LicenseName(ext.modelSetting?.licenseId) ?? "existing license";
          const msg = `Submit edits to published MakerWorld model ${name} (${a.design_id})? Changes enter MakerWorld's review queue and then update the ${visibilityLabel} page (${licenseLabel}), with ${facts.model_files.length} file(s), ${facts.photos} photos and ${facts.renders} renders:\n${v3ContentsOf(ext)}\n\nConfirm only if these are the files you want to share and the ${facts.photos} photos are real photos of your printed model: MakerWorld removes models with renders posing as photos and can suspend the account.`;
          const stop = notConfirmed(
            confirmAction(server, ctx, msg, a.user_confirmed, config.requireElicitation),
            declinedText(`Edit draft ${id} was not submitted.`, config.requireElicitation),
            `${msg}\n\nShow the user this, and call again with user_confirmed: true only after they agreed.`,
          );
          if (stop) return stop;
          await c.submitDraft(id, signal, a.design_id);
          return text(
            [
              `Submitted edits for ${name} (draft ${id}) to MakerWorld's review.`,
              bullet([
                "MakerWorld places edited models into review before updating the public page.",
                `Model URL: ${modelUrl(a.design_id)} · withdraw anytime before approval with withdraw_draft.`,
              ]),
            ].join("\n"),
            { structuredContent: { action: a.action, ...facts, submitted: true } },
          );
        }

        const draft = await c.draft(id, signal);
        if (draft.designId || (!draft.license && !draft.modelFiles?.length)) {
          const detail = await c.draftDetail(id, signal).catch(() => undefined);
          if (detail?.designId || detail?.draftExtInfo || draft.designId) {
            const foundDesignId = detail?.designId ?? draft.designId;
            throw new InputError(
              foundDesignId
                ? `Draft ${id} is an edit draft for published model ${foundDesignId}; pass design_id: ${foundDesignId}.`
                : `Draft ${id} is a v3 edit draft; pass design_id for the published model.`,
            );
          }
        }
        const facts = draftFacts(id, draft);
        const name = facts.title ? `"${facts.title}"` : `draft ${id}`;
        if (a.action === "delete_draft") {
          const stop = notConfirmed(
            confirmAction(
              server,
              ctx,
              `Delete the MakerWorld draft ${name}? Its files and pictures are deleted with it; this cannot be undone.`,
              a.user_confirmed,
              config.requireElicitation,
            ),
            declinedText(`Draft ${id} was not deleted.`, config.requireElicitation),
            `Deleting draft ${name} cannot be undone. Ask the user, then call again with user_confirmed: true.`,
          );
          if (stop) return stop;
          await c.deleteDraft(id, signal);
          return text(`Deleted draft ${name}.`, { structuredContent: { action: a.action, draft_id: id } });
        }
        if (facts.missing.length)
          throw new InputError(
            `${draftText(`Draft ${name} cannot be published yet.`, facts)}\n${
              facts.photos < MIN_PHOTOS
                ? `Ask the user for real photos of their printed model (at least ${MIN_PHOTOS}) and add them with update_draft (photos). Renders or generated images must not be passed as photos.`
                : "Add the missing details with update_draft."
            }`,
          );
        const message = `Publish ${name} on MakerWorld? It goes to MakerWorld's review and then becomes public under your name, with ${facts.model_files.length} model file(s), ${facts.photos} photos and ${facts.renders} renders:\n${contentsOf(draft)}\n\nConfirm only if these are the files you want to share and the ${facts.photos} photos are real photos of your printed model: MakerWorld removes models with renders posing as photos and can suspend the account.`;
        const stop = notConfirmed(
          confirmAction(server, ctx, message, a.user_confirmed, config.requireElicitation),
          declinedText(`Draft ${id} was not submitted.`, config.requireElicitation),
          `${message}\n\nShow the user this, and call again with user_confirmed: true only after they agreed.`,
        );
        if (stop) return stop;
        // The website saves the form once more, then submits.
        await c.updateDraft(id, { ...draft, clickWhich: "publish" }, signal);
        await c.submitDraft(id, signal);
        return text(
          [
            `Submitted ${name} to MakerWorld's review.`,
            bullet([
              "MakerWorld checks new models before they appear; this usually takes a few hours.",
              `The account's published models (list_my_models) show it once it is approved; ${draft.designId ? `then at ${modelUrl(draft.designId)}` : "the model gets its own URL then"}.`,
            ]),
          ].join("\n"),
          { structuredContent: { action: a.action, ...facts, submitted: true } },
        );
      }

      if (a.action === "edit_published") {
        if (!a.design_id)
          throw new InputError("edit_published needs design_id of the published model to edit.");
        if (a.draft_id)
          throw new InputError(
            "edit_published opens the model's edit draft from design_id automatically; omit draft_id.",
          );
        if (a.replace_files && !a.files?.length)
          throw new InputError("replace_files needs files to replace existing model files with.");
        if (a.replace_pictures && !a.photos?.length && !a.renders?.length)
          throw new InputError("replace_pictures needs photos and/or renders to replace with.");
        if (a.tags && a.tags.length > MAX_V3_TAGS)
          throw new InputError(`MakerWorld takes at most ${MAX_V3_TAGS} tags on a published model.`);

        const local = await collectLocalAssets(a, config.uploadDirs);
        const newModelFiles = local.filter((f) => f.kind === "model");
        const localModelBytes = newModelFiles.reduce((sum, f) => sum + f.size, 0);
        if (localModelBytes > MAX_MODEL_BYTES)
          throw new InputError(
            `The model files add up to ${fileSize(localModelBytes)}; MakerWorld takes at most 1.5 GB.`,
          );
        if ((a.photos?.length ?? 0) + (a.renders?.length ?? 0) > MAX_PICTURES)
          throw new InputError(
            `MakerWorld takes at most ${MAX_PICTURES} total media items (photos + renders + video) on a published model.`,
          );

        const category = a.category_id ? await resolveCategory(c, a.category_id, signal) : undefined;
        const opened = await c.openEditDraft({ designId: a.design_id, draftType: "editDesign" }, signal);
        if (!opened?.id)
          throw new MakerWorldApiError(
            502,
            "",
            `MakerWorld did not return an edit draft id for model ${a.design_id}.`,
          );
        const draftId = opened.id;
        const detail = await c.draftDetail(draftId, signal);
        if (detail.designId && detail.designId !== a.design_id)
          throw new MakerWorldApiError(
            502,
            "",
            `MakerWorld opened draft ${draftId} for model ${detail.designId}, not ${a.design_id}.`,
          );
        const baseExt = detail.draftExtInfo;
        if (!baseExt)
          throw new MakerWorldApiError(502, "", `MakerWorld returned no draftExtInfo for draft ${draftId}.`);
        const changed = adds || edits || publishedMutators;
        if (!changed) {
          const reviewingNote =
            detail.status === 10
              ? "Note: this draft is currently in MakerWorld review (Reviewing)."
              : undefined;
          const facts = v3DraftFacts(draftId, a.design_id, baseExt);
          return text(
            v3EditText(
              `Opened edit draft for published model ${facts.title ? `"${facts.title}"` : a.design_id}.`,
              facts,
              reviewingNote,
            ),
            { structuredContent: { action: a.action, ...facts } },
          );
        }
        if (detail.status === 10)
          throw new InputError(
            `Edit draft ${draftId} for model ${a.design_id} is currently in MakerWorld review (Reviewing) and cannot be edited. Withdraw it first with publish_model (action: "withdraw_draft", draft_id: ${draftId}, design_id: ${a.design_id}) before saving changes.`,
          );

        const baseInfo = baseExt.modelBaseInfo ?? {};
        const assets = baseExt.modelAssets ?? {};
        const setting = baseExt.modelSetting ?? {};

        let originFiles = assets.originModelFiles ?? [];
        if (a.remove_files?.length) {
          const matchedLower = new Set<string>();
          originFiles = removeOriginFiles(originFiles, a.remove_files, matchedLower);
          const missing = a.remove_files.filter((t) => !matchedLower.has(t.toLowerCase()));
          if (missing.length)
            throw new InputError(`Could not find file(s) to remove: ${missing.join(", ")}.`);
        }
        if (a.replace_files) originFiles = [];

        let realPics = withUrl(baseInfo.realPictures);
        let designPics = withUrl(baseInfo.designPictures);
        if (a.remove_pictures?.length) {
          const matchedLower = new Set<string>();
          realPics = filterV3Pictures(realPics, a.remove_pictures, matchedLower);
          designPics = filterV3Pictures(designPics, a.remove_pictures, matchedLower);
          const missing = a.remove_pictures.filter((t) => !matchedLower.has(t.toLowerCase()));
          if (missing.length)
            throw new InputError(`Could not find picture(s) to remove: ${missing.join(", ")}.`);
        }
        if (a.replace_pictures && a.photos?.length) realPics = [];
        if (a.replace_pictures && a.renders?.length) designPics = [];

        const currentLeaves = flattenOriginFiles(originFiles);
        const modelBytes = currentLeaves.reduce((sum, f) => sum + (f.modelSize ?? 0), 0) + localModelBytes;
        if (modelBytes > MAX_MODEL_BYTES)
          throw new InputError(
            `The model files add up to ${fileSize(modelBytes)}; MakerWorld takes at most 1.5 GB.`,
          );
        if (currentLeaves.length + newModelFiles.length > MAX_ORIGIN_FILES)
          throw new InputError(`MakerWorld takes at most ${MAX_ORIGIN_FILES} raw model files.`);

        const existingNames = new Set(
          currentLeaves.map((f) => (f.modelName || f.modelFileName || "").toLowerCase()).filter(Boolean),
        );
        for (const f of newModelFiles) {
          if (existingNames.has(f.name.toLowerCase()))
            throw new InputError(
              `The model already has a raw file named "${f.name}". Remove or rename it first.`,
            );
          existingNames.add(f.name.toLowerCase());
        }

        const nextRealCount = realPics.length + (a.photos?.length ?? 0);
        const nextDesignCount = designPics.length + (a.renders?.length ?? 0);
        const videoCount = withUrl(baseInfo.designVideo).length;
        if (nextRealCount + nextDesignCount + videoCount > MAX_PICTURES)
          throw new InputError(
            `MakerWorld takes at most ${MAX_PICTURES} total media items (photos + renders + video) on a published model.`,
          );

        const uploaded = await uploadFiles(c, local, signal);
        const of = (role: Role) => byRole(local, uploaded, role);
        const v3Picture = (u: Uploaded, real: boolean): V3PictureEntry => ({
          name: u.name,
          url: u.url,
          isRealLifePhoto: real ? 1 : -1,
          isCompression: 0,
        });

        const updatedExt: DraftExtInfo = {
          ...baseExt,
          modelAssets: {
            ...assets,
            originModelFiles: [...originFiles, ...of("file").map(v3OriginFileEntry)],
          },
          modelBaseInfo: {
            ...baseInfo,
            ...(a.title !== undefined ? { title: a.title } : {}),
            ...(a.description !== undefined ? { summary: textToHtml(a.description) } : {}),
            ...(category ? { categoryId: category.id } : {}),
            ...(a.tags !== undefined ? { tags: a.tags } : {}),
            ...(of("cover")[0] ? { cover: of("cover")[0]!.url } : {}),
            realPictures: [...realPics, ...of("photo").map((u) => v3Picture(u, true))],
            designPictures: [...designPics, ...of("render").map((u) => v3Picture(u, false))],
          },
          modelSetting: {
            ...setting,
            ...(a.license !== undefined ? { licenseId: V3_LICENSE_IDS[a.license] } : {}),
            ...(a.visibility !== undefined ? { designPrivate: a.visibility === "private" ? 3 : 1 } : {}),
          },
        };
        await c.updateV3Draft(draftId, updatedExt, signal);
        const facts = v3DraftFacts(draftId, a.design_id, updatedExt);
        const sent = uploaded.length ? ` Uploaded ${uploaded.length} file(s).` : "";
        return text(
          v3EditText(
            `Saved edits for ${facts.title ? `"${facts.title}"` : a.design_id} in draft ${draftId}.${sent}`,
            facts,
          ),
          { structuredContent: { action: a.action, ...facts } },
        );
      }

      // create_draft / update_draft (legacy v2 creation/update)
      if (a.design_id || publishedMutators)
        throw new InputError(
          `${a.action} is for new v2 drafts only; use edit_published for an already-published model.`,
        );
      if (a.action === "update_draft" && !a.draft_id)
        throw new InputError("update_draft needs draft_id (list_my_models, kind: drafts).");
      if (a.action === "create_draft" && a.draft_id)
        throw new InputError(
          `create_draft makes a new draft; use update_draft to change draft ${a.draft_id}.`,
        );
      if (a.action === "create_draft" && !a.files?.length)
        throw new InputError("create_draft needs at least one model file in files (absolute paths).");
      if (a.action === "update_draft" && !adds && !edits)
        throw new InputError("update_draft needs something to change: details or files to add.");

      // Check every file before anything is uploaded or created.
      const local = await collectLocalAssets(a, config.uploadDirs);
      const category = a.category_id ? await resolveCategory(c, a.category_id, signal) : undefined;

      const id = a.draft_id;
      const base = id ? await c.draft(id, signal) : emptyDraft();
      const modelBytes =
        modelFiles(base).reduce((sum, f) => sum + (f.modelSize ?? 0), 0) +
        local.filter((f) => f.kind === "model").reduce((sum, f) => sum + f.size, 0);
      if (modelBytes > MAX_MODEL_BYTES)
        throw new InputError(
          `The model files add up to ${fileSize(modelBytes)}; MakerWorld takes at most 1.5 GB.`,
        );
      const names = new Set(modelFiles(base).map((f) => f.modelName?.toLowerCase()));
      for (const f of local.filter((x) => x.kind === "model")) {
        if (names.has(f.name.toLowerCase()))
          throw new InputError(`The draft already has a model file named "${f.name}". Rename the file.`);
        names.add(f.name.toLowerCase());
      }
      const photos = photosOf(base).length + (a.photos?.length ?? 0);
      const renders = rendersOf(base).length + (a.renders?.length ?? 0);
      if (photos > MAX_PICTURES || renders > MAX_PICTURES)
        throw new InputError(
          `MakerWorld takes at most ${MAX_PICTURES} photos and ${MAX_PICTURES} renders per model.`,
        );

      const uploaded = await uploadFiles(c, local, signal);
      const of = (role: Role) => byRole(local, uploaded, role);
      const picture = (u: Uploaded, real: boolean): DraftPicture =>
        real ? { name: u.name, url: u.url, isRealLifePhoto: 1 } : { name: u.name, url: u.url };

      const draft: Draft = {
        ...base,
        ...(a.title !== undefined ? { title: a.title } : {}),
        ...(a.description !== undefined ? { summary: textToHtml(a.description) } : {}),
        ...(category ? { categoryId: category.id } : {}),
        ...(a.tags !== undefined ? { tags: a.tags } : {}),
        ...(a.license !== undefined ? { license: a.license } : {}),
        ...(of("cover")[0] ? { cover: of("cover")[0]!.url } : {}),
        modelFiles: [...(base.modelFiles ?? []), ...of("file").map(modelFileEntry)],
        realPictures: [...withUrl(base.realPictures), ...of("photo").map((u) => picture(u, true))],
        designPictures: [...withUrl(base.designPictures), ...of("render").map((u) => picture(u, false))],
        clickWhich: "save",
      };
      let draftId = id;
      if (!draftId) {
        const made = await c.createDraft(draft, signal);
        if (!made?.id)
          throw new MakerWorldApiError(
            502,
            "",
            "MakerWorld created no draft id. Look at the drafts with list_my_models (kind: drafts) before trying again.",
          );
        draftId = made.id;
      }
      // Saved with the whole form, as the website's save button does (also right after creating).
      await c.updateDraft(draftId, { ...draft, id: draftId }, signal);
      const facts = draftFacts(draftId, draft);
      const sent = uploaded.length ? ` Uploaded ${uploaded.length} file(s).` : "";
      return text(
        draftText(
          `${a.action === "create_draft" ? "Created" : "Updated"} the private draft ${facts.title ? `"${facts.title}"` : draftId}.${sent}`,
          facts,
        ),
        { structuredContent: { action: a.action, ...facts } },
      );
    }),
  );
}
