/**
 * Managing MakerWorld print profiles with the signed-in account: adding and updating `.3mf`
 * print profiles (with pure-Node `.3mf` parsing and cloud slicing), changing visibility,
 * toggling Author's Choice, reordering profiles, and deleting or removing profiles.
 */
import { randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import * as z from "zod/v4";
import { sleep } from "../lib/abort.js";
import { MAX_3MF_BYTES, type ParsedThreeMf, parseThreeMfFile } from "../lib/threemf.js";
import { MakerWorldApiError, type MakerWorldClient } from "../mw/client.js";
import { dialogTitle, fileSize, modelUrl, oneLine } from "../mw/mappers.js";
import type {
  DraftExtInfo,
  SlicerCompatibilityResponse,
  SlicerDeviceCompat,
  V3DraftType,
  V3ModelFileRef,
  V3ModelInstance,
  V3PictureEntry,
} from "../mw/types.js";
import { requireAccount } from "./account.js";
import { toolInput } from "./input.js";
import {
  type LocalFile,
  localFile,
  MAX_PICTURES,
  MAX_TITLE,
  textToHtml,
  uploadBuffers,
  uploadFiles,
  v3DraftUrl,
} from "./publish.js";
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
  UNTRUSTED,
  userConfirmed,
} from "./util.js";

const MAX_PROFILES = 20;
const MAX_SLICE_POLLS = 18;
const DEFAULT_SLICE_POLL_MS = 3000;

interface CompatCamel {
  devModelName: string;
  devProductName: string;
  nozzleDiameter: number;
}

interface CompatSnake {
  dev_model_name: string;
  dev_product_name: string;
  nozzle_diameter: number;
}

function toCompatSnake(c: SlicerDeviceCompat | undefined | null, fallback: ParsedThreeMf): CompatSnake {
  const model = String(c?.dev_model_name ?? c?.devModelName ?? "").trim();
  const product = String(c?.dev_product_name ?? c?.devProductName ?? fallback.printerModel ?? "").trim();
  const nozzle = Number(c?.nozzle_diameter ?? c?.nozzleDiameter ?? fallback.printerVariant) || 0.4;
  return { dev_model_name: model, dev_product_name: product, nozzle_diameter: nozzle };
}

function toCompatCamel(c: SlicerDeviceCompat | CompatSnake): CompatCamel {
  return {
    devModelName: String(
      (c as SlicerDeviceCompat).dev_model_name ?? (c as CompatCamel).devModelName ?? "",
    ).trim(),
    devProductName: String(
      (c as SlicerDeviceCompat).dev_product_name ?? (c as CompatCamel).devProductName ?? "",
    ).trim(),
    nozzleDiameter:
      Number((c as SlicerDeviceCompat).nozzle_diameter ?? (c as CompatCamel).nozzleDiameter) || 0.4,
  };
}

function filterWithUrl(list: unknown): Record<string, unknown>[] {
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is Record<string, unknown> =>
    Boolean(
      item &&
        typeof item === "object" &&
        typeof (item as { url?: unknown }).url === "string" &&
        (item as { url: string }).url,
    ),
  );
}

function picRef(raw: unknown, withDir = false): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.url !== "string" || !o.url) return undefined;
  return {
    name: typeof o.name === "string" ? o.name : "",
    ...(withDir && typeof o.dir === "string" ? { dir: o.dir } : {}),
    url: o.url,
  };
}

function normalizePlates(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, i) => {
    const p = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const idx = typeof p.index === "number" && Number.isFinite(p.index) ? p.index : i + 1;
    const rawName = typeof p.name === "string" ? p.name.trim() : "";
    const thumbnail = picRef(p.thumbnail);
    const topPicture = picRef(p.top_picture, true);
    const pickPicture = picRef(p.pick_picture, true);
    const objects = Array.isArray(p.objects)
      ? p.objects
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
          .map((o) => ({ name: String(o.name ?? ""), identify_id: String(o.identify_id ?? "") }))
      : [];
    const filaments = Array.isArray(p.filaments)
      ? p.filaments
          .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
          .map((f) => ({
            id: String(f.id ?? ""),
            type: String(f.type ?? ""),
            color: String(f.color ?? ""),
            usedM: String(f.usedM ?? f.used_m ?? ""),
            usedG: String(f.usedG ?? f.used_g ?? ""),
          }))
      : [];
    return {
      index: idx,
      name: rawName || `Plate ${idx}`,
      ...(thumbnail ? { thumbnail } : {}),
      ...(topPicture ? { top_picture: topPicture } : {}),
      ...(pickPicture ? { pick_picture: pickPicture } : {}),
      objects,
      skipped_objects: Array.isArray(p.skipped_objects) ? p.skipped_objects : [],
      label_object_enabled: Boolean(p.label_object_enabled),
      prediction: Math.round(Number(p.prediction) || 0),
      weight: Math.round(Number(p.weight) || 0),
      filaments,
      warning: Array.isArray(p.warning) ? p.warning : [],
    };
  });
}

