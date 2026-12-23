/** How the tools are grouped and summarised for people (README tool list, MCPB manifest). */

export interface ToolGroup {
  /** Plain title, e.g. "Find models". */
  title: string;
  /** Emoji used in the README. */
  emoji: string;
  tools: string[];
  /** Tools of this group need a Bambu Lab account. */
  account?: boolean;
}

export const TOOL_GROUPS: ToolGroup[] = [
  {
    title: "Find models",
    emoji: "🔎",
    tools: ["search_models", "browse_models", "list_categories"],
  },
  {
    title: "Inspect a model",
    emoji: "🧩",
    tools: ["get_model", "get_print_profile", "list_related_models", "list_comments"],
  },
  {
    title: "People & collections",
    emoji: "👥",
    tools: ["get_user", "list_user_models", "search_users", "get_collection", "search_collections"],
  },
  {
    title: "Contests & community",
    emoji: "🏆",
    tools: ["list_contests", "get_contest", "search_posts"],
  },
  {
    title: "Your account",
    emoji: "👤",
    tools: ["whoami", "list_my_models", "list_my_library", "download_model"],
    account: true,
  },
  {
    title: "Your library",
    emoji: "⭐",
    tools: ["like_model", "save_to_collection", "manage_collection", "follow_user"],
    account: true,
  },
  {
    title: "Comments & ratings",
    emoji: "💬",
    tools: ["post_comment", "rate_print_profile", "delete_comment"],
    account: true,
  },
  {
    title: "Publish models",
    emoji: "📤",
    tools: ["publish_model", "manage_print_profile"],
    account: true,
  },
];

/** Tools that need a Bambu Lab account. */
export const ACCOUNT_TOOLS = new Set(TOOL_GROUPS.filter((g) => g.account).flatMap((g) => g.tools));

/** Tools that change public or hard-to-undo state and ask for the user's confirmation. */
export const CONFIRMED_TOOLS: string[] = [
  "manage_collection",
  "post_comment",
  "rate_print_profile",
  "delete_comment",
  "publish_model",
  "manage_print_profile",
];

export type ToolKind = "read" | "write" | "confirm";

export function toolKind(name: string, annotations?: { readOnlyHint?: boolean }): ToolKind {
  if (CONFIRMED_TOOLS.includes(name)) return "confirm";
  return annotations?.readOnlyHint ? "read" : "write";
}

/** First sentence of a tool description, without the "MakerWorld:" prefix. */
export function toolSummary(description = ""): string {
  const text = description.replace(/^MakerWorld:\s*/, "");
  const first = text.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? text;
  return first.charAt(0).toUpperCase() + first.slice(1);
}
