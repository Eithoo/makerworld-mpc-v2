/**
 * Output schemas: what the tools return in `structuredContent`, declared so that clients which
 * process results in code know the fields.
 *
 * A wrong output schema is worse than none: the SDK and the client both check a result against it,
 * and a mismatch turns a call that already did something at MakerWorld into an error. So:
 *  - every field is optional or nullable (the API is undocumented and its answers have gaps), and
 *    objects are open for additional fields;
 *  - `conformOutput` runs on every result before the SDK sees it: a success without structured
 *    content gets one (its text as `message`), and structured content that does not fit its schema
 *    is replaced by that minimal form and logged, instead of failing the call.
 */
import type { CallToolResult, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

const text = z.string().nullish();
const count = z.number().nullish();
const message = z.string().optional().describe("The result as text, with notes and next steps.");
const anyObject = z.record(z.string(), z.unknown());

const creator = z
  .object({ uid: count, name: text, handle: text, url: text, verified: z.boolean().nullish() })
  .partial();

/** `modelSummary` (src/mw/mappers.ts). */
export const modelShape = z.object({
  id: z.number().nullish(),
  title: text,
  url: text,
  kind: text,
  creator: creator.nullish(),
  license: text,
  likes: count,
  downloads: count,
  prints: count,
  collections: count,
  comments: count,
  created: text,
  tags: z.array(z.string()).nullish(),
  cover: text.describe("Cover image URL."),
  flags: z.array(z.string()).nullish(),
});

const profileShape = z.object({
  profile_id: z.number().nullish(),
  title: text,
  printer: text,
  print_time: text,
  print_seconds: count,
  weight_g: count,
  rating: count,
  ratings: count,
  downloads: count,
  is_default: z.boolean().nullish(),
});

const page = {
  total: count,
  next_offset: count.describe("Offset of the next page; null on the last page."),
};
const modelPage = { ...page, models: z.array(modelShape).optional(), message };

const accountPage = { ...page, kind: text, models: z.array(anyObject).optional(), message };

/** Output shapes by tool name. A tool without an entry has no output schema. */
export const OUTPUT_SHAPES = {
  search_models: modelPage,
  browse_models: { ...modelPage, sections: z.array(anyObject).optional() },
  list_related_models: modelPage,
  list_user_models: { ...modelPage, user: anyObject.optional() },
  get_model: {
    model: modelShape
      .extend({
        description: text,
        categories: z.array(z.string()).nullish(),
        files: z.array(anyObject).nullish(),
        images: z.array(z.string()).nullish(),
        default_profile_id: count,
        profile_count: count,
        profiles: z.array(profileShape).nullish(),
      })
      .optional(),
    message,
  },
  get_print_profile: { model_id: count, profile: profileShape.optional(), message },
  list_comments: { ...page, model_id: count, comments: z.array(anyObject).optional(), message },
  list_categories: { categories: z.array(anyObject).optional(), message },
  get_user: { user: anyObject.optional(), message },
  search_users: { ...page, users: z.array(anyObject).optional(), message },
  search_collections: { ...page, collections: z.array(anyObject).optional(), message },
  get_collection: { ...modelPage, collections: z.array(anyObject).optional(), collection_id: count },
  list_contests: { ...page, contests: z.array(anyObject).optional(), message },
  get_contest: { contest: anyObject.optional(), models: z.array(modelShape).optional(), message },
  search_posts: { ...page, posts: z.array(anyObject).optional(), message },
  whoami: { user: anyObject.optional(), account: anyObject.optional(), message },
  // The account lists return the same model objects as search_models; their fields are declared there.
  list_my_models: { ...accountPage, profiles: z.array(anyObject).optional() },
  list_my_library: {
    ...accountPage,
    collections: z.array(anyObject).optional(),
    ratings: z.array(anyObject).optional(),
  },
  publish_model: {
    action: text,
    draft_id: count,
    design_id: count,
    url: text.describe("The draft's edit page on makerworld.com."),
    title: text,
    model_files: z.array(z.string()).nullish(),
    photos: count.describe("Real photos of a printed copy."),
    renders: count,
    has_cover: z.boolean().nullish(),
    missing: z.array(z.string()).nullish().describe("What MakerWorld still needs before publishing."),
    ready_to_publish: z.boolean().nullish(),
    submitted: z.boolean().nullish(),
    message,
  },
  manage_print_profile: {
    action: text,
    design_id: count,
    profile_id: count,
    draft_id: count,
    title: text,
    url: text,
    submitted: z.boolean().nullish(),
    profiles: z.array(anyObject).nullish(),
    message,
  },
  download_model: {
    path: text.describe("Absolute path of the downloaded file."),
    bytes: count,
    model_id: count,
    title: text,
    license: text,
    url: text,
    message,
  },
} satisfies Record<string, z.ZodRawShape>;

export type ToolOutput = StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>>;

/**
 * `{anyOf: [{type: T}, {type: "null"}]}` → `{type: [T, "null"]}`: the same schema in the short form
 * JSON Schema has for nullable values. Output schemas are full of them.
 */
export function shortNullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(shortNullable);
  if (!node || typeof node !== "object") return node;
  const { anyOf, ...rest } = node as { anyOf?: unknown[] } & Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) out[k] = shortNullable(v);
  if (!anyOf) return out;
  const simple = (o: unknown): o is { type: string } =>
    !!o &&
    typeof o === "object" &&
    Object.keys(o).length === 1 &&
    typeof (o as { type?: unknown }).type === "string";
  if (anyOf.length === 2 && anyOf.every(simple) && anyOf.some((o) => (o as { type: string }).type === "null"))
    return { ...out, type: anyOf.map((o) => (o as { type: string }).type) };
  return { ...out, anyOf: anyOf.map(shortNullable) };
}

