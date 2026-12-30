import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_3MF_BYTES, parseThreeMfBuffer, parseThreeMfFile } from "../../src/lib/threemf.js";
import { buildTestThreeMf, buildZip, PNG_1X1 } from "../fixtures/threemf.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-3mf-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parseThreeMfBuffer", () => {
  it("parses Bambu Studio metadata, settings, and numerically sorted plate thumbnails (deflate)", () => {
    const buf = buildTestThreeMf({ plates: [10, 2, 1], deflate: true });
    const parsed = parseThreeMfBuffer(buf);
    expect(parsed.application).toBe("BambuStudio-02.04.00.70");
    expect(parsed.printerModel).toBe("Bambu Lab X1 Carbon");
    expect(parsed.printerVariant).toBe(0.4);
    expect(parsed.settingsId).toBe("Bambu Lab X1 Carbon 0.4 nozzle");
    expect(parsed.layerHeight).toBe("0.2");
    expect(parsed.wallLoops).toBe("2");
    expect(parsed.sparseInfillDensity).toBe("15%");
    expect(parsed.plateImages.map((p) => p.name)).toEqual(["plate_1.png", "plate_2.png", "plate_10.png"]);
    expect(parsed.plateImages[0]!.data.equals(PNG_1X1)).toBe(true);
  });

  it("supports stored entries, single-quoted metadata, and fallback printer_settings_id", () => {
    const buf = buildZip([
      {
        name: "3D/3dmodel.model",
        data: "<model><metadata name='Application'>BambuStudio</metadata></model>",
      },
      { name: "3D/Objects/model.model", data: "<model/>" },
      {
        name: "Metadata/project_settings.config",
        data: JSON.stringify({
          printer_model: ["Bambu Lab A1"],
          printer_variant: "0.2",
          printer_settings_id: "Bambu Lab A1 0.2 nozzle",
          layer_height: 0.12,
        }),
      },
    ]);
    const parsed = parseThreeMfBuffer(buf);
    expect(parsed.printerModel).toBe("Bambu Lab A1");
    expect(parsed.printerVariant).toBe(0.2);
    expect(parsed.settingsId).toBe("Bambu Lab A1 0.2 nozzle");
    expect(parsed.layerHeight).toBe("0.12");
    expect(parsed.plateImages).toEqual([]);
  });

  it("rejects non-Bambu Studio exports", () => {
    const buf = buildTestThreeMf({ application: "PrusaSlicer-2.8" });
    expect(() => parseThreeMfBuffer(buf)).toThrow(/not exported from Bambu Studio/i);
  });

  it("rejects G-code-only .3mf files lacking 3D/Objects/*.model", () => {
    const buf = buildTestThreeMf({ includeGeometry: false });
    expect(() => parseThreeMfBuffer(buf)).toThrow(/no 3D\/Objects\/\*\.model geometry/i);
  });

  it("rejects missing or invalid project_settings.config or missing 3dmodel.model", () => {
    expect(() => parseThreeMfBuffer(buildTestThreeMf({ projectSettings: null }))).toThrow(
      /project_settings\.config/,
    );
    const badJson = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Application">BambuStudio</metadata></model>',
      },
      { name: "3D/Objects/a.model", data: "<model/>" },
      { name: "Metadata/project_settings.config", data: "{not json" },
    ]);
    expect(() => parseThreeMfBuffer(badJson)).toThrow(/invalid JSON/);

    const noRoot = buildZip([{ name: "3D/Objects/a.model", data: "<model/>" }]);
    expect(() => parseThreeMfBuffer(noRoot)).toThrow(/3D\/3dmodel\.model/);
  });

  it("rejects corrupted ZIPs, invalid PNGs, and unsupported compression methods", () => {
    expect(() => parseThreeMfBuffer(Buffer.from("not-a-zip"))).toThrow(/not a valid 3MF/i);
    const badPng = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Application">BambuStudio</metadata></model>',
      },
      { name: "3D/Objects/a.model", data: "<model/>" },
      {
        name: "Metadata/project_settings.config",
        data: JSON.stringify({ printer_model: "X1C", printer_settings_id: "X1C" }),
      },
      { name: "Metadata/plate_1.png", data: "NOT_A_PNG" },
    ]);
    expect(() => parseThreeMfBuffer(badPng)).toThrow(/not a valid PNG/);

    const methodBuf = Buffer.from(buildTestThreeMf({ deflate: false }));
    const cdOffset = methodBuf.readUInt32LE(methodBuf.length - 6);
    methodBuf.writeUInt16LE(99, cdOffset + 10);
    expect(() => parseThreeMfBuffer(methodBuf)).toThrow(/unsupported ZIP compression/i);
  });

  it("defends against ZIP bombs exceeding maxOutputLength and declared uncompressed limits", () => {
    const claimedHuge = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Application">BambuStudio</metadata></model>',
        declaredUncompressedSize: 20 * 1024 * 1024,
      },
    ]);
    expect(() => parseThreeMfBuffer(claimedHuge)).toThrow(/safety limit/);

    // Craft a real compressed 5 MB XML stream whose header under-reports uncompressed size.
    const xmlBomb = Buffer.from(
      `<model><metadata name="Application">BambuStudio</metadata>${"A".repeat(5 * 1024 * 1024)}</model>`,
    );
    const deflated = deflateRawSync(xmlBomb);
    const lfh = Buffer.alloc(30 + "3D/3dmodel.model".length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(deflated.length, 18);
    lfh.writeUInt32LE(100, 22);
    lfh.writeUInt16LE("3D/3dmodel.model".length, 26);
    Buffer.from("3D/3dmodel.model").copy(lfh, 30);

    const cdOffset = lfh.length + deflated.length;
    const cdh = Buffer.alloc(46 + "3D/3dmodel.model".length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(deflated.length, 20);
    cdh.writeUInt32LE(100, 24);
    cdh.writeUInt16LE("3D/3dmodel.model".length, 28);
    cdh.writeUInt32LE(0, 42);
    Buffer.from("3D/3dmodel.model").copy(cdh, 46);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdh.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);

    expect(() => parseThreeMfBuffer(Buffer.concat([lfh, deflated, cdh, eocd]))).toThrow(/safety limit/);
  });

  it("handles self-closing metadata tags, UTF-8 BOM config, and duplicate plate entries", () => {
    const buf = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Title"/><metadata name="Application">BambuStudio</metadata></model>',
      },
      { name: "3D/Objects/model.model", data: "<model/>" },
      {
        name: "Metadata/project_settings.config",
        data: `\uFEFF${JSON.stringify({
          printer_model: "Bambu Lab A1",
          printer_settings_id: "Bambu Lab A1 0.4 nozzle",
        })}`,
      },
      { name: "Metadata/plate_1.png", data: PNG_1X1 },
      { name: "Metadata/plate_1.png", data: PNG_1X1 },
    ]);
    const parsed = parseThreeMfBuffer(buf);
    expect(parsed.application).toBe("BambuStudio");
    expect(parsed.printerModel).toBe("Bambu Lab A1");
    expect(parsed.plateImages).toHaveLength(1);
  });

  it("rejects ZIP64 markers and encrypted entries", () => {
    const zip64 = Buffer.from(buildTestThreeMf());
    zip64.writeUInt16LE(0xffff, zip64.length - 12);
    expect(() => parseThreeMfBuffer(zip64)).toThrow(/ZIP64/i);

    const encrypted = Buffer.from(buildTestThreeMf());
    const cdOffset = encrypted.readUInt32LE(encrypted.length - 6);
    encrypted.writeUInt16LE(1, cdOffset + 8);
    expect(() => parseThreeMfBuffer(encrypted)).toThrow(/encrypted/i);
  });

  it("enforces the 64 MB cumulative extraction limit across plate PNGs", () => {
    const hugePng = Buffer.alloc(25 * 1024 * 1024);
    PNG_1X1.subarray(0, 8).copy(hugePng, 0);
    const buf = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Application">BambuStudio</metadata></model>',
      },
      { name: "3D/Objects/model.model", data: "<model/>" },
      {
        name: "Metadata/project_settings.config",
        data: JSON.stringify({ printer_model: "X1C", printer_settings_id: "X1C" }),
      },
      { name: "Metadata/plate_1.png", data: hugePng, deflate: true },
      { name: "Metadata/plate_2.png", data: hugePng, deflate: true },
      { name: "Metadata/plate_3.png", data: hugePng, deflate: true },
    ]);
    expect(() => parseThreeMfBuffer(buf)).toThrow(/safety limit|cumulative extraction limit/i);
  });

  it("handles Unicode expansion in XML metadata (Turkish İ) and deeply nested config arrays safely", () => {
    const nested = `${"[".repeat(20_000)}"Bambu Lab A1"${"]".repeat(20_000)}`;
    const buf = buildZip([
      {
        name: "3D/3dmodel.model",
        data: '<model><metadata name="Title">İstanbul İstanbul İstanbul</metadata><metadata name="Application">BambuStudio</metadata></model>',
      },
      { name: "3D/Objects/model.model", data: "<model/>" },
      {
        name: "Metadata/project_settings.config",
        data: `{"printer_model":${nested},"printer_settings_id":"Bambu Lab A1 0.4 nozzle"}`,
      },
    ]);
    const parsed = parseThreeMfBuffer(buf);
    expect(parsed.application).toBe("BambuStudio");
    expect(parsed.printerModel).toBe("Bambu Lab A1");
  });

  it("enforces the 200 MB size cap and validates file existence on parseThreeMfFile", async () => {
    expect(MAX_3MF_BYTES).toBe(200 * 1024 * 1024);
    const p = join(dir, "valid.3mf");
    writeFileSync(p, buildTestThreeMf());
    const parsed = await parseThreeMfFile(p);
    expect(parsed.printerModel).toBe("Bambu Lab X1 Carbon");

    const empty = join(dir, "empty.3mf");
    writeFileSync(empty, "");
    await expect(parseThreeMfFile(empty)).rejects.toThrow(/empty/);
    await expect(parseThreeMfFile(join(dir, "missing.3mf"))).rejects.toThrow(/not a file/);
  });
});
