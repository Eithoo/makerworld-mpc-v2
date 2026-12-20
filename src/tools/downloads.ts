/**
 * Downloads to the user's disk.
 *
 * MakerWorld answers a download call with a signed URL on its CDN. The file is fetched from there
 * (Bambu Lab hosts only, https only, no redirects), limited in size and written below the download
 * folder. The signed URL never leaves this module.
 */
import { randomBytes } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { copyFile, link, mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as z from "zod/v4";
import { suggest } from "../lib/text.js";
import { type FetchLike, MakerWorldApiError } from "../mw/client.js";
import { defaultProfile, dialogTitle, fileSize, isHttpsOn, modelUrl, walkFiles } from "../mw/mappers.js";
import type { ModelFile } from "../mw/types.js";
import { requireAccount } from "./account.js";
import { toolInput } from "./input.js";
import {
  bullet,
  InputError,
  modelRef,
  parseModelId,
  parseProfileIdFromUrl,
  safe,
  type ToolEnv,
  text,
  UNTRUSTED,
} from "./util.js";

/** Hosts MakerWorld serves files from. */
const DOWNLOAD_HOSTS = [".bblmw.com", ".bambulab.com", ".bambulab.cn"];

export function isDownloadHost(url: string): boolean {
  return isHttpsOn(url, DOWNLOAD_HOSTS);
}

/** Longest file name in bytes; leaves room for ` (999)` and the temporary suffix below 255. */
const MAX_NAME_BYTES = 200;
/** Names Windows reserves for devices, with or without an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** `s` cut to at most `max` UTF-8 bytes, without splitting a character. */
function clipBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s;
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out.trimEnd();
}

/**
 * A file name that is safe inside the download folder on every system: no path parts, no control
 * or reserved characters, not hidden, no Windows device name, at most 200 bytes with the
 * extension kept.
 */
