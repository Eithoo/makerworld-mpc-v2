/**
 * The account's own library: likes, collections, followed creators.
 *
 * These changes are easy to undo (each tool has its opposite), so they run without a confirmation;
 * deleting a collection is the exception.
 */
import * as z from "zod/v4";
import type { MakerWorldClient } from "../mw/client.js";
import { collectionUrl, dialogTitle, modelUrl } from "../mw/mappers.js";
import type { MyCollection } from "../mw/types.js";
import { requireAccount } from "./account.js";
import { toolInput } from "./input.js";
import { resolveUid } from "./users.js";
import {
  bullet,
  confirmAction,
  declinedText,
  InputError,
  modelRef,
  notConfirmed,
  PUBLIC_WRITE,
  parseModelId,
  safe,
  type ToolEnv,
  text,
  userConfirmed,
  userRef,
  WRITE,
} from "./util.js";

const collectionId = z.number().int().positive();

/** Collections of the account read in one request. */
const COLLECTION_LOOKUP = 100;

interface OwnCollections {
  /** The default collection first, marked as such. */
  list: MyCollection[];
  /** Every collection of the account is in `list`. */
  complete: boolean;
}

async function ownCollections(c: MakerWorldClient, signal?: AbortSignal): Promise<OwnCollections> {
  const mine = await c.myCollections({ limit: COLLECTION_LOOKUP }, signal);
  const all = mine.hits ?? [];
  const hits = all.filter((x) => x.id !== mine.default?.id);
  return {
    list: [...(mine.default ? [{ ...mine.default, isDefault: true }] : []), ...hits],
    complete: all.length < COLLECTION_LOOKUP && (mine.total === undefined || all.length >= mine.total),
  };
}

function findCollection({ list: all, complete }: OwnCollections, id: number): MyCollection & { id: number } {
  const hit = all.find((x) => x.id === id);
  if (hit?.id) return hit as MyCollection & { id: number };
  if (!complete)
    throw new InputError(
      `Collection ${id} is not among the first ${COLLECTION_LOOKUP} collections of the account, which is as far as this tool looks. Change it on makerworld.com.`,
    );
  throw new InputError(
    `The account has no collection ${id}. Own collections: ${
      all
        .map((x) => `${x.id} "${x.title ?? ""}"`)
        .slice(0, 30)
        .join(", ") || "none"
    }.`,
  );
}

/** Seen live: a profile or model read right after the change still shows the old state. */
const LAG = "MakerWorld takes a few seconds to show the change in the model's or user's data.";

