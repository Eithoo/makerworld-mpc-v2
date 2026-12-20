/** Finding things: model search, homepage sections, categories, people, collections, contests, posts. */
import * as z from "zod/v4";
import { fold, suggest } from "../lib/text.js";
import type { MakerWorldClient } from "../mw/client.js";
import {
  collectionSummary,
  contestSummary,
  htmlToText,
  modelSummary,
  postSummary,
  userSummary,
} from "../mw/mappers.js";
import type { CategoryNode, FilterNode, NavItem } from "../mw/types.js";
import {
  collectionLine,
  contestLine,
  modelLine,
  modelList,
  postLine,
  UNTRUSTED,
  userLine,
} from "./format.js";
import { toolInput } from "./input.js";
import {
  bullet,
  InputError,
  limitArg,
  listResult,
  n,
  offsetArg,
  READ,
  safe,
  type ToolEnv,
  text,
} from "./util.js";

export const LICENSES = [
  "CC0",
  "BY",
  "BY-SA",
  "BY-ND",
  "BY-NC",
  "BY-NC-SA",
  "BY-NC-ND",
  "Standard Digital File License",
] as const;

const SORTS = {
  relevance: "score",
  trending: "hotScore",
  newest: "newUploads",
  downloads: "downloadCount",
  likes: "likeCount",
  boosts: "boosts",
  random: "random",
} as const;

const FEATURES = {
  featured: "featured",
  exclusive: "exclusive",
  cyberbrick: "cb",
  makers_supply: "ms",
  customizable: "custom",
  parametric: "param",
} as const;

/** `min,max` as the site's sliders send it; an open end is `-`. */
function range(min: number | undefined, max: number | undefined, floor: number): string | undefined {
  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && min > max)
    throw new InputError(`The minimum (${min}) is larger than the maximum (${max}).`);
  return `${min ?? floor},${max ?? "-"}`;
}

function flatCategories(root: CategoryNode): { id: number; name: string; parent?: string }[] {
  const out: { id: number; name: string; parent?: string }[] = [];
  for (const top of root.children ?? []) {
    if (top.id && top.name) out.push({ id: top.id, name: top.name });
    for (const sub of top.children ?? [])
      if (sub.id && sub.name) out.push({ id: sub.id, name: sub.name, parent: top.name });
  }
  return out;
}

export async function resolveCategory(
  c: MakerWorldClient,
  ref: number | string,
  signal: AbortSignal,
): Promise<{ id: number; name: string }> {
  const all = flatCategories(await c.categories(signal));
  const wanted = typeof ref === "number" ? ref : /^\d+$/.test(ref.trim()) ? Number(ref) : undefined;
  const hit =
    wanted !== undefined
      ? all.find((x) => x.id === wanted)
      : all.find((x) => fold(x.name) === fold(String(ref)));
  if (hit) return hit;
  const near =
    typeof ref === "string"
      ? suggest(
          ref,
          all.map((x) => x.name),
        )
      : "";
  throw new InputError(
    `Unknown category ${JSON.stringify(ref)}.${near} list_categories shows all categories.`,
  );
}

function findFilter(nodes: FilterNode[] | null | undefined, name: string): FilterNode | undefined {
  for (const node of nodes ?? []) {
    if (node.name === name) return node;
    const inner = findFilter(node.children, name);
    if (inner) return inner;
  }
  return undefined;
}

/** A printer's code (e.g. `N2S`) from its name (`A1`) as the site's search filter lists them. */
async function resolvePrinter(c: MakerWorldClient, ref: string, signal: AbortSignal): Promise<string> {
  const options = findFilter((await c.searchConfig(signal)).filter?.design, "devModelNames")?.option ?? [];
  const wanted = fold(ref);
  const hit = options.find((o) => fold(o.displayName ?? "") === wanted || fold(o.value ?? "") === wanted);
  if (hit?.value) return hit.value;
  const names = options.map((o) => o.displayName ?? "").filter(Boolean);
  if (!names.length) return ref.trim();
  throw new InputError(
    `Unknown printer "${ref.slice(0, 60)}".${suggest(ref, names)} Known printers: ${names.join(", ")}.`,
  );
}