function stemTitle(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "");
  return (oneLine(stem) || "Print Profile").slice(0, MAX_TITLE);
}

function toV3Picture(name: string, url: string): V3PictureEntry {
  return { name, url, isRealLifePhoto: -1, isCompression: 0 };
}

interface BuiltProfile {
  modelFile: V3ModelFileRef;
  instance: V3ModelInstance;
  printerModel: string;
}

async function sliceAndBuildProfile(
  c: MakerWorldClient,
  opts: {
    draftType: V3DraftType;
    modelId: string;
    mfLocal: LocalFile;
    parsed: ParsedThreeMf;
    pictureLocals: LocalFile[];
    title: string;
    description?: string;
    visibility?: "public" | "private";
    keepExistingPictures?: V3PictureEntry[];
    fallbackCover?: string;
    existingInstanceId?: number;
    slicePollMs: number;
  },
  signal: AbortSignal,
): Promise<BuiltProfile> {
  const { parsed } = opts;
  let compatRes: SlicerCompatibilityResponse = {};
  if (parsed.settingsId) {
    compatRes = await c.slicerCompatibility(parsed.settingsId, signal);
  }

  const uploaded = await uploadFiles(
    c,
    [
      { ...opts.mfLocal, kind: "model" as const },
      ...opts.pictureLocals.map((p) => ({ ...p, kind: "picture" as const })),
    ],
    signal,
  );
  const mfUploaded = uploaded[0]!;
  const picUploaded = uploaded.slice(1);

  let fallbackPlatePic: { name: string; url: string } | undefined;
  if (!picUploaded.length && !opts.keepExistingPictures?.length && parsed.plateImages.length) {
    const [plate0] = await uploadBuffers(
      c,
      [{ name: parsed.plateImages[0]!.name, ext: "png", data: parsed.plateImages[0]!.data, kind: "picture" }],
      signal,
    );
    if (plate0) fallbackPlatePic = { name: plate0.name, url: plate0.url };
  }

  const f3MfId = randomUUID();
  const start = await c.startModelSlice(
    {
      bizType: "draft_submit",
      draftType: opts.draftType,
      modelId: opts.modelId,
      requestList: [{ bizKey: f3MfId, modelFile: mfUploaded.url, designType: 0, title: opts.title }],
    },
    signal,
  );
  if (start.errCode === 99) {
    throw new MakerWorldApiError(
      429,
      "/design-service/batch/my/model/slice",
      "MakerWorld's cloud slicer queue is rate-limited (errCode 99). Wait a minute and retry.",
    );
  }
  if (start.errCode !== undefined && start.errCode !== 0) {
    throw new MakerWorldApiError(
      400,
      "/design-service/batch/my/model/slice",
      `MakerWorld could not start slicing "${opts.mfLocal.name}"${start.errMsg ? `: ${start.errMsg}` : ` (errCode ${start.errCode})`}.`,
    );
  }

  let profileId = 0;
  let sliceRaw: Record<string, unknown> | undefined;
  for (let attempt = 0; attempt < MAX_SLICE_POLLS; attempt++) {
    if (attempt > 0) await sleep(opts.slicePollMs, signal);
    const q = await c.queryModelSlice(
      { modelId: opts.modelId, requestList: [{ bizType: "draft_submit", bizKey: f3MfId }] },
      signal,
    );
    if (q.errCode !== undefined && q.errCode !== 0) {
      throw new MakerWorldApiError(
        400,
        "/design-service/batch/my/model/query",
        `MakerWorld slicer query failed${q.errMsg ? `: ${q.errMsg}` : ` (errCode ${q.errCode})`}.`,
      );
    }
    const list = q.modelSliceEntityList ?? [];
    const item =
      list.find((r) => r.bizKey === f3MfId || r.bizKey === `${opts.modelId}:${f3MfId}`) ??
      (list.length === 1 && !list[0]?.bizKey ? list[0] : undefined);
    if (!item) continue;
    const status = String(item.status ?? "").toLowerCase();
    if (status === "success") {
      profileId = Number(item.profileId ?? 0);
      if (item.sliceResult) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(item.sliceResult);
        } catch {
          throw new MakerWorldApiError(
            502,
            "/design-service/batch/my/model/query",
            "MakerWorld returned invalid sliceResult JSON.",
          );
        }
        if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
          throw new MakerWorldApiError(
            502,
            "/design-service/batch/my/model/query",
            "MakerWorld returned an unexpected sliceResult payload.",
          );
        }
        const rawObj = parsedJson as { profile?: unknown };
        sliceRaw =
          rawObj.profile && typeof rawObj.profile === "object" && !Array.isArray(rawObj.profile)
            ? (rawObj.profile as Record<string, unknown>)
            : (parsedJson as Record<string, unknown>);
      } else {
        sliceRaw = {};
      }
      break;
    }
    if (status === "fail" || status === "failed" || status === "error") {
      const reason = item.errorMsg ?? item.errMsg ?? item.error;
      throw new MakerWorldApiError(
        400,
        "/design-service/batch/my/model/query",
        `MakerWorld failed to slice "${opts.mfLocal.name}"${reason ? `: ${reason}` : "."}`,
      );
    }
  }
  if (!sliceRaw) {
    throw new MakerWorldApiError(
      504,
      "/design-service/batch/my/model/query",
      `Timed out waiting for MakerWorld to slice "${opts.mfLocal.name}". Retry in a minute.`,
    );
  }

  const plates = normalizePlates(sliceRaw.plates);
  const plateThumbUrls = plates
    .map((p) => {
      const thumb = p.thumbnail as { url?: unknown } | undefined;
      return typeof thumb?.url === "string" ? thumb.url : "";
    })
    .filter(Boolean);
  const platesPics = plateThumbUrls.length ? plateThumbUrls : fallbackPlatePic ? [fallbackPlatePic.url] : [];

  const projectSettings = {
    layerHeight: parsed.layerHeight,
    wallLoops: parsed.wallLoops,
    sparseInfillDensity: parsed.sparseInfillDensity,
  };
  const compatSnake = toCompatSnake(
    compatRes.compatibility ?? (sliceRaw.compatibility as SlicerDeviceCompat | undefined),
    parsed,
  );
  const rawOtherCompat =
    compatRes.other_compatibility ??
    compatRes.otherCompatibility ??
    (sliceRaw.other_compatibility as SlicerDeviceCompat[] | undefined) ??
    (sliceRaw.otherCompatibility as SlicerDeviceCompat[] | undefined) ??
    [];
  const otherCompat = rawOtherCompat.map(toCompatCamel);
  const uploadedPicEntries = picUploaded.map((p) => toV3Picture(p.name, p.url));
  const combinedAux = [...(opts.keepExistingPictures ?? []), ...uploadedPicEntries];
  if (combinedAux.length > MAX_PICTURES) {
    throw new InputError(`A print profile can have at most ${MAX_PICTURES} pictures.`);
  }
  const auxPics: V3PictureEntry[] = combinedAux.length
    ? combinedAux
    : fallbackPlatePic
      ? [toV3Picture(fallbackPlatePic.name, fallbackPlatePic.url)]
      : platesPics[0]
        ? [toV3Picture("plate_1.png", platesPics[0])]
        : opts.fallbackCover
          ? [toV3Picture("cover.png", opts.fallbackCover)]
          : [];

  const modelFile: V3ModelFileRef = {
    f3MfId,
    name: opts.mfLocal.name,
    size: opts.mfLocal.size,
    url: mfUploaded.url,
    ...(opts.existingInstanceId ? { instanceId: opts.existingInstanceId } : {}),
    profileId,
    profileId2d: "",
    isNew: true,
  };

  const hasAssemblyPic = Boolean(sliceRaw.has_assembly_pic ?? sliceRaw.hasAssemblyPic ?? false);
  const hasFilamentMixed = Boolean(
    sliceRaw.has_filament_mixed ??
      sliceRaw.hasFilamentMixed ??
      (Array.isArray(sliceRaw.filament_is_mixed) &&
        sliceRaw.filament_is_mixed.some((v) => v !== "0" && v !== 0 && v !== false && v !== "")),
  );

  const rawF3mf =
    sliceRaw.f3mf && typeof sliceRaw.f3mf === "object" && !Array.isArray(sliceRaw.f3mf)
      ? (sliceRaw.f3mf as Record<string, unknown>)
      : {};
  const normalizedF3mf = {
    name: typeof rawF3mf.name === "string" && rawF3mf.name.trim() ? rawF3mf.name : opts.mfLocal.name,
    url: typeof rawF3mf.url === "string" && rawF3mf.url ? rawF3mf.url : mfUploaded.url,
    isRealLifePhoto: 0,
    isCompression: 0,
    size: typeof rawF3mf.size === "number" && rawF3mf.size > 0 ? rawF3mf.size : opts.mfLocal.size,
  };

  const instance: V3ModelInstance = {
    model3MF: { ...modelFile },
    result: "success",
    resultType: 0,
    resultDesc: "",
    platesPics,
    printer: {
      model: parsed.printerModel || compatSnake.dev_product_name,
      variant: parsed.printerVariant,
      settingsId: parsed.settingsId,
    },
    compatibility: compatSnake,
    projectSettings,
    modelInfo: {
      f3mf: normalizedF3mf,
      auxiliaryPictures: filterWithUrl(sliceRaw.auxiliary_pictures ?? sliceRaw.auxiliaryPictures),
      auxiliaryBom: filterWithUrl(sliceRaw.auxiliary_bom ?? sliceRaw.auxiliaryBom),
      auxiliaryGuide: filterWithUrl(sliceRaw.auxiliary_guide ?? sliceRaw.auxiliaryGuide),
      auxiliaryOther: filterWithUrl(sliceRaw.auxiliary_other ?? sliceRaw.auxiliaryOther),
      compatibility: toCompatCamel(compatSnake),
      otherCompatibility: otherCompat,
      plates,
      projectSettings,
      hasAssemblyPic,
      qualifiedAssembly: false,
      hasFilamentMixed,
      nozzleTypeList: [],
    },
    instanceBaseInfo: {
      instanceName: opts.title,
      instanceSummary: opts.description ? textToHtml(opts.description) : "",
      auxiliaryPictures: auxPics,
      bomsNeeded: false,
      bomsOfKitsNeeded: false,
      boms: [],
      bomsOfFilaments: [],
      bomsOfMaterials: [],
      bomsOfOtherPartList: [],
    },
    instancePublishLabelList: ["3D_model"],
    instancePrivate: opts.visibility === "private" ? 3 : 1,
    isPrinterPresetChanged: false,
    hasAssemblyPic,
  };

  return {
    modelFile,
    instance,
    printerModel: dialogTitle(parsed.printerModel || compatSnake.dev_product_name, "printer"),
  };
}