export function safeFileName(name: string | undefined, fallback: string): string {
  const cleaned = basename((name ?? "").replace(/\\/g, "/"))
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    .replace(/[\u0000-\u001f<>:"|?*]/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  if (!cleaned) return fallback;
  const dot = cleaned.lastIndexOf(".");
  const hasExt = dot > 0 && cleaned.length - dot <= 16;
  let stem = hasExt ? cleaned.slice(0, dot) : cleaned;
  const ext = hasExt ? cleaned.slice(dot) : "";
  if (WINDOWS_RESERVED.test(stem.trim())) stem = `_${stem}`;
  stem = clipBytes(stem, MAX_NAME_BYTES - Buffer.byteLength(ext));
  return stem ? `${stem}${ext}` : fallback;
}

interface FlatFile {
  name: string;
  key?: string;
  size?: number;
}

/** The creator's model files without their folders. */
export function flatFiles(files: ModelFile[] | undefined | null): FlatFile[] {
  return walkFiles(files).map(({ name, file }) => ({
    name,
    key: file.unikey || undefined,
    size: file.modelSize,
  }));
}

/** `name.ext`, then `name (2).ext`, `name (3).ext` … */
function* candidates(target: string): Generator<string> {
  yield target;
  const dir = dirname(target);
  const name = basename(target);
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; i < 1000; i++) yield join(dir, `${stem} (${i})${ext}`);
}

const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

/**
 * Moves the finished temporary file to its name. Replacing is a rename; keeping an existing file
 * claims the first free name with an exclusive operation, so a file created meanwhile (or by a
 * second download of the same file) is never overwritten.
 */
async function place(part: string, target: string, overwrite: boolean): Promise<string> {
  if (overwrite) {
    await rename(part, target);
    return target;
  }
  for (const path of candidates(target)) {
    try {
      await link(part, path);
    } catch (e) {
      if (code(e) === "EEXIST") continue;
      // File systems without hard links (FAT, some network drives): an exclusive copy.
      try {
        await copyFile(part, path, constants.COPYFILE_EXCL);
      } catch (e2) {
        if (code(e2) === "EEXIST") continue;
        throw e2;
      }
    }
    await rm(part, { force: true });
    return path;
  }
  throw new InputError(
    `Too many files named ${basename(target)} in ${dirname(target)}. Pass overwrite: true or tidy the folder.`,
  );
}

const foreignHost = () =>
  new MakerWorldApiError(
    502,
    "",
    "MakerWorld answered with a download address outside its own file servers; nothing was downloaded.",
  );

/** Without a byte from the file server for this long, the download is given up. */
const STALL_MS = 60_000;

export interface SavedFile {
  path: string;
  bytes: number;
}

/**
 * Fetches a signed URL into `target` (or the first free `target (n)` when `overwrite` is false).
 * Partial files are removed on failure. Error messages never contain the signed URL.
 */
export async function saveDownload(
  fetchImpl: FetchLike,
  url: string,
  target: string,
  maxBytes: number,
  signal?: AbortSignal,
  opts: { overwrite?: boolean; stallMs?: number } = {},
): Promise<SavedFile> {
  if (!isDownloadHost(url)) throw foreignHost();
  const stallMs = opts.stallMs ?? STALL_MS;
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), stallMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), stallMs);
  };
  const both = signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal;
  const part = `${target}.${randomBytes(6).toString("hex")}.part`;
  let created = false;
  try {
    const res = await fetchImpl(url, { redirect: "error", signal: both });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw new MakerWorldApiError(
        res.status,
        "",
        `The file server answered HTTP ${res.status}. Download links are valid for a short time only; call the tool again.`,
      );
    }
    const tooBig = () =>
      new MakerWorldApiError(
        413,
        "",
        `The file is larger than the download limit of ${fileSize(maxBytes)} (MW_MAX_DOWNLOAD_MB); nothing was kept.`,
      );
    if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
      await res.body.cancel().catch(() => undefined);
      throw tooBig();
    }
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        alive();
        bytes += chunk.length;
        done(bytes > maxBytes ? tooBig() : null, chunk);
      },
    });
    const out = createWriteStream(part, { flags: "wx" });
    created = true;
    await pipeline(Readable.fromWeb(res.body as never), counter, out, { signal: both });
    const path = await place(part, target, opts.overwrite ?? false);
    created = false;
    return { path, bytes };
  } catch (e) {
    if (e instanceof MakerWorldApiError || e instanceof InputError) throw e;
    if (signal?.aborted) throw e;
    if (stalled.signal.aborted)
      throw new MakerWorldApiError(
        0,
        "",
        `MakerWorld's file server sent nothing for ${Math.round(stallMs / 1000)} seconds; the download was given up. Call the tool again.`,
      );
    // File system errors (no space, no permission) are not network trouble.
    if ((e as NodeJS.ErrnoException)?.syscall) throw e;
    const cause = code((e as { cause?: unknown })?.cause);
    throw new MakerWorldApiError(
      0,
      "",
      `Could not reach MakerWorld's file server${cause ? ` (${cause})` : ""}. Check the network connection and call the tool again.`,
    );
  } finally {
    clearTimeout(timer);
    if (created) await rm(part, { force: true });
  }
}

