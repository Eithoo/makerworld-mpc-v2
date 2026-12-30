import { deflateRawSync } from "node:zlib";

/** Minimal valid 1x1 transparent RGBA PNG. */
export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export interface ZipEntryInput {
  name: string;
  data: Buffer | string;
  deflate?: boolean;
  /** Override uncompressed size stored in the Central Directory (for zip-bomb header tests). */
  declaredUncompressedSize?: number;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Builds a standard PKZIP archive buffer for pure-Node `.3mf` unit and integration tests. */
export function buildZip(entries: ZipEntryInput[]): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const raw = typeof e.data === "string" ? Buffer.from(e.data, "utf8") : e.data;
    const method = e.deflate ? 8 : 0;
    const comp = e.deflate ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(e.declaredUncompressedSize ?? raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localChunks.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(e.declaredUncompressedSize ?? raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    cdChunks.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

export function buildTestThreeMf(
  opts: {
    application?: string;
    includeGeometry?: boolean;
    projectSettings?: Record<string, unknown> | null;
    plates?: number[];
    deflate?: boolean;
  } = {},
): Buffer {
  const entries: ZipEntryInput[] = [];
  const app = opts.application ?? "BambuStudio-02.04.00.70";
  entries.push({
    name: "3D/3dmodel.model",
    data: `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter"><metadata name="Application">${app}</metadata></model>`,
    deflate: opts.deflate,
  });
  if (opts.includeGeometry ?? true) {
    entries.push({
      name: "3D/Objects/part_1.model",
      data: `<model><resources><object id="1"/></resources></model>`,
      deflate: opts.deflate,
    });
  }
  if (opts.projectSettings !== null) {
    entries.push({
      name: "Metadata/project_settings.config",
      data: JSON.stringify(
        opts.projectSettings ?? {
          printer_model: "Bambu Lab X1 Carbon",
          printer_variant: "0.4",
          inherits_group: ["0.20mm Standard @BBL X1C", "Bambu Lab X1 Carbon 0.4 nozzle"],
          printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle",
          layer_height: "0.2",
          wall_loops: "2",
          sparse_infill_density: "15%",
        },
      ),
      deflate: opts.deflate,
    });
  }
  for (const n of opts.plates ?? [1]) {
    entries.push({
      name: `Metadata/plate_${n}.png`,
      data: PNG_1X1,
      deflate: false,
    });
  }
  return buildZip(entries);
}