function nextAuxPictures(
  existing: V3PictureEntry[] | null | undefined,
  newCount: number,
  replacePictures?: boolean,
): V3PictureEntry[] {
  const kept = replacePictures ? [] : Array.isArray(existing) ? existing.filter((x) => Boolean(x?.url)) : [];
  if (kept.length + newCount > MAX_PICTURES) {
    throw new InputError(`A print profile can have at most ${MAX_PICTURES} pictures.`);
  }
  return kept;
}

function patchInstanceMetadata(
  inst: V3ModelInstance,
  patch: {
    title?: string;
    description?: string;
    uploadedPics: { name: string; url: string }[];
    replacePictures?: boolean;
    visibility?: "public" | "private";
  },
): V3ModelInstance {
  const base = { ...(inst.instanceBaseInfo ?? {}) };
  if (patch.title !== undefined) base.instanceName = patch.title;
  if (patch.description !== undefined)
    base.instanceSummary = patch.description ? textToHtml(patch.description) : "";
  if (patch.uploadedPics.length) {
    const entries = patch.uploadedPics.map((p) => toV3Picture(p.name, p.url));
    const kept = nextAuxPictures(base.auxiliaryPictures, entries.length, patch.replacePictures);
    base.auxiliaryPictures = [...kept, ...entries];
  }
  return {
    ...inst,
    instanceBaseInfo: base,
    ...(patch.visibility ? { instancePrivate: patch.visibility === "private" ? 3 : 1 } : {}),
  };
}