const publicSection = (nav: NavItem) => nav.type === 2;
/**
 * Personal sections the server can open. The homepage endpoint answers them with no models (checked
 * live on 2 December 2026); "Following" is the account's following feed, "For You" has no known
 * endpoint and is left out.
 */
const PERSONAL_FEEDS = new Set(["Following"]);
const offeredSection = (nav: NavItem, authenticated: boolean) =>
  publicSection(nav) || (authenticated && PERSONAL_FEEDS.has(nav.key ?? ""));

export function registerDiscoveryTools(env: ToolEnv) {
  const { server } = env;

  server.registerTool(
    "search_models",
    {
      title: "Search models",
      description:
        "MakerWorld: search 3D models by keyword, or list the models of a category without one. Filters cover license, age, printer, nozzle, print time, filament weight and colour count. Returns id, title, creator, license and counts per model; get_model has the details.",
      inputSchema: toolInput(
        z.object({
          query: z
            .string()
            .max(200)
            .optional()
            .describe("Search words. Omit to list models (e.g. of a category)."),
          sort: z
            .enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]])
            .optional()
            .describe(
              "Default: relevance with a query, trending without. 'random' works without a query only.",
            ),
          category: z
            .union([z.number().int().positive(), z.string().max(80)])
            .optional()
            .describe("Category id or name, e.g. 903 or 'Test Models' (see list_categories)."),
          licenses: z.array(z.enum(LICENSES)).max(8).optional().describe("Any of these licenses."),
          published_within_days: z.number().int().min(1).max(3650).optional(),
          printer: z
            .string()
            .max(60)
            .optional()
            .describe("Has a print profile for this printer, e.g. 'A1 mini', 'P1S', 'X1 Carbon'."),
          // Models often send the number 0.4 for a field in mm: both forms are accepted.
          nozzle_mm: z
            .union([z.enum(["0.2", "0.4", "0.6", "0.8"]), z.literal([0.2, 0.4, 0.6, 0.8])])
            .optional()
            .describe("Nozzle diameter in mm."),
          multicolor: z
            .boolean()
            .optional()
            .describe("true: multi-colour profiles only; false: single-colour only."),
          min_print_minutes: z.number().int().min(1).optional(),
          max_print_minutes: z.number().int().min(1).optional(),
          min_weight_g: z.number().int().min(1).optional(),
          max_weight_g: z.number().int().min(1).optional(),
          feature: z
            .enum(Object.keys(FEATURES) as [keyof typeof FEATURES, ...(keyof typeof FEATURES)[]])
            .optional()
            .describe("Only models with this label."),
          kind: z
            .enum(["3d", "laser"])
            .optional()
            .describe("3D-print models (default) or laser & cutting models."),
          limit: limitArg(50, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const c = env.client();
      const signal = ctx.mcpReq.signal;
      const query = a.query?.trim() || undefined;
      const sort = a.sort ?? (query ? "relevance" : "trending");
      if (!query && sort === "relevance")
        throw new InputError(
          "Sorting by relevance needs a query. Pass query, or another sort such as 'trending'.",
        );
      const category = a.category !== undefined ? await resolveCategory(c, a.category, signal) : undefined;
      const printer = a.printer ? await resolvePrinter(c, a.printer, signal) : undefined;
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const res = await c.searchModels(
        {
          keyword: query,
          categories: category?.id,
          orderBy: SORTS[sort],
          designType: a.kind === "laser" ? 1 : 0,
          licenses: a.licenses,
          designCreateSince: a.published_within_days,
          devModelNames: printer,
          nozzleDiameters: a.nozzle_mm === undefined ? undefined : String(a.nozzle_mm),
          multiColor: a.multicolor,
          print_duration: range(a.min_print_minutes, a.max_print_minutes, 1),
          total_weight: range(a.min_weight_g, a.max_weight_g, 1),
          model_tag: a.feature ? FEATURES[a.feature] : undefined,
          limit,
          offset,
        },
        signal,
      );
      const hits = res.hits ?? [];
      const scope = [query && `"${query}"`, category && `category ${category.name}`]
        .filter(Boolean)
        .join(" in ");
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "models",
        items: hits.map(modelSummary),
        key: "models",
        line: modelLine,
        suffix: scope ? ` Search: ${scope}, sorted by ${sort}.` : "",
      });
    }),
  );

  server.registerTool(
    "browse_models",
    {
      title: "Browse homepage sections",
      description:
        "MakerWorld: list the models of a homepage section such as Trending, a top-level category or a current campaign. Without a section it lists the sections.",
      inputSchema: toolInput(
        z.object({
          section: z
            .string()
            .max(80)
            .optional()
            .describe("Section name or key, e.g. 'Trending' or 'Toys & Games'."),
          limit: limitArg(50, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const c = env.client();
      const signal = ctx.mcpReq.signal;
      const navs = ((await c.homepageNav(signal)).navs ?? []).filter(
        (nav) => nav.key && nav.name && offeredSection(nav, c.authenticated),
      );
      const sections = navs.map((nav) => ({
        name: nav.name!,
        key: nav.key!,
        personal: !publicSection(nav) || undefined,
      }));
      if (!a.section?.trim())
        return text(
          `Sections:\n${bullet(sections.map((s) => `${s.name}${s.personal ? " (personal feed)" : ""}`))}`,
          { structuredContent: { sections } },
        );
      const wanted = fold(a.section);
      const nav = navs.find((x) => fold(x.name!) === wanted || fold(x.key!) === wanted);
      if (!nav) {
        const names = sections.map((s) => s.name);
        throw new InputError(
          `Unknown section "${a.section.slice(0, 60)}".${suggest(a.section, names)} Sections: ${names.join(", ")}.`,
        );
      }
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const res =
        nav.key === "Following"
          ? await c.myFollowingFeed({ limit, offset }, signal)
          : await c.navModels(nav.key!, { limit, offset }, signal);
      const hits = res.hits ?? [];
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "models",
        items: hits.map(modelSummary),
        key: "models",
        line: modelLine,
        prefix: `${nav.name}: `,
      });
    }),
  );

  server.registerTool(
    "list_categories",
    {
      title: "List categories",
      description: "MakerWorld: the category tree (ids and names) for the category filter of search_models.",
      inputSchema: toolInput(z.object({})),
      annotations: READ,
    },
    safe(async (_a, ctx) => {
      const root = await env.client().categories(ctx.mcpReq.signal);
      const categories = (root.children ?? [])
        .filter((top) => top.id && top.name)
        .map((top) => ({
          id: top.id!,
          name: top.name!,
          children: (top.children ?? [])
            .filter((sub) => sub.id && sub.name)
            .map((sub) => ({ id: sub.id!, name: sub.name! })),
        }));
      return text(
        categories
          .map(
            (top) => `${top.name} (${top.id}): ${top.children.map((s) => `${s.name} (${s.id})`).join(", ")}`,
          )
          .join("\n"),
        { structuredContent: { categories } },
      );
    }),
  );

  server.registerTool(
    "search_users",
    {
      title: "Search users",
      description:
        "MakerWorld: find creators and other users by name or handle. Returns uid, handle and follower count.",
      inputSchema: toolInput(
        z.object({
          query: z.string().min(1).max(100),
          limit: limitArg(30, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const res = await env.client().searchUsers(a.query.trim(), { limit, offset }, ctx.mcpReq.signal);
      const hits = res.hits ?? [];
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "users",
        items: hits.map(userSummary),
        key: "users",
        line: userLine,
      });
    }),
  );

  server.registerTool(
    "search_collections",
    {
      title: "Search collections",
      description:
        "MakerWorld: find public collections (user-curated lists of models) by keyword. get_collection lists the models of one.",
      inputSchema: toolInput(
        z.object({
          query: z.string().min(1).max(100),
          sort: z.enum(["relevance", "newest", "followers"]).optional(),
          limit: limitArg(30, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const orderBy = { relevance: "score", newest: "newCreated", followers: "likeCount" }[
        a.sort ?? "relevance"
      ];
      const res = await env
        .client()
        .searchCollections(a.query.trim(), { limit, offset, orderBy }, ctx.mcpReq.signal);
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

  server.registerTool(
    "list_contests",
    {
      title: "List contests",
      description:
        "MakerWorld: design contests, newest first, with status, dates, number of entries and prizes. get_contest has the rules and the winning models.",
      inputSchema: toolInput(z.object({ limit: limitArg(20, 5), offset: offsetArg })),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const limit = a.limit ?? 5;
      const offset = a.offset ?? 0;
      const res = await env.client().contests({ limit, offset }, ctx.mcpReq.signal);
      const hits = res.hits ?? [];
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "contests",
        items: hits.map(contestSummary),
        key: "contests",
        line: contestLine,
      });
    }),
  );

  server.registerTool(
    "get_contest",
    {
      title: "Get contest",
      description:
        "MakerWorld: one contest with its theme, rules, judging criteria, prizes and the awarded models once results are out.",
      inputSchema: toolInput(z.object({ contest_id: z.number().int().positive() })),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const res = await env.client().contest(a.contest_id, ctx.mcpReq.signal);
      const raw = res.contest;
      if (!raw?.id)
        throw new InputError(`Contest ${a.contest_id} was not found. list_contests shows the ids.`);
      const contest = {
        ...contestSummary(raw),
        theme: htmlToText(raw.themeDesc, 3000) || undefined,
        rules: htmlToText(raw.specificGuideLines, 3000) || undefined,
        judging: htmlToText(raw.judgingCriteria, 2000) || undefined,
        remix_only: raw.isRemixOnly || undefined,
        allowed_licenses: raw.allowedLicenses?.length ? raw.allowedLicenses : undefined,
      };
      const models = (raw.awardedDesigns ?? []).map(modelSummary);
      return text(
        [
          contestLine(contest),
          contest.prizes?.length ? `Prizes:\n${bullet(contest.prizes)}` : "",
          contest.theme ? `Theme ${UNTRUSTED}:\n${contest.theme}` : "",
          contest.rules ? `Rules:\n${contest.rules}` : "",
          contest.judging ? `Judging:\n${contest.judging}` : "",
          models.length ? `Awarded models (${n(models.length)}) ${UNTRUSTED}:\n${modelList(models)}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        { structuredContent: { contest, models } },
      );
    }),
  );

  server.registerTool(
    "search_posts",
    {
      title: "Search community posts",
      description:
        "MakerWorld: search community posts (makes, questions, showcases) by keyword. Returns author, text, counts and the linked model.",
      inputSchema: toolInput(
        z.object({
          query: z.string().min(1).max(100),
          limit: limitArg(30, 10),
          offset: offsetArg,
        }),
      ),
      annotations: READ,
    },
    safe(async (a, ctx) => {
      const limit = a.limit ?? 10;
      const offset = a.offset ?? 0;
      const res = await env.client().searchPosts(a.query.trim(), { limit, offset }, ctx.mcpReq.signal);
      const hits = res.hits ?? [];
      const posts = hits
        .map((h) => h.post?.post)
        .filter((p): p is NonNullable<typeof p> => !!p?.id)
        .map((p) => postSummary(p));
      return listResult({
        page: { total: res.total, offset, limit, raw: hits.length },
        noun: "posts",
        items: posts,
        key: "posts",
        line: postLine,
      });
    }),
  );
}