/**
 * A shape as output schema. `tools/list` shows it the way an input schema is shown, without
 * `additionalProperties: false`: results may carry more fields than the schema names.
 */
export function toolOutput(shape: z.ZodRawShape): ToolOutput {
  const schema = z.object(shape);
  const std = schema["~standard"];
  const shown = (options: Parameters<typeof std.jsonSchema.input>[0]) => {
    // MCP reads a schema without `$schema` as JSON Schema 2020-12, which is what this is.
    const { $schema: _dialect, ...json } = std.jsonSchema.input(options) as Record<string, unknown>;
    return shortNullable(json) as Record<string, unknown>;
  };
  return {
    "~standard": {
      version: 1,
      vendor: "makerworld-mcp",
      jsonSchema: { input: shown, output: shown },
      // Checked for fit only: the result is sent as the tool built it, extra fields included.
      async validate(value: unknown) {
        const result = await std.validate(value);
        return result.issues ? { issues: result.issues } : { value: value as Record<string, unknown> };
      },
    },
  } as ToolOutput;
}

/** The output schema of a tool, if it has one. */
export function outputSchemaFor(tool: string): ToolOutput | undefined {
  // Own keys only: a tool named like an Object.prototype member has no shape.
  if (!Object.hasOwn(OUTPUT_SHAPES, tool)) return undefined;
  return toolOutput((OUTPUT_SHAPES as Record<string, z.ZodRawShape>)[tool]!);
}

function resultText(result: CallToolResult): string {
  return (result.content ?? [])
    .flatMap((c) => (c.type === "text" ? [c.text] : []))
    .join("\n")
    .trim();
}

/**
 * Make a result fit the tool's output schema before the SDK checks it. Errors and results that
 * wait for user input pass unchanged.
 */
export async function conformOutput<R extends object>(
  tool: string,
  schema: ToolOutput,
  result: R,
  log: (line: string) => void = (line) => console.error(line),
): Promise<R> {
  // input_required: no tool result yet
  if (!Array.isArray((result as { content?: unknown })?.content)) return result;
  const res = result as unknown as CallToolResult;
  if (res.isError) return result;
  const minimal = () => ({ ...res, structuredContent: { message: resultText(res) } }) as unknown as R;
  if (res.structuredContent === undefined) return minimal();
  const check = await schema["~standard"].validate(res.structuredContent);
  if (!check.issues) return result;
  const where = check.issues
    .slice(0, 5)
    .map((i) => (i.path ?? []).map((p) => String(typeof p === "object" ? p.key : p)).join("."))
    .join(", ");
  // Field names only: values can be user content.
  log(`[output] ${tool}: structured content did not fit its schema at ${where || "(root)"}; sent as text.`);
  return minimal();
}