function replaceOrAppendModelFile(
  files: V3ModelFileRef[] | null | undefined,
  next: V3ModelFileRef,
  matchInstanceId?: number,
  matchF3mfId?: string,
  replaceSingle?: boolean,
): V3ModelFileRef[] {
  const list = [...(files ?? [])];
  if (matchInstanceId !== undefined) {
    const idx = list.findIndex(
      (f) => f.instanceId === matchInstanceId || (matchF3mfId && f.f3MfId === matchF3mfId),
    );
    if (idx >= 0) {
      list[idx] = next;
      return list;
    }
    if (replaceSingle && list.length === 1) {
      list[0] = next;
      return list;
    }
  }
  list.push(next);
  return list;
}

export function registerProfileTools(env: ToolEnv, opts?: { slicePollMs?: number }) {
  const { server, config } = env;
  const slicePollMs = opts?.slicePollMs ?? DEFAULT_SLICE_POLL_MS;

  server.registerTool(
    "manage_print_profile",
    {
      title: "Manage print profiles",
      description:
        "MakerWorld: manage print profiles (.3mf) on published models. add/update validate & slice a Bambu Studio .3mf into the edit/profile draft (submit: true sends to review after confirmation). Direct actions: set_visibility (asks), delete (asks; third_party: true removes another user's profile from your model), set_authors_choice, reorder.",
      inputSchema: toolInput(
        z.object({
          action: z.enum(["add", "update", "delete", "set_visibility", "set_authors_choice", "reorder"]),
          design_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Model id (required for add, update, reorder)."),
          profile_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Print profile id (required for update, delete, set_visibility, set_authors_choice)."),
          file: z
            .string()
            .optional()
            .describe("Local Bambu Studio .3mf path inside MW_UPLOAD_DIR (add; optional on update)."),
          title: z
            .string()
            .trim()
            .min(1)
            .max(MAX_TITLE)
            .optional()
            .describe("Profile title (1-50 chars; defaults to filename on add)."),
          description: z.string().trim().max(5000).optional().describe("Profile notes/summary."),
          pictures: z
            .array(z.string())
            .max(MAX_PICTURES)
            .optional()
            .describe("Local image paths inside MW_UPLOAD_DIR."),
          replace_pictures: z
            .boolean()
            .optional()
            .describe("update: replace profile pictures instead of appending."),
          visibility: z
            .enum(["public", "private"])
            .optional()
            .describe("set_visibility target (also optional on add/update)."),
          recommended: z
            .boolean()
            .optional()
            .describe("set_authors_choice: true to recommend, false to clear."),
          profile_ids: z
            .array(z.number().int().positive())
            .min(1)
            .max(MAX_PROFILES)
            .optional()
            .describe("reorder: complete ordered list of print profile ids."),
          third_party: z
            .boolean()
            .optional()
            .describe("delete: true to remove another creator's profile from your own model."),
          submit: z
            .boolean()
            .optional()
            .describe("add/update: submit draft for review immediately (asks the user)."),
          user_confirmed: userConfirmed,
        }),
      ),
      annotations: PUBLIC_WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;

      if (a.action === "set_authors_choice") {
        if (!a.profile_id || a.recommended === undefined) {
          throw new InputError("set_authors_choice needs profile_id and recommended.");
        }
        await c.setPrintProfileAuthorsChoice(a.profile_id, a.recommended, signal, a.design_id);
        return text(
          `${a.recommended ? "Set" : "Cleared"} Author's Choice on print profile ${a.profile_id}.`,
          {
            structuredContent: {
              action: a.action,
              design_id: a.design_id ?? null,
              profile_id: a.profile_id,
            },
          },
        );
      }

      if (a.action === "reorder") {
        if (!a.design_id || !a.profile_ids?.length) {
          throw new InputError("reorder needs design_id and profile_ids.");
        }
        if (new Set(a.profile_ids).size !== a.profile_ids.length) {
          throw new InputError("profile_ids contains duplicate profile ids.");
        }
        await c.reorderPrintProfiles(a.design_id, a.profile_ids, signal);
        return text(
          `Reordered ${a.profile_ids.length} print profile(s) on model ${a.design_id}: ${a.profile_ids.join(", ")}.`,
          {
            structuredContent: {
              action: a.action,
              design_id: a.design_id,
              profiles: a.profile_ids.map((id) => ({ profile_id: id })),
              url: modelUrl(a.design_id),
            },
          },
        );
      }

      if (a.action === "set_visibility") {
        if (!a.profile_id || !a.visibility) {
          throw new InputError('set_visibility needs profile_id and visibility ("public" or "private").');
        }
        const prompt = `Set print profile ${a.profile_id} on MakerWorld to ${a.visibility}?`;
        const block = notConfirmed(
          confirmAction(server, ctx, prompt, a.user_confirmed, config.requireElicitation),
          declinedText("Profile visibility was not changed.", config.requireElicitation),
          `Ask the user before changing profile ${a.profile_id} to ${a.visibility}, then call again with user_confirmed: true.`,
        );
        if (block) return block;
        await c.setPrintProfileOnline(a.profile_id, a.visibility === "public", signal, a.design_id);
        return text(`Print profile ${a.profile_id} is now ${a.visibility}.`, {
          structuredContent: {
            action: a.action,
            design_id: a.design_id ?? null,
            profile_id: a.profile_id,
          },
        });
      }

      if (a.action === "delete") {
        if (!a.profile_id) throw new InputError("delete needs profile_id.");
        const prompt = a.third_party
          ? `Remove third-party print profile ${a.profile_id} from your MakerWorld model?`
          : `Permanently delete your print profile ${a.profile_id} from MakerWorld?`;
        const block = notConfirmed(
          confirmAction(server, ctx, prompt, a.user_confirmed, config.requireElicitation),
          declinedText("Nothing was deleted.", config.requireElicitation),
          `Ask the user before ${a.third_party ? "removing" : "deleting"} print profile ${a.profile_id}, then call again with user_confirmed: true.`,
        );
        if (block) return block;
        if (a.third_party) {
          await c.removeThirdPartyProfile(a.profile_id, signal, a.design_id);
        } else {
          await c.deletePrintProfile(a.profile_id, signal, a.design_id);
        }
        return text(
          a.third_party
            ? `Removed third-party print profile ${a.profile_id} from the model.`
            : `Deleted print profile ${a.profile_id}.`,
          {
            structuredContent: {
              action: a.action,
              design_id: a.design_id ?? null,
              profile_id: a.profile_id,
            },
          },
        );
      }

      // Draft-backed mutations: add / update
      if (!a.design_id) throw new InputError(`${a.action} needs design_id.`);
      if (a.action === "add" && !a.file) throw new InputError("add needs file (local .3mf path).");
      if (a.replace_pictures && !a.pictures?.length) {
        throw new InputError("replace_pictures requires at least one path in pictures.");
      }
      if (a.action === "update") {
        if (!a.profile_id) throw new InputError("update needs profile_id.");
        if (
          !a.file &&
          a.title === undefined &&
          a.description === undefined &&
          !a.pictures?.length &&
          !a.visibility
        ) {
          throw new InputError(
            "Pass at least one field to update (file, title, description, pictures or visibility).",
          );
        }
      }

      let mfLocal: LocalFile | undefined;
      let parsedMf: ParsedThreeMf | undefined;
      if (a.file) {
        mfLocal = await localFile(a.file, "model", "Print profile", config.uploadDirs);
        if (mfLocal.ext !== "3mf" || extname(mfLocal.path).toLowerCase() !== ".3mf") {
          throw new InputError(
            `"${mfLocal.name}" is a .${mfLocal.ext} file. Print profiles must be sliced Bambu Studio .3mf files (raw model files are uploaded with publish_model).`,
          );
        }
        if (mfLocal.size > MAX_3MF_BYTES) {
          throw new InputError(
            `"${mfLocal.name}" (${fileSize(mfLocal.size)}) exceeds MakerWorld's 200 MB .3mf limit.`,
          );
        }
        parsedMf = await parseThreeMfFile(mfLocal.path, "Print profile");
      }
      const pictureLocals = a.pictures?.length
        ? await Promise.all(
            a.pictures.map((p) => localFile(p, "picture", "Profile picture", config.uploadDirs)),
          )
        : [];
      if (pictureLocals.length > MAX_PICTURES) {
        throw new InputError(`A print profile can have at most ${MAX_PICTURES} pictures.`);
      }

      const safeTitlePrompt = dialogTitle(
        a.title ?? (mfLocal ? stemTitle(mfLocal.name) : undefined),
        `profile ${a.profile_id}`,
      );
      const safeFilePrompt = mfLocal ? dialogTitle(basename(mfLocal.name), "file.3mf") : ".3mf";
      if (a.submit) {
        const prompt =
          a.action === "add"
            ? `Upload and submit print profile "${safeTitlePrompt}" (${safeFilePrompt}) to model ${a.design_id} for MakerWorld review?`
            : `Update and submit print profile ${a.profile_id} on model ${a.design_id} for MakerWorld review?`;
        const block = notConfirmed(
          confirmAction(server, ctx, prompt, a.user_confirmed, config.requireElicitation),
          declinedText("Nothing was uploaded or submitted.", config.requireElicitation),
          `Ask the user before submitting print profile changes on model ${a.design_id}, then call again with user_confirmed: true.`,
        );
        if (block) return block;
      }

      const [design, me] = await Promise.all([c.design(a.design_id, signal), c.myProfile(signal)]);
      const isOwnModel = Boolean(me.uid && design.designCreator?.uid && me.uid === design.designCreator.uid);
      const modelTitle = dialogTitle(design.title, `model ${a.design_id}`);
      const modelLabel = isOwnModel ? `"${modelTitle}"` : `"${modelTitle}" (model title ${UNTRUSTED})`;

      if (a.action === "add") {
        const draftType: V3DraftType = isOwnModel ? "editDesign" : "newInstance";
        const countRes = await c.v3DraftCount(a.design_id, draftType, signal);
        const reviewingCount =
          (countRes.countList ?? []).find((item) => item.status === "Reviewing")?.count ?? 0;
        const profileTitle = a.title ?? stemTitle(mfLocal!.name);

        if (isOwnModel) {
          const opened = await c.openEditDraft({ designId: a.design_id, draftType: "editDesign" }, signal);
          if (!opened.id) {
            throw new MakerWorldApiError(
              502,
              "/design-service/edit/my/design/draft",
              "MakerWorld returned no draft id.",
            );
          }
          const detail = await c.draftDetail(opened.id, signal);
          if (detail.designId !== a.design_id) {
            throw new MakerWorldApiError(
              502,
              `/design-service/my/draft/detail/${opened.id}`,
              `MakerWorld returned draft ${opened.id} for model ${detail.designId ?? "unknown"} instead of ${a.design_id}.`,
            );
          }
          if (!detail.draftExtInfo) {
            throw new MakerWorldApiError(
              502,
              `/design-service/my/draft/detail/${opened.id}`,
              `MakerWorld returned no draftExtInfo for draft ${opened.id}.`,
            );
          }
          if (!detail.modelId) {
            throw new MakerWorldApiError(
              502,
              `/design-service/my/draft/detail/${opened.id}`,
              "Edit draft has no modelId for slicing.",
            );
          }
          const ext = structuredClone(detail.draftExtInfo) as DraftExtInfo;
          const instances = [...(ext.modelInstanceList ?? [])];
          if (instances.length >= MAX_PROFILES) {
            throw new InputError(
              `Model ${a.design_id} already has ${MAX_PROFILES} print profiles (MakerWorld limit).`,
            );
          }
          const built = await sliceAndBuildProfile(
            c,
            {
              draftType: "editDesign",
              modelId: detail.modelId,
              mfLocal: mfLocal!,
              parsed: parsedMf!,
              pictureLocals,
              title: profileTitle,
              description: a.description,
              visibility: a.visibility,
              fallbackCover: ext.modelBaseInfo?.cover || design.cover,
              slicePollMs,
            },
            signal,
          );
          ext.modelInstanceList = [...instances, built.instance];
          ext.modelAssets = {
            ...(ext.modelAssets ?? {}),
            modelFiles: replaceOrAppendModelFile(ext.modelAssets?.modelFiles, built.modelFile),
          };
          await c.updateV3Draft(opened.id, ext, signal);
          if (a.submit) await c.submitDraft(opened.id, signal, a.design_id);
          const reviewNote =
            reviewingCount > 0
              ? "Note: another edit draft for this model is already in MakerWorld review."
              : "";
          const editUrl = v3DraftUrl(opened.id);
          const shownTitle = dialogTitle(profileTitle, "Print Profile");
          return text(
            [
              a.submit
                ? `Submitted new print profile "${shownTitle}" (${built.printerModel}) on ${modelLabel}.`
                : `Added print profile "${shownTitle}" (${built.printerModel}) to edit draft ${opened.id} for ${modelLabel}.`,
              bullet([
                `Edit draft id: ${opened.id} · profiles in draft: ${ext.modelInstanceList.length}`,
                `Edit on the website: ${editUrl}`,
                a.submit
                  ? "Status: Reviewing — MakerWorld moderation must approve edits before they appear publicly."
                  : `Saved in draft only. Call publish_model (action: "submit", draft_id: ${opened.id}, design_id: ${a.design_id}) to submit for review.`,
                reviewNote,
              ]),
            ].join("\n"),
            {
              structuredContent: {
                action: a.action,
                design_id: a.design_id,
                profile_id: null,
                draft_id: opened.id,
                title: profileTitle,
                submitted: Boolean(a.submit),
                url: editUrl,
              },
            },
          );
        }

        // Third-party model (`newInstance`)
        const gen = await c.generateModelId(
          { title: profileTitle, draftType: "newInstance", designId: a.design_id },
          signal,
        );
        const modelId = gen.modelId ?? gen.id;
        if (!modelId) {
          throw new MakerWorldApiError(
            502,
            "/design-service/generate/design/modelid",
            "MakerWorld returned no modelId.",
          );
        }
        const built = await sliceAndBuildProfile(
          c,
          {
            draftType: "newInstance",
            modelId,
            mfLocal: mfLocal!,
            parsed: parsedMf!,
            pictureLocals,
            title: profileTitle,
            description: a.description,
            visibility: a.visibility,
            fallbackCover: design.cover,
            slicePollMs,
          },
          signal,
        );
        const ext: DraftExtInfo = {
          modelAssets: { modelFiles: [built.modelFile] },
          modelInstanceList: [built.instance],
          otherInfo: { draftType: "newInstance" },
        };
        const created = await c.createV3Draft(
          { draftType: "newInstance", originDesignId: a.design_id, modelId, draftExtInfo: ext },
          signal,
        );
        if (!created.id) {
          throw new MakerWorldApiError(
            502,
            "/design-service/create/design/v3/draft",
            "MakerWorld returned no draft id.",
          );
        }
        if (a.submit) await c.submitDraft(created.id, signal, a.design_id);
        const reviewNote =
          reviewingCount > 0 ? "Note: another profile draft for this model is in review." : "";
        const editUrl = v3DraftUrl(created.id);
        const shownTitle = dialogTitle(profileTitle, "Print Profile");
        return text(
          [
            a.submit
              ? `Submitted community print profile "${shownTitle}" (${built.printerModel}) for ${modelLabel}.`
              : `Created draft ${created.id} for community print profile "${shownTitle}" (${built.printerModel}) on ${modelLabel}.`,
            bullet([
              `Draft id: ${created.id}`,
              `Edit on the website: ${editUrl}`,
              a.submit
                ? "Status: Reviewing — MakerWorld moderation must approve before it appears publicly."
                : `Saved in draft only. Call publish_model (action: "submit", draft_id: ${created.id}, design_id: ${a.design_id}) when ready.`,
              reviewNote,
            ]),
          ].join("\n"),
          {
            structuredContent: {
              action: a.action,
              design_id: a.design_id,
              profile_id: null,
              draft_id: created.id,
              title: profileTitle,
              submitted: Boolean(a.submit),
              url: editUrl,
            },
          },
        );
      }

      // action === "update"
      const draftType: "editDesign" | "editInstance" = isOwnModel ? "editDesign" : "editInstance";
      const opened = await c.openEditDraft(
        isOwnModel
          ? { designId: a.design_id, draftType: "editDesign" }
          : { designId: a.design_id, instanceId: a.profile_id, draftType: "editInstance" },
        signal,
      );
      if (!opened.id) {
        throw new MakerWorldApiError(
          502,
          "/design-service/edit/my/design/draft",
          "MakerWorld returned no draft id.",
        );
      }
      const detail = await c.draftDetail(opened.id, signal);
      if (detail.designId !== a.design_id) {
        throw new MakerWorldApiError(
          502,
          `/design-service/my/draft/detail/${opened.id}`,
          `MakerWorld returned draft ${opened.id} for model ${detail.designId ?? "unknown"} instead of ${a.design_id}.`,
        );
      }
      if (!detail.draftExtInfo) {
        throw new MakerWorldApiError(
          502,
          `/design-service/my/draft/detail/${opened.id}`,
          `MakerWorld returned no draftExtInfo for draft ${opened.id}.`,
        );
      }
      const ext = structuredClone(detail.draftExtInfo) as DraftExtInfo;
      const instances = [...(ext.modelInstanceList ?? [])];
      let idx = instances.findIndex((inst) => inst.model3MF?.instanceId === a.profile_id);
      if (idx < 0 && !isOwnModel && instances.length === 1 && detail.instanceId === a.profile_id) {
        idx = 0;
      }
      if (idx < 0) {
        throw new InputError(`Print profile ${a.profile_id} was not found in model ${a.design_id}.`);
      }

      const existing = instances[idx]!;
      const existingTitle = existing.instanceBaseInfo?.instanceName ?? `Profile ${a.profile_id}`;
      // Validate picture cap against existing entries before any uploads or slicing occur.
      const keptExistingPics = nextAuxPictures(
        existing.instanceBaseInfo?.auxiliaryPictures,
        pictureLocals.length,
        a.replace_pictures,
      );

      let finalTitle = a.title ?? existingTitle;
      if (mfLocal && parsedMf) {
        if (!detail.modelId) {
          throw new MakerWorldApiError(
            502,
            `/design-service/my/draft/detail/${opened.id}`,
            "Edit draft has no modelId for slicing.",
          );
        }
        const built = await sliceAndBuildProfile(
          c,
          {
            draftType,
            modelId: detail.modelId,
            mfLocal,
            parsed: parsedMf,
            pictureLocals,
            title: finalTitle,
            description: a.description,
            visibility: a.visibility,
            keepExistingPictures: keptExistingPics,
            fallbackCover: ext.modelBaseInfo?.cover || design.cover,
            existingInstanceId: a.profile_id,
            slicePollMs,
          },
          signal,
        );
        built.instance.instanceBaseInfo = {
          ...(built.instance.instanceBaseInfo ?? {}),
          ...(existing.instanceBaseInfo ?? {}),
          instanceName: finalTitle,
          ...(a.description !== undefined
            ? { instanceSummary: a.description ? textToHtml(a.description) : "" }
            : {}),
          auxiliaryPictures: built.instance.instanceBaseInfo?.auxiliaryPictures ?? [],
        };
        if (existing.instancePublishLabelList !== undefined) {
          built.instance.instancePublishLabelList = existing.instancePublishLabelList;
        }
        if (a.visibility === undefined && existing.instancePrivate !== undefined) {
          built.instance.instancePrivate = existing.instancePrivate;
        }
        instances[idx] = built.instance;
        ext.modelAssets = {
          ...(ext.modelAssets ?? {}),
          modelFiles: replaceOrAppendModelFile(
            ext.modelAssets?.modelFiles,
            built.modelFile,
            a.profile_id,
            existing.model3MF?.f3MfId,
            !isOwnModel,
          ),
        };
      } else {
        const uploadedPics = pictureLocals.length
          ? (
              await uploadFiles(
                c,
                pictureLocals.map((p) => ({ ...p, kind: "picture" as const })),
                signal,
              )
            ).map((p) => ({ name: p.name, url: p.url }))
          : [];
        instances[idx] = patchInstanceMetadata(existing, {
          title: a.title,
          description: a.description,
          uploadedPics,
          replacePictures: a.replace_pictures,
          visibility: a.visibility,
        });
        finalTitle = instances[idx]!.instanceBaseInfo?.instanceName ?? existingTitle;
      }

      ext.modelInstanceList = instances;
      await c.updateV3Draft(opened.id, ext, signal);
      if (a.submit) await c.submitDraft(opened.id, signal, a.design_id);

      const editUrl = v3DraftUrl(opened.id);
      const shownFinalTitle = dialogTitle(finalTitle, `profile ${a.profile_id}`);
      return text(
        [
          a.submit
            ? `Submitted updates to print profile ${a.profile_id} ("${shownFinalTitle}") on ${modelLabel}.`
            : `Updated print profile ${a.profile_id} ("${shownFinalTitle}") in draft ${opened.id} for ${modelLabel}.`,
          bullet([
            `Draft id: ${opened.id}`,
            `Edit on the website: ${editUrl}`,
            a.submit
              ? "Status: Reviewing — MakerWorld moderation must approve edits before they appear publicly."
              : `Saved in draft only. Call publish_model (action: "submit", draft_id: ${opened.id}, design_id: ${a.design_id}) to submit for review.`,
          ]),
        ].join("\n"),
        {
          structuredContent: {
            action: a.action,
            design_id: a.design_id,
            profile_id: a.profile_id,
            draft_id: opened.id,
            title: finalTitle,
            submitted: Boolean(a.submit),
            url: editUrl,
          },
        },
      );
    }),
  );
}