export function registerLibraryTools(env: ToolEnv) {
  const { server, config } = env;

  server.registerTool(
    "like_model",
    {
      title: "Like model",
      description:
        "MakerWorld: like a model with the signed-in account, or take the like back (liked: false). The like is public on the model.",
      inputSchema: toolInput(
        z.object({
          model: modelRef,
          liked: z.boolean().optional().describe("false removes the like (default true)."),
        }),
      ),
      annotations: WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const id = parseModelId(a.model);
      const liked = a.liked ?? true;
      await c.setLike(id, liked, ctx.mcpReq.signal);
      return text(`${liked ? "Liked" : "Removed the like from"} model ${id}: ${modelUrl(id)}\n${LAG}`, {
        structuredContent: { model_id: id, liked, url: modelUrl(id) },
      });
    }),
  );

  server.registerTool(
    "save_to_collection",
    {
      title: "Save to collection",
      description:
        "MakerWorld: put a model into one of the signed-in account's collections, or take it out (remove: true). Without collection_id the account's default collection is used. Collection ids: list_my_library (kind: collections); new collections: manage_collection.",
      inputSchema: toolInput(
        z.object({
          model: modelRef,
          collection_id: collectionId.optional().describe("Own collection; default: the default collection."),
          remove: z.boolean().optional().describe("true takes the model out of the collection."),
        }),
      ),
      annotations: WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;
      const id = parseModelId(a.model);
      const all = await ownCollections(c, signal);
      const target = a.collection_id
        ? findCollection(all, a.collection_id)
        : all.list.find((x) => x.isDefault);
      if (!target?.id)
        throw new InputError(
          "The account has no default collection. Create one with manage_collection and pass its collection_id.",
        );
      // MakerWorld takes the complete list of the model's collections, so read it first.
      const current = ((await c.designCollections(id, signal)).favoritesIds ?? []).map(Number);
      const has = current.includes(target.id);
      const title = target.title?.trim() || `collection ${target.id}`;
      if (has === !a.remove)
        return text(`Model ${id} ${has ? "is already in" : "is not in"} "${title}"; nothing changed.`, {
          structuredContent: { model_id: id, collection_id: target.id, saved: has, changed: false },
        });
      const next = a.remove ? current.filter((x) => x !== target.id) : [...current, target.id];
      await c.setDesignCollections(id, next, signal);
      return text(
        `${a.remove ? "Removed" : "Saved"} model ${id} ${a.remove ? "from" : "to"} "${title}" (${collectionUrl(target.id)}).`,
        {
          structuredContent: {
            model_id: id,
            collection_id: target.id,
            saved: !a.remove,
            changed: true,
            collection_ids: next,
          },
        },
      );
    }),
  );

  server.registerTool(
    "manage_collection",
    {
      title: "Manage collection",
      description:
        "MakerWorld: create, change or delete a collection of the signed-in account. action: create (title, optional description, private), update (collection_id and the fields to change), delete (collection_id; the models themselves stay; asks the user for confirmation). Collections are public unless private is true.",
      inputSchema: toolInput(
        z.object({
          action: z.enum(["create", "update", "delete"]),
          collection_id: collectionId.optional().describe("For update and delete."),
          title: z.string().trim().min(1).max(100).optional(),
          description: z.string().trim().max(2000).optional(),
          private: z.boolean().optional().describe("true: only the account sees the collection."),
          user_confirmed: userConfirmed,
        }),
      ),
      annotations: PUBLIC_WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;
      // 2 = public, 1 = private (checked live: an anonymous visitor sees only the collections with 2).
      const status = a.private === undefined ? undefined : a.private ? 1 : 2;
      if (a.action === "create") {
        if (!a.title) throw new InputError("create needs a title.");
        const made = await c.createCollection(
          { title: a.title, description: a.description, status: status ?? 2 },
          signal,
        );
        return text(
          [
            `Created the ${status === 1 ? "private" : "public"} collection "${a.title}".`,
            bullet([
              made.id
                ? `Collection id: ${made.id}`
                : "MakerWorld returned no id; see list_my_library (kind: collections).",
              made.id && `URL: ${collectionUrl(made.id)}`,
              "Add models with save_to_collection.",
            ]),
          ].join("\n"),
          { structuredContent: { action: a.action, collection_id: made.id ?? null, title: a.title } },
        );
      }
      if (!a.collection_id)
        throw new InputError(`${a.action} needs collection_id (list_my_library, kind: collections).`);
      if (a.action === "update") {
        const change = {
          ...(a.title !== undefined ? { title: a.title } : {}),
          ...(a.description !== undefined ? { description: a.description } : {}),
          ...(status !== undefined ? { status } : {}),
        };
        if (!Object.keys(change).length) throw new InputError("update needs title, description or private.");
        await c.updateCollection(a.collection_id, change, signal);
        return text(`Updated collection ${a.collection_id} (${Object.keys(change).join(", ")}).`, {
          structuredContent: {
            action: a.action,
            collection_id: a.collection_id,
            changed: Object.keys(change),
          },
        });
      }
      const target = findCollection(await ownCollections(c, signal), a.collection_id);
      const label = `"${dialogTitle(target.title, "")}" with ${target.designCnt ?? 0} models`;
      const cancelled = `Collection ${a.collection_id} was not deleted.`;
      const conf = confirmAction(
        server,
        ctx,
        `Delete the MakerWorld collection ${label}? This cannot be undone. The models themselves stay on MakerWorld.`,
        a.user_confirmed,
        config.requireElicitation,
      );
      const stop = notConfirmed(
        conf,
        declinedText(cancelled, config.requireElicitation),
        `Deleting collection ${label} cannot be undone. Ask the user, then call again with user_confirmed: true.`,
      );
      if (stop) return stop;
      await c.deleteCollection(a.collection_id, signal);
      return text(`Deleted collection ${label}.`, {
        structuredContent: { action: a.action, collection_id: a.collection_id },
      });
    }),
  );

  server.registerTool(
    "follow_user",
    {
      title: "Follow user",
      description:
        "MakerWorld: follow a creator with the signed-in account, or stop following (follow: false). New models of followed creators appear in list_my_library (kind: following).",
      inputSchema: toolInput(
        z.object({
          user: userRef,
          follow: z.boolean().optional().describe("false stops following (default true)."),
        }),
      ),
      annotations: WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;
      const uid = await resolveUid(c, a.user, signal, { strict: true });
      const follow = a.follow ?? true;
      await c.setFollow(uid, follow, signal);
      return text(`${follow ? "Now following" : "Stopped following"} user ${uid}. ${LAG}`, {
        structuredContent: { uid, following: follow },
      });
    }),
  );
}
