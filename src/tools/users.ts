/** People and their public things: profiles, published models, collections. */
import * as z from "zod/v4";
import { fold } from "../lib/text.js";
import type { MakerWorldClient } from "../mw/client.js";
import { collectionSummary, dialogTitle, modelSummary, userDetail } from "../mw/mappers.js";
import { collectionLine, modelLine, userText } from "./format.js";
import { toolInput } from "./input.js";
import {
  InputError,
  limitArg,
  listResult,
  offsetArg,
  READ,
  safe,
  type ToolEnv,
  text,
  UNTRUSTED,
  userRef,
} from "./util.js";

/**
 * A uid from a number, `@handle`, a bare handle or a profile URL. Handles are looked up with the
 * user search, because the API addresses users by uid only. Reads also accept a user whose display
 * name matches; `strict` (for changes such as following) accepts the exact handle only.
 */
export async function resolveUid(
  c: MakerWorldClient,
  ref: number | string,
  signal?: AbortSignal,
  opts: { strict?: boolean } = {},
): Promise<number> {
  const s = String(ref).trim();
  if (typeof ref === "number" || /^\d+$/.test(s)) {
    const uid = Number(s);
    if (!Number.isSafeInteger(uid) || uid <= 0)
      throw new InputError(`"${s.slice(0, 80)}" is not a user id. Pass a uid, '@handle' or a profile URL.`);
    return uid;
  }
  const handle = (s.match(/\/@([^/?#]+)/)?.[1] ?? s.replace(/^@/, "")).trim();
  if (!handle || /[\s/]/.test(handle))
    throw new InputError(
      `"${s.slice(0, 80)}" is not a user id, handle or profile URL. Pass a uid, '@handle' or https://makerworld.com/en/@handle.`,
    );
  const res = await c.searchUsers(handle, { limit: 20 }, signal);
  const hits = res.hits ?? [];
  const hit =
    hits.find((u) => u.handle?.toLowerCase() === handle.toLowerCase()) ??
    (opts.strict ? undefined : hits.find((u) => fold(u.name ?? "") === fold(handle)));
  if (!hit?.uid) {
    const near = hits
      .slice(0, 5)
      .map((u) => `@${dialogTitle(u.handle ?? u.name, "?", 40)} (uid ${u.uid})`)
      .join(", ");
    throw new InputError(
      `No user with the handle "@${dialogTitle(handle, "?", 80)}".${near ? ` Similar ${UNTRUSTED}: ${near}.` : ""} search_users finds users by name.`,
    );
  }
  return hit.uid;
}

/** `…/collections/715374-slug`, `715374-slug` or a plain id. */
function parseCollectionId(ref: number | string): number {
  if (typeof ref === "number") return ref;
  const s = ref.trim();
  const m = /^\d+$/.test(s) ? s : (s.match(/\/collections\/(\d+)/)?.[1] ?? s.match(/^(\d+)-[\w-]+$/)?.[1]);
  const id = m ? Number(m) : Number.NaN;
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new InputError(`"${s.slice(0, 80)}" is not a collection id or collection URL.`);
  return id;
}

export function registerUserTools(env: ToolEnv) {
  const { server } = env;

  server.registerTool(
    "get_user",
    {
      title: "Get user",
      description:
        "MakerWorld: a user's public profile with bio, links, follower and model counts, received downloads, prints, likes and boosts, and pinned models.",
      inputSchema: toolInput(z.object({ user: userRef })),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const c = env.client();
      const uid = await resolveUid(c, a.user, ctx.mcpReq.signal);
      const user = userDetail(await c.userProfile(uid, ctx.mcpReq.signal));
      return text(userText(user), { structuredContent: { user } });
    }),
  );

  server.registerTool(
    "list_user_models",
    {
      title: "List a user's models",
      description: "MakerWorld: the models a user has published, newest first.",
      inputSchema: toolInput(z.object({ user: userRef, limit: limitArg(50, 10), offset: offsetArg })),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const c = env.client();
      const uid = await resolveUid(c, a.user, ctx.mcpReq.signal);
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const res = await c.publishedDesigns(uid, { limit, offset }, ctx.mcpReq.signal);
      const hits = res.hits ?? [];
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "models",
        items: hits.map(modelSummary),
        key: "models",
        line: modelLine,
        extra: { user: { uid } },
      });
    }),
  );

  server.registerTool(
    "get_collection",
    {
      title: "Get collection",
      description:
        "MakerWorld: the models in a public collection (pass collection), or the public collections of a user (pass user).",
      inputSchema: toolInput(
        z.object({
          collection: z
            .union([z.number().int().positive(), z.string().min(1).max(300)])
            .optional()
            .describe("Collection id or URL."),
          user: userRef.optional(),
          limit: limitArg(50, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const c = env.client();
      const signal = ctx.mcpReq.signal;
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      if (a.collection !== undefined) {
        const id = parseCollectionId(a.collection);
        const res = await c.collectionDesigns(id, { limit, offset }, signal);
        const hits = res.hits ?? [];
        return listResult({
          page: { total: res.total, offset, limit, raw: hits.length },
          noun: "models",
          items: hits.map(modelSummary),
          key: "models",
          line: modelLine,
          prefix: `Collection ${id}: `,
          extra: { collection_id: id },
        });
      }
      if (a.user === undefined) throw new InputError("Pass collection (id or URL) or user.");
      const uid = await resolveUid(c, a.user, signal);
      const res = await c.userCollections(uid, { limit, offset }, signal);
      const hits = res.hits ?? [];
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "collections",
        items: hits.map(collectionSummary),
        key: "collections",
        line: collectionLine,
      });
    }),
  );
}