export function registerDownloadTools(env: ToolEnv) {
  const { server, config } = env;

  server.registerTool(
    "download_model",
    {
      title: "Download model",
      description:
        "MakerWorld: download a file of a model to this computer and return its path. Without file: the 3MF of a print profile (profile_id, default: the model's default profile), ready to open in Bambu Studio or OrcaSlicer. With file: one of the creator's model files (STL, STEP, …) by its name from get_model. Counts as a download on MakerWorld. Needs the signed-in account.",
      inputSchema: toolInput(
        z.object({
          model: modelRef,
          profile_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Print profile; default: the model's default profile."),
          file: z
            .string()
            .min(1)
            .max(300)
            .optional()
            .describe("Name of a model file as listed by get_model."),
          overwrite: z
            .boolean()
            .optional()
            .describe("Replace an existing file of the same name (default: keep both)."),
        }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;
      const id = parseModelId(a.model);
      const design = await c.design(id, signal);
      // Shortened to one line: the title is user content and appears in this tool's own sentences.
      const title = dialogTitle(design.title, `model ${id}`);

      let info: { name?: string; url?: string };
      let fallbackName: string;
      let what: string;
      if (a.file !== undefined) {
        const files = flatFiles(design.designExtension?.model_files);
        const wanted = a.file.trim().toLowerCase();
        const file =
          files.find((f) => f.name.toLowerCase() === wanted) ??
          files.find((f) => basename(f.name).toLowerCase() === wanted);
        if (!file)
          throw new InputError(
            `"${title}" has no model file named "${a.file}".${suggest(
              a.file,
              files.map((f) => f.name),
            )} Files: ${
              files
                .map((f) => f.name)
                .slice(0, 30)
                .join(", ") || "none"
            }.`,
          );
        if (!file.key)
          throw new InputError(
            `MakerWorld offers no download for "${file.name}". Download a print profile instead (omit file).`,
          );
        info = await c.modelFileDownload(id, file.key, signal);
        fallbackName = basename(file.name);
        what = `model file ${file.name}`;
      } else {
        const instances = design.instances ?? [];
        const wanted = a.profile_id ?? parseProfileIdFromUrl(a.model);
        const instance = wanted ? instances.find((i) => i.id === wanted) : defaultProfile(design);
        const profileId = wanted ?? instance?.id;
        if (!profileId)
          throw new InputError(`"${title}" has no print profile. Pass file to download a model file.`);
        if (instances.length && !instance)
          throw new InputError(
            `"${title}" has no print profile ${profileId}. Profiles: ${instances.map((i) => i.id).join(", ")}.`,
          );
        info = await c.profileDownload(profileId, signal);
        fallbackName = `${id}-profile-${profileId}.3mf`;
        what = `print profile ${profileId}${instance?.title ? ` "${dialogTitle(instance.title, "")}"` : ""}`;
      }
      if (!info.url)
        throw new MakerWorldApiError(
          502,
          "",
          "MakerWorld returned no download link. The model may cost points or be exclusive to members; open it on makerworld.com.",
        );

      // Checked before anything is created on disk.
      if (!isDownloadHost(info.url)) throw foreignHost();

      const root = resolve(config.downloadDir);
      const dir = join(root, safeFileName(`${id}-${design.slug ?? ""}`.replace(/-$/, ""), String(id)));
      // The folder and file names come from MakerWorld: they must stay below the download folder.
      if (!dir.startsWith(root + sep))
        throw new InputError("The download folder could not be built for this model.");
      await mkdir(dir, { recursive: true });
      const target = join(dir, safeFileName(info.name, safeFileName(fallbackName, `${id}.bin`)));
      if (!target.startsWith(dir + sep))
        throw new InputError("The file name of this download is not usable.");
      const saved = await saveDownload(c.fetchImpl, info.url, target, config.maxDownloadBytes, signal, {
        overwrite: !!a.overwrite,
      });

      const license = design.license || undefined;
      return text(
        [
          `Downloaded ${what} of "${title}" (${fileSize(saved.bytes) ?? "0 B"}). Names in quotes ${UNTRUSTED}.`,
          bullet([
            `File: ${saved.path}`,
            `Model: ${modelUrl(id, design.slug)}`,
            license && `License: ${license}. The license decides what the file may be used for.`,
          ]),
        ].join("\n"),
        {
          structuredContent: {
            path: saved.path,
            bytes: saved.bytes,
            model_id: id,
            title: design.title?.trim() || title,
            license,
            url: modelUrl(id, design.slug),
          },
        },
      );
    }),
  );
}
