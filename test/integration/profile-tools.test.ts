import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { MakerWorldClient, ResponseCache, Throttle } from "../../src/mw/client.js";
import { ACCOUNT_NOTE, BASE_INSTRUCTIONS, SERVER_NAME } from "../../src/server.js";
import { registerProfileTools } from "../../src/tools/profiles.js";
import { TOKEN } from "../fixtures/account.js";
import * as fx from "../fixtures/publish.js";
import { buildTestThreeMf, PNG_1X1 } from "../fixtures/threemf.js";
import {
  accountRoutes,
  connect,
  type FakeApi,
  fakeApi,
  json,
  profileRoutes,
  publicRoutes,
  v3DraftRoutes,
  writeRoutes,
} from "../helpers.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-profiles-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, data: Buffer | string): string {
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
}

async function connectFastSlice(api: FakeApi, slicePollMs = 5) {
  const config = loadConfig({ MW_CONFIG_DIR: "/nonexistent/makerworld-mcp-test", MW_DOWNLOAD_DIR: dir });
  const throttle = new Throttle({ minIntervalMs: 0, maxPerMinute: 200 });
  const cache = new ResponseCache();
  const handler = createMcpHandler((_ctx: McpRequestContext) => {
    const server = new McpServer(
      { name: SERVER_NAME, version: config.version },
      { instructions: `${BASE_INSTRUCTIONS}\n\n${ACCOUNT_NOTE}` },
    );
    const client = new MakerWorldClient({
      token: TOKEN,
      baseUrl: config.baseUrl,
      fetch: api.fetch,
      throttle,
      cache,
    });
    registerProfileTools({ server, config, client: () => client }, { slicePollMs });
    return server;
  });
  const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(transport);
  return {
    async call(args: Record<string, unknown>) {
      const res = await client.callTool({ name: "manage_print_profile", arguments: args });
      const text = (res.content as { type: string; text?: string }[])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      return { ...res, text };
    },
    async close() {
      await client.close();
      await handler.close();
    },
  };
}

