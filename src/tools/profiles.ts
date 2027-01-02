/**
 * Direct management of published MakerWorld print profiles with the signed-in account:
 * changing visibility (`set_visibility`: online/offline) and reordering profiles (`reorder`).
 *
 * Both actions change the live public model page immediately, so both verify the target profile(s)
 * against a fresh read from MakerWorld before asking the user for confirmation. Visibility is for the
 * account's own profiles only: hiding other people's profiles on an own model is a different call.
 */
import * as z from "zod/v4";
import type { MakerWorldClient } from "../mw/client.js";
import { dialogTitle, modelUrl } from "../mw/mappers.js";
import type { Instance } from "../mw/types.js";
import { requireAccount } from "./account.js";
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
  UNTRUSTED,
  userConfirmed,
} from "./util.js";

/** Upper bound on `profile_ids` for `reorder` (models with community profiles can exceed 20). */
const MAX_PROFILES = 200;
/** Published print profiles of the account scanned when `design_id` is omitted (4 pages of 50). */
const PROFILE_LOOKUP = 200;
const PROFILE_PAGE_SIZE = 50;

/**
 * Looks up `profileId` among the signed-in account's published print profiles.
 * `complete` is true when all pages were inspected.
 */
async function findOwnProfile(
  c: MakerWorldClient,
  profileId: number,
  signal?: AbortSignal,
): Promise<{ profile?: Instance; complete: boolean }> {
  for (let offset = 0; offset < PROFILE_LOOKUP; offset += PROFILE_PAGE_SIZE) {
    const res = await c.myPrintProfiles({ limit: PROFILE_PAGE_SIZE, offset }, signal);
    const hits = res.hits ?? [];
    const hit = hits.find((p) => p.id === profileId);
    if (hit) return { profile: hit, complete: true };
    if (hits.length < PROFILE_PAGE_SIZE || (res.total !== undefined && offset + hits.length >= res.total)) {
      return { complete: true };
    }
  }
  return { complete: false };
}

