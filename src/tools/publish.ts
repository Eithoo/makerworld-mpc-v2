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
import type { Draft, DraftModelFile, DraftPicture } from "../mw/types.js";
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
const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};
/** MakerWorld's limits: 30 MB per picture, 16 pictures and 16 photos, 1.5 GB of model files. */
const MAX_PICTURE_BYTES = 30 * 1024 * 1024;
const MAX_MODEL_BYTES = 1610612736;
const MAX_PICTURES = 16;
export const MIN_PHOTOS = 3;
const MAX_TITLE = 50;

export const draftUrl = (id: number) => `${SITE_URL}/en/my/models/drafts/${id}/edit`;

interface LocalFile {
  path: string;
  name: string;
  ext: string;
  size: number;
}

type Kind = "model" | "picture";

/**
 * Is `path` (symbolic links resolved) inside one of `dirs`? A link inside an allowed folder that
 * points elsewhere does not count.
 */
async function insideDirs(path: string, dirs: readonly string[]): Promise<boolean> {
  const real = await realpath(path).catch(() => undefined);
  if (!real) return false;
  for (const dir of dirs) {
    const root = await realpath(dir).catch(() => undefined);
    if (root && (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep))) return true;
  }
  return false;
}

async function localFile(
  raw: string,
  kind: Kind,
  what: string,
  uploadDirs: readonly string[],
): Promise<LocalFile> {
  const path = expandHome(raw) ?? "";
  if (!isAbsolute(path))
    throw new InputError(`${what} "${raw}" is not an absolute path. Pass the full path of the file.`);
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new InputError(`${what} "${raw}" is not a file on this computer.`);
  if (!(await insideDirs(path, uploadDirs)))
    throw new InputError(
      `${what} "${raw}" is outside the folders this server may upload from: ${uploadDirs.join(", ")} (MW_UPLOAD_DIR; default: the download folder). Ask the user to move the file there or to change MW_UPLOAD_DIR.`,
    );
  const name = basename(path);
  const ext = extname(name).slice(1).toLowerCase();
  if (kind === "picture") {
    if (!IMAGE_TYPES[ext]) throw new InputError(`${what} "${name}" is not a JPG, PNG, WEBP or GIF image.`);
    if (info.size > MAX_PICTURE_BYTES)
      throw new InputError(`${what} "${name}" is larger than MakerWorld's 30 MB limit for pictures.`);
  } else if (!MODEL_EXTENSIONS.has(ext))
    throw new InputError(
      `"${name}" is not a model format MakerWorld accepts (${[...MODEL_EXTENSIONS].join(", ")}).`,
    );
  if (!info.size) throw new InputError(`${what} "${name}" is empty.`);
  return { path, name, ext, size: info.size };
}

/** The website's upload names: `yyyy-MM-dd_<random>.<ext>`. */
function uploadName(ext: string): string {
  return `${new Date().toISOString().slice(0, 10)}_${randomBytes(6).toString("hex")}.${ext}`;
}

interface Uploaded extends LocalFile {
  /** Where MakerWorld serves the file. */
  url: string;
  /** The presigned URL; it stays inside this module. */
  uploadUrl: string;
}

/** Uploads local files the way the website does and returns where MakerWorld serves them. */
async function uploadFiles(
  c: MakerWorldClient,
  files: (LocalFile & { kind: Kind })[],
  signal: AbortSignal,
): Promise<Uploaded[]> {
  const out: Uploaded[] = [];
  for (let i = 0; i < files.length; i += 20) {
    const batch = files.slice(i, i + 20);
    const res = await c.uploadUrls(
      batch.map((f) => uploadName(f.ext)),
      signal,
    );
    const urls = res.urls ?? [];
    if (urls.length !== batch.length)
      throw new MakerWorldApiError(502, "", "MakerWorld returned no upload addresses. Retry in a minute.");
    for (const [j, f] of batch.entries()) {
      const uploadUrl = urls[j]!;
      const contentType = f.kind === "picture" ? IMAGE_TYPES[f.ext]! : "application/octet-stream";
      await c.putFile(uploadUrl, await openAsBlob(f.path), { name: f.name, contentType }, signal);
      out.push({ ...f, uploadUrl, url: servedUrl(uploadUrl, res.cdnPrefix) });
    }
  }
  const pictures = out.filter((_f, i) => files[i]!.kind === "picture");
  if (pictures.length) await processPictures(c, pictures, signal);
  return out;
}

/**
 * The website lets MakerWorld process every uploaded image and waits for it. Best effort: the
 * draft works without it, so a failure here does not stop the upload.
 */
async function processPictures(c: MakerWorldClient, pictures: Uploaded[], signal: AbortSignal) {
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

function modelFileEntry(f: Uploaded): DraftModelFile {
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

export function registerPublishTools(env: ToolEnv) {
  const { server, config } = env;

  server.registerTool(
    "publish_model",
    {
      title: "Publish model",
      description:
        "MakerWorld: upload a model of the signed-in account. create_draft makes a private draft from local files (absolute paths inside the upload folder, by default the download folder) and details; update_draft (draft_id) changes details and adds files; submit (draft_id) hands a complete draft to MakerWorld's review, after which the model is public (asks the user); delete_draft deletes a draft (asks the user). Publishing needs at least 3 photos: real photos of a printed copy taken by the user. Renders, screenshots and generated images go to renders, never to photos; MakerWorld removes models that pass them off as photos and can suspend the account.",
      inputSchema: toolInput(
        z.object({
          action: z.enum(["create_draft", "update_draft", "submit", "delete_draft"]),
          draft_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("For update_draft, submit and delete_draft."),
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

      if (a.action === "submit" || a.action === "delete_draft") {
        if (!a.draft_id) throw new InputError(`${a.action} needs draft_id (list_my_models, kind: drafts).`);
        if (adds || edits)
          throw new InputError(`${a.action} takes only draft_id. Change the draft with update_draft first.`);
        const id = a.draft_id;
        const draft = await c.draft(id, signal);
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

      // create_draft / update_draft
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

      const photoPaths = new Set((a.photos ?? []).map((p) => expandHome(p)));
      const both = (a.renders ?? []).find((p) => photoPaths.has(expandHome(p)));
      if (both)
        throw new InputError(`"${basename(both)}" is listed as photo and as render; it is one or the other.`);

      // Check every file before anything is uploaded or created.
      const local = [
        ...(
          await Promise.all(
            (a.files ?? []).map((p) => localFile(p, "model", "Model file", config.uploadDirs)),
          )
        ).map((f) => ({
          ...f,
          kind: "model" as const,
          role: "file" as const,
        })),
        ...(a.cover
          ? [
              {
                ...(await localFile(a.cover, "picture", "Cover", config.uploadDirs)),
                kind: "picture" as const,
                role: "cover" as const,
              },
            ]
          : []),
        ...(
          await Promise.all((a.photos ?? []).map((p) => localFile(p, "picture", "Photo", config.uploadDirs)))
        ).map((f) => ({
          ...f,
          kind: "picture" as const,
          role: "photo" as const,
        })),
        ...(
          await Promise.all(
            (a.renders ?? []).map((p) => localFile(p, "picture", "Render", config.uploadDirs)),
          )
        ).map((f) => ({
          ...f,
          kind: "picture" as const,
          role: "render" as const,
        })),
      ];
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
      const of = (role: string) => uploaded.filter((_u, i) => local[i]!.role === role);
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