describe("manage_print_profile", () => {
  it("asks to log in when no token is configured", async () => {
    const s = await connect(fakeApi([]));
    try {
      const res = await s.call("manage_print_profile", {
        action: "set_authors_choice",
        profile_id: 109644,
        recommended: true,
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("login");
    } finally {
      await s.close();
    }
  });

  it("adds a profile to own model via editDesign, runs slice normalizers, and uploads fallback plate PNG", async () => {
    const { state: v3State, route: v3Route } = v3DraftRoutes(fx.ownV3DraftInfo);
    const { route: profRoute } = profileRoutes();
    const api = fakeApi([v3Route, profRoute, ...accountRoutes, ...publicRoutes]);
    const s = await connect(api, { token: TOKEN, env: { MW_DOWNLOAD_DIR: dir } });
    try {
      const res = await s.call("manage_print_profile", {
        action: "add",
        design_id: fx.OWN_DESIGN_ID,
        file: file("strong-wall.3mf", buildTestThreeMf()),
      });
      expect(res.isError).toBeFalsy();
      expect(res.structured?.draft_id).toBe(fx.OWN_V3_DRAFT_ID);
      expect(res.structured?.submitted).toBe(false);
      expect(res.text).toContain('publish_model (action: "submit"');

      const ext = v3State.v3.draftExtInfo as {
        modelAssets: { modelFiles: Record<string, unknown>[] };
        modelInstanceList: Record<string, unknown>[];
      };
      expect(ext.modelInstanceList).toHaveLength(2);
      expect(ext.modelAssets.modelFiles).toHaveLength(2);

      const added = ext.modelInstanceList[1] as {
        modelInfo: {
          f3mf: { name: string; url: string; size: number };
          plates: {
            name: string;
            weight: number;
            skipped_objects: unknown[];
            warning: unknown[];
            label_object_enabled: boolean;
            filaments: { usedM: string; usedG: string }[];
          }[];
          auxiliaryPictures: { url?: string }[];
          auxiliaryBom: unknown[];
          hasFilamentMixed: boolean;
        };
        instanceBaseInfo: { instanceName: string; auxiliaryPictures: { name: string; url: string }[] };
      };
      expect(added.modelInfo.f3mf.url).toMatch(/^https:\/\/makerworld\.bblmw\.com\/.+\.3mf$/);
      expect(added.modelInfo.plates[0]!.name).toBe("Plate 1");
      expect(added.modelInfo.plates[0]!.weight).toBe(6);
      expect(added.modelInfo.plates[0]!.skipped_objects).toEqual([]);
      expect(added.modelInfo.plates[0]!.warning).toEqual([]);
      expect(added.modelInfo.plates[0]!.label_object_enabled).toBe(false);
      expect(added.modelInfo.plates[0]!.filaments[0]!.usedM).toBe("1.94");
      expect(added.modelInfo.hasFilamentMixed).toBe(false);
      expect(added.modelInfo.auxiliaryPictures).toHaveLength(1);
      expect(added.modelInfo.auxiliaryPictures[0]!.url).toContain("aux.png");
      expect(added.modelInfo.auxiliaryBom).toEqual([]);
      expect(added.instanceBaseInfo.instanceName).toBe("strong-wall");
      expect(added.instanceBaseInfo.auxiliaryPictures[0]!.name).toBe("plate_1.png");
      expect(v3State.uploads.some((u) => u.contentType === "image/png")).toBe(true);

      // Verify exact query request wire contract (requestList, not bizKeyList)
      const qCall = api.calls.find((c) => c.path === "/design-service/batch/my/model/query");
      const qBody = JSON.parse(qCall!.body) as { modelId: string; requestList: { bizKey: string }[] };
      expect(qBody.requestList[0]!.bizKey).toBe(
        added.modelInfo ? (ext.modelAssets.modelFiles[1] as { f3MfId: string }).f3MfId : "",
      );
    } finally {
      await s.close();
    }
  });

  it("gates add with submit: true behind confirmation and submits on user_confirmed", async () => {
    const { route: v3Route } = v3DraftRoutes(fx.ownV3DraftInfo);
    const { route: profRoute } = profileRoutes();
    const api = fakeApi([v3Route, profRoute, ...accountRoutes, ...publicRoutes]);
    const s = await connect(api, { token: TOKEN, env: { MW_DOWNLOAD_DIR: dir } });
    try {
      const mf = file("sub.3mf", buildTestThreeMf());
      const ask = await s.call("manage_print_profile", {
        action: "add",
        design_id: fx.OWN_DESIGN_ID,
        file: mf,
        submit: true,
      });
      expect(ask.isError).toBe(true);
      expect(ask.text).toContain("user_confirmed: true");
      expect(api.calls.some((c) => c.path.includes("/submit"))).toBe(false);

      const ok = await s.call("manage_print_profile", {
        action: "add",
        design_id: fx.OWN_DESIGN_ID,
        file: mf,
        submit: true,
        user_confirmed: true,
      });
      expect(ok.isError).toBeFalsy();
      expect(ok.structured?.submitted).toBe(true);
      expect(api.calls.some((c) => c.path === `/design-service/my/draft/${fx.OWN_V3_DRAFT_ID}/submit`)).toBe(
        true,
      );
    } finally {
      await s.close();
    }
  });

  it("adds a community profile to a third-party model (originDesignId) and supports submit via publish_model", async () => {
    const { state, route: profRoute } = profileRoutes();
    const { route: v3Route } = v3DraftRoutes(fx.v3DraftInfo);
    const api = fakeApi([
      profRoute,
      v3Route,
      ({ method, path }) => {
        if (method === "GET" && path === `/design-service/my/draft/detail/${fx.NEW_INSTANCE_DRAFT_ID}`) {
          return json({
            draftInfo: {
              draftId: fx.NEW_INSTANCE_DRAFT_ID,
              designId: fx.PUBLISHED_DESIGN_ID,
              modelId: fx.GENERATED_MODEL_ID,
              draftExtInfo: state.v3NewInstance?.draftExtInfo,
            },
          });
        }
        return undefined;
      },
      ...accountRoutes,
      ...publicRoutes,
    ]);
    const s = await connect(api, { token: TOKEN, env: { MW_DOWNLOAD_DIR: dir } });
    try {
      const res = await s.call("manage_print_profile", {
        action: "add",
        design_id: fx.PUBLISHED_DESIGN_ID,
        file: file("comm.3mf", buildTestThreeMf({ plates: [] })),
        title: "0.16mm Fine",
        pictures: [file("extra.png", PNG_1X1)],
      });
      expect(res.isError).toBeFalsy();
      expect(res.text).toContain("written by MakerWorld users");
      expect(res.structured?.draft_id).toBe(fx.NEW_INSTANCE_DRAFT_ID);
      expect(state.v3NewInstance?.draftType).toBe("newInstance");
      expect(state.v3NewInstance?.originDesignId).toBe(fx.PUBLISHED_DESIGN_ID);
      expect(state.v3NewInstance?.designId).toBeUndefined();

      // Submitting that newInstance draft via publish_model does not demand full-model photos/cover.
      const sub = await s.call("publish_model", {
        action: "submit",
        draft_id: fx.NEW_INSTANCE_DRAFT_ID,
        design_id: fx.PUBLISHED_DESIGN_ID,
        user_confirmed: true,
      });
      expect(sub.isError, sub.text).toBeFalsy();
      expect(sub.structured?.submitted).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("updates metadata & replacement .3mf (preserving existing BOMs) and handles third-party editInstance", async () => {
    const seededOwn = structuredClone(fx.ownV3DraftInfo) as Record<string, unknown>;
    const seededExt = seededOwn.draftExtInfo as {
      modelInstanceList: { instanceBaseInfo: Record<string, unknown> }[];
    };
    seededExt.modelInstanceList[0]!.instanceBaseInfo.bomsNeeded = true;
    seededExt.modelInstanceList[0]!.instanceBaseInfo.boms = [{ name: "M3x8 screw", count: 4 }];

    const { state: v3State, route: v3Route } = v3DraftRoutes(seededOwn);
    const { state: profState, route: profRoute } = profileRoutes();
    const api = fakeApi([profRoute, v3Route, ...accountRoutes, ...publicRoutes]);
    const s = await connect(api, { token: TOKEN, env: { MW_DOWNLOAD_DIR: dir } });
    try {
      const ownMeta = await s.call("manage_print_profile", {
        action: "update",
        design_id: fx.OWN_DESIGN_ID,
        profile_id: 109644,
        title: "0.2mm Updated",
        description: "Stronger infill",
        pictures: [file("p2.png", PNG_1X1)],
        replace_pictures: true,
        visibility: "private",
        submit: true,
        user_confirmed: true,
      });
      expect(ownMeta.isError).toBeFalsy();
      expect(ownMeta.structured?.submitted).toBe(true);

      const thirdParty3mf = await s.call("manage_print_profile", {
        action: "update",
        design_id: fx.PUBLISHED_DESIGN_ID,
        profile_id: 109644,
        file: file("reupload.3mf", buildTestThreeMf({ plates: [] })),
      });
      expect(thirdParty3mf.isError).toBeFalsy();
      expect(thirdParty3mf.structured?.draft_id).toBe(9494);
      const thirdExt = profState.v3EditInstance.draftExtInfo as {
        modelAssets: { modelFiles: { instanceId?: number; name: string }[] };
      };
      expect(thirdExt.modelAssets.modelFiles[0]!.instanceId).toBe(109644);
      expect(thirdExt.modelAssets.modelFiles[0]!.name).toBe("reupload.3mf");

      // Own-model .3mf replacement preserves existing BOM fields
      const own3mf = await s.call("manage_print_profile", {
        action: "update",
        design_id: fx.OWN_DESIGN_ID,
        profile_id: 109644,
        file: file("own-reupload.3mf", buildTestThreeMf()),
      });
      expect(own3mf.isError).toBeFalsy();
      const updatedOwnInst = (
        v3State.v3.draftExtInfo as {
          modelInstanceList: { instanceBaseInfo: { bomsNeeded?: boolean; boms?: unknown[] } }[];
        }
      ).modelInstanceList[0]!;
      expect(updatedOwnInst.instanceBaseInfo.bomsNeeded).toBe(true);
      expect(updatedOwnInst.instanceBaseInfo.boms).toHaveLength(1);

      const missing = await s.call("manage_print_profile", {
        action: "update",
        design_id: fx.OWN_DESIGN_ID,
        profile_id: 999999,
        title: "Nope",
      });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain("not found");
    } finally {
      await s.close();
    }
  });

  it("handles delete (own + third_party), set_visibility, set_authors_choice, reorder, and declined confirmations", async () => {
    const { route: profRoute } = profileRoutes();
    const api = fakeApi([profRoute, ...accountRoutes, writeRoutes, ...publicRoutes]);
    const sAccept = await connect(api, {
      token: TOKEN,
      env: { MW_DOWNLOAD_DIR: dir },
      elicit: () => ({ action: "accept", content: { confirm: true } }),
    });
    try {
      const ac = await sAccept.call("manage_print_profile", {
        action: "set_authors_choice",
        profile_id: 109644,
        recommended: true,
      });
      expect(ac.isError).toBeFalsy();

      const vis = await sAccept.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 109644,
        visibility: "private",
      });
      expect(vis.isError).toBeFalsy();
      expect(api.calls.some((c) => c.path === "/design-service/my/instance/109644/offline")).toBe(true);

      const delOwn = await sAccept.call("manage_print_profile", { action: "delete", profile_id: 109644 });
      expect(delOwn.isError).toBeFalsy();
      expect(
        api.calls.some((c) => c.method === "DELETE" && c.path === "/design-service/my/instance/109644"),
      ).toBe(true);

      const delThird = await sAccept.call("manage_print_profile", {
        action: "delete",
        profile_id: 222,
        third_party: true,
      });
      expect(delThird.isError).toBeFalsy();
      expect(api.calls.some((c) => c.path === "/design-service/my/instance/222/offlineByAuthor")).toBe(true);

      const reo = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: fx.OWN_DESIGN_ID,
        profile_ids: [109644, 109645],
      });
      expect(reo.isError).toBeFalsy();

      const dup = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: fx.OWN_DESIGN_ID,
        profile_ids: [109644, 109644],
      });
      expect(dup.isError).toBe(true);
      expect(dup.text).toContain("duplicate");
    } finally {
      await sAccept.close();
    }

    // Declined confirmations make zero mutations
    const callsBefore = api.calls.length;
    const sDecline = await connect(api, {
      token: TOKEN,
      env: { MW_DOWNLOAD_DIR: dir },
      elicit: () => ({ action: "decline" }),
    });
    try {
      const decDel = await sDecline.call("manage_print_profile", { action: "delete", profile_id: 109644 });
      expect(decDel.isError).toBe(true);
      const decVis = await sDecline.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 109644,
        visibility: "private",
      });
      expect(decVis.isError).toBe(true);
      expect(api.calls.length).toBe(callsBefore);
    } finally {
      await sDecline.close();
    }
  });

  it("handles slice polling (pending -> success with modelId:bizKey prefix), fail errorMsg, rate limit 99, timeout, and validation guards", async () => {
    const { route: v3Route } = v3DraftRoutes(fx.ownV3DraftInfo);
    const mf = file("poll.3mf", buildTestThreeMf());

    // pending -> success with `${modelId}:${bizKey}` prefixed response
    const { route: pollProf } = profileRoutes({
      sliceQueryResponses: [
        { errCode: 0, modelSliceEntityList: [{ status: "running" }] },
        (bizKey: string, modelId?: string) => ({
          errCode: 0,
          modelSliceEntityList: [
            {
              bizKey: `${modelId}:${bizKey}`,
              status: "success",
              profileId: 88,
              sliceResult: fx.sliceResultJson,
            },
          ],
        }),
      ],
    });
    const sPoll = await connectFastSlice(fakeApi([v3Route, pollProf, ...accountRoutes, ...publicRoutes]));
    try {
      const res = await sPoll.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: mf });
      expect(res.isError).toBeFalsy();
    } finally {
      await sPoll.close();
    }

    // timeout after MAX_SLICE_POLLS (18) polls -> 504
    const { route: timeoutProf } = profileRoutes({
      sliceQueryResponses: Array.from({ length: 18 }, () => ({
        errCode: 0,
        modelSliceEntityList: [{ status: "running" }],
      })),
    });
    const sTimeout = await connectFastSlice(
      fakeApi([v3Route, timeoutProf, ...accountRoutes, ...publicRoutes]),
      1,
    );
    try {
      const res = await sTimeout.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: mf });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("Timed out waiting");
    } finally {
      await sTimeout.close();
    }

    // errCode 99 rate-limit
    const { route: rate99 } = profileRoutes({ sliceStart: { errCode: 99 } });
    const sRate = await connectFastSlice(fakeApi([v3Route, rate99, ...accountRoutes, ...publicRoutes]));
    try {
      const res = await sRate.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: mf });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("errCode 99");
    } finally {
      await sRate.close();
    }

    // status: "fail" with errorMsg
    const { route: failRoute } = profileRoutes({
      sliceQueryResponses: [
        { errCode: 0, modelSliceEntityList: [{ status: "fail", errorMsg: "Unsupported printer" }] },
      ],
    });
    const sFail = await connectFastSlice(fakeApi([v3Route, failRoute, ...accountRoutes, ...publicRoutes]));
    try {
      const res = await sFail.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: mf });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("Unsupported printer");

      // replace_pictures without pictures
      const badReplace = await sFail.call({
        action: "update",
        design_id: fx.OWN_DESIGN_ID,
        profile_id: 109644,
        replace_pictures: true,
      });
      expect(badReplace.isError).toBe(true);
      expect(badReplace.text).toContain("replace_pictures");

      // Outside MW_UPLOAD_DIR + non-.3mf rejection
      const stl = file("part.stl", "solid");
      const not3mf = await sFail.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: stl });
      expect(not3mf.isError).toBe(true);
      expect(not3mf.text).toContain("Bambu Studio .3mf");

      const outDir = mkdtempSync(join(tmpdir(), "mw-prof-out-"));
      try {
        const outsidePath = join(outDir, "outside.3mf");
        writeFileSync(outsidePath, "bytes");
        const outside = await sFail.call({
          action: "add",
          design_id: fx.OWN_DESIGN_ID,
          file: outsidePath,
        });
        expect(outside.isError).toBe(true);
        expect(outside.text).toContain("outside the folders");
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    } finally {
      await sFail.close();
    }

    // MAX_PROFILES (20) limit & fail-closed draft binding
    const fullDraft = structuredClone(fx.ownV3DraftInfo) as Record<string, unknown>;
    const fullExt = fullDraft.draftExtInfo as { modelInstanceList: unknown[] };
    fullExt.modelInstanceList = Array.from({ length: 20 }, () => fullExt.modelInstanceList[0]);
    const { route: fullV3Route } = v3DraftRoutes(fullDraft);
    const sFull = await connectFastSlice(fakeApi([fullV3Route, pollProf, ...accountRoutes, ...publicRoutes]));
    try {
      const res = await sFull.call({ action: "add", design_id: fx.OWN_DESIGN_ID, file: mf });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("20 print profiles");
    } finally {
      await sFull.close();
    }
  });
});