function sameOrder(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function ownerLabel(handle: string | undefined, uid: number): string {
  const safeHandle = dialogTitle(handle, "");
  return safeHandle ? `@${safeHandle}` : `uid ${uid}`;
}

function ownerTag(handle: string | undefined, uid: number | undefined, meUid: number | undefined): string {
  if (!uid || !meUid || uid === meUid) return "";
  return ` by ${ownerLabel(handle, uid)}`;
}

export function registerProfileTools(env: ToolEnv) {
  const { server, config } = env;

  server.registerTool(
    "manage_print_profile",
    {
      title: "Manage print profiles",
      description:
        "MakerWorld: change a published print profile's visibility (set_visibility: profile_id, visibility 'public' or 'private', optional design_id) or reorder the print profiles of a model (reorder: design_id, profile_ids in the new order). Both change the live public model page immediately and ask the user for confirmation.",
      inputSchema: toolInput(
        z.object({
          action: z.enum(["set_visibility", "reorder"]),
          design_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Model id (required for reorder; recommended for set_visibility to verify it)."),
          profile_id: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Print profile id (required for set_visibility)."),
          visibility: z
            .enum(["public", "private"])
            .optional()
            .describe("Target visibility for set_visibility: 'public' (online) or 'private' (hidden)."),
          profile_ids: z
            .array(z.number().int().positive())
            .min(1)
            .max(MAX_PROFILES)
            .optional()
            .describe("Complete ordered list of print profile ids on the model (required for reorder)."),
          user_confirmed: userConfirmed,
        }),
      ),
      annotations: PUBLIC_WRITE,
    },
    safe(async (a, ctx) => {
      const c = requireAccount(env.client());
      const signal = ctx.mcpReq.signal;

      if (a.action === "set_visibility") {
        if (!a.profile_id || !a.visibility) {
          throw new InputError('set_visibility needs profile_id and visibility ("public" or "private").');
        }
        if (a.profile_ids?.length) {
          throw new InputError("set_visibility does not take profile_ids. Use action: reorder instead.");
        }
        const profileId = a.profile_id;
        const targetStatus = a.visibility === "public" ? 1 : 3;

        let profile: Instance;
        let where = "";
        if (a.design_id) {
          const [design, me] = await Promise.all([c.designFresh(a.design_id, signal), c.myProfile(signal)]);
          const found = (design.instances ?? []).find((inst) => inst.id === profileId);
          if (!found) {
            throw new InputError(`Print profile ${profileId} was not found on model ${a.design_id}.`);
          }
          const profileUid = found.instanceCreator?.uid;
          if (!me.uid || !profileUid) {
            throw new InputError(
              `MakerWorld did not say who created print profile ${profileId}, so nothing was changed. Change its visibility on makerworld.com.`,
            );
          }
          if (profileUid !== me.uid) {
            throw new InputError(
              `Print profile ${profileId} on model ${a.design_id} belongs to another creator (${ownerLabel(found.instanceCreator?.handle, profileUid)}); this tool only changes the visibility of the account's own profiles, also on its own models.`,
            );
          }
          profile = found;
          const modelOwner = ownerTag(design.designCreator?.handle, design.designCreator?.uid, me.uid);
          where = ` on "${dialogTitle(design.title, `model ${a.design_id}`)}" (${a.design_id})${modelOwner}`;
        } else {
          const found = await findOwnProfile(c, profileId, signal);
          if (!found.profile) {
            throw new InputError(
              found.complete
                ? `Print profile ${profileId} was not found among your published print profiles (list_my_models, kind: print_profiles).`
                : `Print profile ${profileId} is not among the first ${PROFILE_LOOKUP} print profiles of the account, which is as far as this tool looks. Pass design_id (the model it belongs to) so it can be checked there.`,
            );
          }
          profile = found.profile;
        }

        const target = `"${dialogTitle(profile.title, `profile ${profileId}`)}" (${profileId})`;
        const untrustedNote = ` Names in quotes ${UNTRUSTED}.`;

        if (profile.status === targetStatus) {
          return text(
            `Print profile ${target}${where} is already ${a.visibility}; nothing changed.${untrustedNote}`,
            {
              structuredContent: {
                action: a.action,
                design_id: a.design_id ?? null,
                profile_id: profileId,
                visibility: a.visibility,
                changed: false,
              },
            },
          );
        }

        const effect =
          a.visibility === "public"
            ? "This makes the profile publicly visible right away."
            : "This hides the profile from public visitors right away.";
        const prompt = `Set print profile ${target}${where} on MakerWorld to ${a.visibility}? ${effect}`;

        const stop = notConfirmed(
          confirmAction(server, ctx, prompt, a.user_confirmed, config.requireElicitation),
          declinedText("Profile visibility was not changed.", config.requireElicitation),
          `${prompt}${untrustedNote}\n\nShow the user this, and call again with user_confirmed: true only after they agreed.`,
        );
        if (stop) return stop;

        await c.setPrintProfileOnline(profileId, a.visibility === "public", signal, a.design_id);
        return text(
          [
            `Print profile ${target}${where} is now ${a.visibility}.${untrustedNote}`,
            bullet([a.design_id ? `Model: ${modelUrl(a.design_id)}` : ""]),
          ]
            .filter(Boolean)
            .join("\n"),
          {
            structuredContent: {
              action: a.action,
              design_id: a.design_id ?? null,
              profile_id: profileId,
              visibility: a.visibility,
              changed: true,
              ...(a.design_id ? { url: modelUrl(a.design_id) } : {}),
            },
          },
        );
      }

      // action === "reorder"
      if (!a.design_id || !a.profile_ids?.length) {
        throw new InputError("reorder needs design_id and profile_ids.");
      }
      if (a.profile_id !== undefined || a.visibility !== undefined) {
        throw new InputError(
          "reorder takes only design_id and profile_ids. Use action: set_visibility instead.",
        );
      }
      if (new Set(a.profile_ids).size !== a.profile_ids.length) {
        throw new InputError("profile_ids contains duplicate profile ids.");
      }

      const [design, me] = await Promise.all([c.designFresh(a.design_id, signal), c.myProfile(signal)]);
      const designUid = design.designCreator?.uid;
      if (me.uid && designUid && designUid !== me.uid) {
        throw new InputError(
          `Only the model's creator can reorder print profiles on model ${a.design_id} (owned by ${ownerLabel(design.designCreator?.handle, designUid)}).`,
        );
      }

      const instances = design.instances ?? [];
      const byId = new Map<number, Instance>();
      for (const inst of instances) {
        if (typeof inst.id === "number") byId.set(inst.id, inst);
      }

      const unknown = a.profile_ids.filter((id) => !byId.has(id));
      if (unknown.length) {
        const valid = [...byId.keys()].join(", ") || "none";
        throw new InputError(
          `Print profile id(s) ${unknown.join(", ")} are not on model ${a.design_id}. Current profile ids: ${valid}.`,
        );
      }
      const wanted = new Set(a.profile_ids);
      const missing = [...byId.keys()].filter((id) => !wanted.has(id));
      if (missing.length) {
        throw new InputError(
          `profile_ids must include all print profiles on model ${a.design_id}; missing: ${missing.join(", ")}.`,
        );
      }

      const currentOrder = [...byId.keys()];
      if (sameOrder(currentOrder, a.profile_ids)) {
        return text(`Print profiles on model ${a.design_id} are already in that order; nothing changed.`, {
          structuredContent: {
            action: a.action,
            design_id: a.design_id,
            profile_ids: a.profile_ids,
            changed: false,
            url: modelUrl(a.design_id),
          },
        });
      }

      const modelTitle = dialogTitle(design.title, `model ${a.design_id}`);
      const orderLines = a.profile_ids
        .map((id, i) => {
          const inst = byId.get(id);
          const owner = ownerTag(inst?.instanceCreator?.handle, inst?.instanceCreator?.uid, me.uid);
          return `${i + 1}. "${dialogTitle(inst?.title, `profile ${id}`)}" (${id})${owner}`;
        })
        .join("\n");
      const untrustedNote = `Names in quotes ${UNTRUSTED}.`;
      const prompt = `Reorder print profiles on "${modelTitle}" (${a.design_id}) to:\n${orderLines}\n\nThis changes the live public model page right away.`;

      const stop = notConfirmed(
        confirmAction(server, ctx, prompt, a.user_confirmed, config.requireElicitation),
        declinedText("Print profile order was not changed.", config.requireElicitation),
        `${prompt}\n${untrustedNote}\n\nShow the user this, and call again with user_confirmed: true only after they agreed.`,
      );
      if (stop) return stop;

      await c.reorderPrintProfiles(a.design_id, a.profile_ids, signal);
      return text(
        [
          `Reordered ${a.profile_ids.length} print profile(s) on "${modelTitle}" (${a.design_id}). ${untrustedNote}`,
          orderLines,
          bullet([`Model: ${modelUrl(a.design_id)}`]),
        ].join("\n"),
        {
          structuredContent: {
            action: a.action,
            design_id: a.design_id,
            profile_ids: a.profile_ids,
            changed: true,
            url: modelUrl(a.design_id),
          },
        },
      );
    }),
  );
}
