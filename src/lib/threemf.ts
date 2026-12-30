/**
 * Pure-Node parser and validator for Bambu Studio `.3mf` files.
 *
 * Uses only `node:zlib` (`inflateRawSync`) and strict Central Directory / Local File Header
 * bounds checks so ZIP bombs, malformed archives, non-Bambu Studio `.3mf` exports, and
 * G-code-only `.3mf` files are rejected before anything is uploaded.
 */
import { readFile, stat } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { oneLine } from "../mw/mappers.js";
import { InputError } from "../tools/util.js";

/** MakerWorld limit for `.3mf` print profile uploads (200 MB). */
export const MAX_3MF_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 10_000;
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_PNG_BYTES = 30 * 1024 * 1024;
const MAX_TOTAL_EXTRACTED_BYTES = 64 * 1024 * 1024;
const MAX_PLATES = 16;

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface ParsedThreeMf {
  application: string;
  printerModel: string;
  printerVariant: number;
  settingsId: string;
  layerHeight: string;
  wallLoops: string;
  sparseInfillDensity: string;
  plateImages: { name: string; data: Buffer }[];
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function safeName(raw: string): string {
  return (oneLine(raw) ?? "").slice(0, 80) || "entry";
}

function findEocd(buf: Buffer, label: string): number {
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) return i;
  }
  throw new InputError(`${label} is not a valid 3MF (ZIP) archive.`);
}

