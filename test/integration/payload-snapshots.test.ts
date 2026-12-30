/**
 * Payload snapshots: known-good calls of the tools that change something on MakerWorld run through
 * the real server against the fake API, and the requests they send (method, path, query, body,
 * whether the token went along) are pinned in `__snapshots__/payload-snapshots.test.ts.snap`.
 *
 * The request forms were read from the website's code and checked live on 2 December 2026
 * (docs/development.md → "The MakerWorld API"). A change that is meant to leave them alone must
 * leave the snapshot untouched; a change on purpose updates it with
 * `npx vitest run test/integration/payload-snapshots.test.ts -u` and says why in the CHANGELOG.
 *
 * Normalised: the generated upload names (`yyyy-MM-dd_<random>.<ext>`), the `unikey` (a random
 * UUID) and upload time (`modelUpdateTime`) of model files added during the call, and the token.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOKEN } from "../fixtures/account.js";
import * as fx from "../fixtures/publish.js";
import { buildTestThreeMf } from "../fixtures/threemf.js";
import {
  accountRoutes,
  connect,
  draftRoutes,
  fakeApi,
  profileRoutes,
  publicRoutes,
  v3DraftRoutes,
  writeRoutes,
} from "../helpers.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "mw-payload-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A file in the temporary folder; returns its absolute path. */
function file(name: string, body: Buffer | string = "bytes"): string {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

type Args = Record<string, unknown> | (() => Record<string, unknown>);

/** The corpus: one known-good call per line, each in a fresh session. */
const CORPUS: [name: string, tool: string, args: Args][] = [
  ["like", "like_model", { model: 40146 }],
  ["unlike", "like_model", { model: 40146, liked: false }],
  ["follow", "follow_user", { user: 1001 }],
  ["unfollow", "follow_user", { user: 1001, follow: false }],
  ["save to default collection", "save_to_collection", { model: 40146 }],
  ["remove from collection", "save_to_collection", { model: 40146, collection_id: 501, remove: true }],
  ["create collection", "manage_collection", { action: "create", title: "Jigs", private: true }],
  ["update collection", "manage_collection", { action: "update", collection_id: 501, title: "Shop" }],
  ["delete collection", "manage_collection", { action: "delete", collection_id: 501, user_confirmed: true }],
  ["comment", "post_comment", { model: 40146, text: "Great boat!", user_confirmed: true }],
  ["reply", "post_comment", { model: 40146, text: "Thanks", reply_to: 7002, user_confirmed: true }],
  [
    "rate a profile",
    "rate_print_profile",
    { profile_id: 109644, stars: 5, text: "Flawless.", user_confirmed: true },
  ],
  ["change a rating", "rate_print_profile", { rating_id: 9002, stars: 4, user_confirmed: true }],
  ["delete a rating", "delete_comment", { rating_id: 9002, user_confirmed: true }],
  [
    "create a draft",
    "publish_model",
    () => ({
      action: "create_draft",
      title: "Key Tag",
      description: "A small key tag.\n\nPrint it in PLA.",
      category_id: 903,
      tags: ["keychain"],
      license: "BY",
      files: [file("key-tag.3mf")],
      cover: file("cover.jpg"),
      photos: [file("print-1.jpg"), file("print-2.jpg"), file("print-3.jpg")],
      renders: [file("render.png")],
    }),
  ],
  ["update a draft", "publish_model", { action: "update_draft", draft_id: fx.DRAFT_ID, title: "Key Tag v2" }],
  ["submit a draft", "publish_model", { action: "submit", draft_id: fx.DRAFT_ID, user_confirmed: true }],
  [
    "delete a draft",
    "publish_model",
    { action: "delete_draft", draft_id: fx.DRAFT_ID, user_confirmed: true },
  ],
  [
    "edit published model",
    "publish_model",
    () => ({
      action: "edit_published",
      design_id: fx.PUBLISHED_DESIGN_ID,
      title: "Key Tag Revised",
      tags: ["updated"],
      visibility: "private",
      files: [file("extra.step")],
      cover: file("new-cover.jpg"),
      photos: [file("new-photo.jpg")],
      renders: [file("new-render.png")],
    }),
  ],
  [
    "submit published edit",
    "publish_model",
    { action: "submit", draft_id: fx.V3_DRAFT_ID, design_id: fx.PUBLISHED_DESIGN_ID, user_confirmed: true },
  ],
  [
    "withdraw draft",
    "publish_model",
    { action: "withdraw_draft", draft_id: fx.V3_DRAFT_ID, design_id: fx.PUBLISHED_DESIGN_ID },
  ],
  [
    "delete published edit",
    "publish_model",
    {
      action: "delete_draft",
      draft_id: fx.V3_DRAFT_ID,
      design_id: fx.PUBLISHED_DESIGN_ID,
      user_confirmed: true,
    },
  ],
  [
    "add print profile",
    "manage_print_profile",
    () => ({
      action: "add",
      design_id: fx.OWN_DESIGN_ID,
      file: file("snap-profile.3mf", buildTestThreeMf()),
      title: "0.2mm Snap",
    }),
  ],
  [
    "update print profile",
    "manage_print_profile",
    {
      action: "update",
      design_id: fx.OWN_DESIGN_ID,
      profile_id: 109644,
      title: "0.2mm Updated",
      description: "Stronger infill",
    },
  ],
  [
    "delete print profile",
    "manage_print_profile",
    { action: "delete", design_id: fx.OWN_DESIGN_ID, profile_id: 109644, user_confirmed: true },
  ],
  [
    "set profile visibility",
    "manage_print_profile",
    {
      action: "set_visibility",
      design_id: fx.OWN_DESIGN_ID,
      profile_id: 109644,
      visibility: "private",
      user_confirmed: true,
    },
  ],
  [
    "set authors choice",
    "manage_print_profile",
    { action: "set_authors_choice", design_id: fx.OWN_DESIGN_ID, profile_id: 109644, recommended: true },
  ],
  [
    "reorder print profiles",
    "manage_print_profile",
    { action: "reorder", design_id: fx.OWN_DESIGN_ID, profile_ids: [109645, 109644] },
  ],
];

const UPLOAD_NAME = /\d{4}-\d\d-\d\d_[0-9a-f]+(\.[a-z0-9]+)/g;
const normalise = (text: string) => text.replace(UPLOAD_NAME, "<date>_<random>$1");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A request body as JSON; values generated during the call (from `since` on) become placeholders. */
function parseBody(body: string, since: number): unknown {
  if (!body) return undefined;
  try {
    return JSON.parse(normalise(body), (key, value) => {
      if (
        (key === "unikey" || key === "bizKey" || key === "f3MfId") &&
        typeof value === "string" &&
        UUID.test(value)
      )
        return "<uuid>";
      if (key === "modelUpdateTime" && typeof value === "string" && Date.parse(value) >= since)
        return "<now>";
      return value;
    });
  } catch {
    return normalise(body);
  }
}

describe("payload snapshots of the changing tools", () => {
  for (const [name, tool, args] of CORPUS) {
    it(name, async () => {
      // A complete draft, so submitting has all it needs.
      const { route } = draftRoutes(fx.completeDraft);
      const { route: v3Route } = v3DraftRoutes(
        tool === "manage_print_profile" ? fx.ownV3DraftInfo : fx.v3DraftInfo,
      );
      const { route: profRoute } = profileRoutes();
      const api = fakeApi([v3Route, profRoute, route, ...accountRoutes, writeRoutes, ...publicRoutes]);
      const since = Date.now() - 1000;
      // The test files are in `dir`: the download folder, and so the upload folder.
      const s = await connect(api, { token: TOKEN, env: { MW_DOWNLOAD_DIR: dir } });
      try {
        const res = await s.call(tool, typeof args === "function" ? args() : args);
        expect(res.isError, res.text).toBeFalsy();
      } finally {
        await s.close();
      }
      const requests = api.calls.map((c) => ({
        request: normalise(
          `${c.method} ${c.path}${[...c.query].length ? `?${new URLSearchParams([...c.query].sort()).toString()}` : ""}`,
        ),
        auth: c.auth === `Bearer ${TOKEN}` ? "token" : c.auth === null ? "none" : "other",
        ...(c.body ? { body: parseBody(c.body, since) } : {}),
      }));
      expect(requests).toMatchSnapshot();
    });
  }
});