function parseZipDirectory(buf: Buffer, label: string): { entries: ZipEntry[]; cdOffset: number } {
  if (buf.length < 22) throw new InputError(`${label} is not a valid 3MF (ZIP) archive.`);
  const eocdOffset = findEocd(buf, label);
  const disk = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (
    disk !== 0 ||
    cdDisk !== 0 ||
    diskEntries !== totalEntries ||
    diskEntries === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new InputError(`${label} uses unsupported multi-disk or ZIP64 structures.`);
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new InputError(`${label} contains too many archive entries (max ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new InputError(`${label} has a corrupted ZIP directory.`);
  }

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== CD_SIG) {
      throw new InputError(`${label} has a corrupted ZIP central directory.`);
    }
    const flags = buf.readUInt16LE(pos + 8);
    if ((flags & 1) !== 0) {
      throw new InputError(`${label} contains encrypted entries, which are not supported.`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      throw new InputError(`${label} has a truncated ZIP entry header.`);
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new InputError(`${label} uses unsupported ZIP64 entry headers.`);
    }
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    if (rawName.includes("\0")) {
      throw new InputError(`${label} contains an invalid archive entry name.`);
    }
    entries.push({
      name: rawName.replaceAll("\\", "/").replace(/^\/+/, ""),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos = headerEnd;
  }
  return { entries, cdOffset };
}

function extractEntry(
  buf: Buffer,
  entry: ZipEntry,
  cdOffset: number,
  maxBytes: number,
  label: string,
): Buffer {
  const entryName = safeName(entry.name);
  if (entry.uncompressedSize > maxBytes) {
    throw new InputError(`${label} entry "${entryName}" exceeds the extraction safety limit.`);
  }
  const off = entry.localHeaderOffset;
  if (off + 30 > cdOffset || buf.readUInt32LE(off) !== LFH_SIG) {
    throw new InputError(`${label} entry "${entryName}" has a corrupted local header.`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart < off + 30 || dataEnd > cdOffset) {
    throw new InputError(`${label} entry "${entryName}" extends past the archive directory.`);
  }
  const slice = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new InputError(`${label} entry "${entryName}" has inconsistent stored size.`);
    }
    if (slice.length > maxBytes) {
      throw new InputError(`${label} entry "${entryName}" exceeds the extraction safety limit.`);
    }
    return Buffer.from(slice);
  }
  if (entry.method === 8) {
    try {
      return inflateRawSync(slice, { maxOutputLength: maxBytes });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        throw new InputError(`${label} entry "${entryName}" expands past the safety limit.`);
      }
      throw new InputError(`${label} entry "${entryName}" failed DEFLATE decompression.`);
    }
  }
  throw new InputError(`${label} entry "${entryName}" uses unsupported ZIP compression (${entry.method}).`);
}

/** Single-pass O(n) `<metadata name="...">...</metadata>` reader (immune to ReDoS, Unicode length drift, and self-closing tags). */
function readMetadataMap(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const lower = xml.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const NAME_ATTR = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
  let pos = 0;
  while (pos < lower.length) {
    const start = lower.indexOf("<metadata", pos);
    if (start < 0) break;
    const afterTag = lower[start + 9];
    if (afterTag !== undefined && !/[\s>/]/.test(afterTag)) {
      pos = start + 9;
      continue;
    }
    const tagEnd = xml.indexOf(">", start + 9);
    if (tagEnd < 0) break;
    if (xml[tagEnd - 1] === "/") {
      pos = tagEnd + 1;
      continue;
    }
    const openTag = xml.slice(start + 9, tagEnd);
    const nameMatch = NAME_ATTR.exec(openTag);
    const key = (nameMatch?.[1] ?? nameMatch?.[2] ?? "").trim();
    const closeIdx = lower.indexOf("</metadata>", tagEnd + 1);
    if (closeIdx < 0) break;
    if (key) out.set(key, xml.slice(tagEnd + 1, closeIdx).trim());
    pos = closeIdx + 11;
  }
  return out;
}

function scalarString(v: unknown): string {
  let cur: unknown = v;
  while (Array.isArray(cur)) {
    if (!cur.length) return "";
    cur = cur[0];
  }
  if (cur === undefined || cur === null || typeof cur === "object") return "";
  return (oneLine(String(cur)) ?? "").slice(0, 200);
}

/** Parses and validates a Bambu Studio `.3mf` archive buffer. */
export function parseThreeMfBuffer(buf: Buffer, label = "Print profile"): ParsedThreeMf {
  if (buf.length > MAX_3MF_BYTES) {
    throw new InputError(`${label} is larger than MakerWorld's 200 MB limit for .3mf files.`);
  }
  const { entries, cdOffset } = parseZipDirectory(buf, label);
  const byLower = new Map<string, ZipEntry>();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, e);
  }

  let totalExtracted = 0;
  const extractCapped = (entry: ZipEntry, maxBytes: number): Buffer => {
    const remaining = MAX_TOTAL_EXTRACTED_BYTES - totalExtracted;
    if (remaining <= 0) {
      throw new InputError(
        `${label} exceeds the ${Math.round(MAX_TOTAL_EXTRACTED_BYTES / 1048576)} MB cumulative extraction limit.`,
      );
    }
    const data = extractEntry(buf, entry, cdOffset, Math.min(maxBytes, remaining), label);
    totalExtracted += data.length;
    return data;
  };

  const rootModel = byLower.get("3d/3dmodel.model");
  if (!rootModel) {
    throw new InputError(`${label} is missing 3D/3dmodel.model; export a project .3mf from Bambu Studio.`);
  }
  const rootXml = extractCapped(rootModel, MAX_XML_BYTES).toString("utf8");
  const metadata = readMetadataMap(rootXml);
  const application = metadata.get("Application") ?? "";
  if (!application.startsWith("BambuStudio")) {
    const shownApp = safeName(application || "unknown");
    throw new InputError(
      `${label} was not exported from Bambu Studio (Application="${shownApp}"). Slice and export as .3mf in Bambu Studio.`,
    );
  }

  const hasObjects = entries.some((e) => /^3D\/Objects\/.+\.model$/i.test(e.name));
  if (!hasObjects) {
    throw new InputError(
      `${label} contains no 3D/Objects/*.model geometry (G-code-only .3mf files are rejected by MakerWorld). Export a project .3mf with geometry from Bambu Studio.`,
    );
  }

  const settingsEntry = byLower.get("metadata/project_settings.config");
  if (!settingsEntry) {
    throw new InputError(`${label} is missing Metadata/project_settings.config.`);
  }
  const settingsRaw = extractCapped(settingsEntry, MAX_CONFIG_BYTES)
    .toString("utf8")
    .replace(/^\uFEFF/, "");
  let cfg: Record<string, unknown>;
  try {
    const parsed = JSON.parse(settingsRaw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    cfg = parsed as Record<string, unknown>;
  } catch {
    throw new InputError(`${label} has invalid JSON in Metadata/project_settings.config.`);
  }

  const printerModel = scalarString(cfg.printer_model);
  const variantNum = Number(scalarString(cfg.printer_variant));
  const printerVariant = Number.isFinite(variantNum) && variantNum > 0 ? variantNum : 0.4;
  const inherits = Array.isArray(cfg.inherits_group) ? cfg.inherits_group : [];
  const inherited = inherits.length ? scalarString(inherits.at(-1)) : "";
  const settingsId = inherited || scalarString(cfg.printer_settings_id);
  if (!settingsId && !printerModel) {
    throw new InputError(`${label} is missing printer settings in Metadata/project_settings.config.`);
  }

  const plateMap = new Map<number, { entry: ZipEntry; num: number; name: string }>();
  for (const e of entries) {
    const m = e.name.match(/^Metadata\/plate_(\d{1,6})\.png$/i);
    if (!m) continue;
    const num = Number(m[1]);
    if (!Number.isSafeInteger(num) || plateMap.has(num)) continue;
    plateMap.set(num, { entry: e, num, name: `plate_${num}.png` });
  }
  const plateEntries = [...plateMap.values()].sort((a, b) => a.num - b.num).slice(0, MAX_PLATES);

  const plateImages = plateEntries.map(({ entry, name }) => {
    const data = extractCapped(entry, MAX_PNG_BYTES);
    if (data.length < PNG_MAGIC.length || !data.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      throw new InputError(`${label} plate image "${safeName(entry.name)}" is not a valid PNG.`);
    }
    return { name, data };
  });

  return {
    application,
    printerModel,
    printerVariant,
    settingsId,
    layerHeight: scalarString(cfg.layer_height),
    wallLoops: scalarString(cfg.wall_loops),
    sparseInfillDensity: scalarString(cfg.sparse_infill_density),
    plateImages,
  };
}

/** Reads a local `.3mf` file after checking size bounds and parses it. */
export async function parseThreeMfFile(filePath: string, label = "Print profile"): Promise<ParsedThreeMf> {
  const info = await stat(filePath).catch(() => undefined);
  if (!info?.isFile())
    throw new InputError(`${label} "${safeName(filePath)}" is not a file on this computer.`);
  if (!info.size) throw new InputError(`${label} is empty.`);
  if (info.size > MAX_3MF_BYTES) {
    throw new InputError(`${label} is larger than MakerWorld's 200 MB limit for .3mf files.`);
  }
  const buf = await readFile(filePath);
  return parseThreeMfBuffer(buf, label);
}
