/** Raw MakerWorld answers → the compact summaries the tools return. */
import { SITE_URL } from "./client.js";
import type {
  CollectionHit,
  CommentBody,
  CommentHit,
  Compatibility,
  ContestHit,
  Creator,
  DesignDetail,
  DesignHit,
  Filament,
  Instance,
  ModelFile,
  PostBody,
  UserHit,
  UserProfile,
} from "./types.js";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  ndash: "–",
  mdash: "—",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Applies a replacement until the text stops changing, so removing one tag cannot join the halves of another. */
function replaceUntilStable(s: string, pattern: RegExp, replacement: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(pattern, replacement);
  } while (s !== prev);
  return s;
}

const BLOCKS = /<(script|style|iframe|svg)\b[\s\S]*?<\/\1\s*>/gi;
/** Most HTML read for a limited text, and for an unlimited one. */
const MIN_HTML_INPUT = 20_000;
const MAX_HTML_INPUT = 100_000;
const TAG = /<[^>]*>/g;

/**
 * Model descriptions come as HTML written by the creator. This keeps the text, list bullets and
 * link targets and drops everything else (scripts, styles, images, embeds). The result is plain
 * text for the model and is never rendered as HTML.
 */
export function htmlToText(html: string | undefined | null, maxChars = 0): string {
  if (!html) return "";
  // The lazy patterns below scan to the end for every unclosed tag; cutting the input first keeps
  // a hostile description (thousands of unclosed tags) from blocking the server for seconds.
  const cap = maxChars > 0 ? Math.max(maxChars * 8, MIN_HTML_INPUT) : MAX_HTML_INPUT;
  let s = replaceUntilStable(html.length > cap ? html.slice(0, cap) : html, BLOCKS, "")
    .replace(
      /<a\b[^>]*?href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href: string, label: string) => {
        const text = replaceUntilStable(label, TAG, "").trim();
        if (!/^https?:\/\//i.test(href)) return text;
        return !text || text === href ? href : `${text} (${href})`;
      },
    )
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<h[1-6]\b[^>]*>/gi, "\n\n## ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|ul|ol|table|tr|blockquote)>/gi, "\n\n")
    .replace(/<\/(td|th)>/gi, " | ");
  s = replaceUntilStable(s, TAG, "");
  s = decodeEntities(s)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (maxChars > 0 && s.length > maxChars) return `${s.slice(0, maxChars).trimEnd()}…`;
  return s;
}

/**
 * Titles, names, handles and tags on one line: they are printed inside list lines, where a line
 * break written by a user could pass for a line of the server's own text.
 */
export function oneLine(s: string | undefined | null): string | undefined {
  return s?.replace(/\s+/g, " ").trim() || undefined;
}

/**
 * A title as shown inside a confirmation dialog: one line and at most `max` characters, so text
 * written by MakerWorld users cannot reshape the question the user is asked.
 */
export function dialogTitle(s: string | undefined | null, fallback: string, max = 100): string {
  const line = oneLine(s);
  if (!line) return fallback;
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
}

/** Is `url` an https address on a host ending in one of `suffixes` (e.g. ".bblmw.com")? */
export function isHttpsOn(url: string, suffixes: readonly string[]): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && suffixes.some((h) => u.hostname.endsWith(h));
  } catch {
    return false;
  }
}

/** A smaller JPEG of a MakerWorld image (their CDN resizes on request). Other hosts pass unchanged. */
export function thumbnail(url: string | undefined | null, width = 640): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith(".bblmw.com")) return url;
    u.search = `?x-oss-process=image/resize,w_${width}/format,jpg`;
    return u.href;
  } catch {
    return undefined;
  }
}

export const modelUrl = (id: number, slug?: string) => `${SITE_URL}/en/models/${id}${slug ? `-${slug}` : ""}`;
export const userUrl = (handle: string) => `${SITE_URL}/en/@${handle}`;
export const collectionUrl = (id: number, slug?: string) =>
  `${SITE_URL}/en/collections/${id}${slug ? `-${slug}` : ""}`;
export const contestUrl = (id: number) => `${SITE_URL}/en/contests/${id}`;
export const postUrl = (id: number) => `${SITE_URL}/en/community/post/${id}`;

/** `2023-10-13T14:44:27Z` → `2023-10-13`. */
/** The date part of an ISO timestamp. MakerWorld sends 1970-01-01 for "no date" (pending ratings). */
export const day = (iso: string | undefined | null) =>
  iso && /^\d{4}-\d{2}-\d{2}/.test(iso) && !iso.startsWith("1970-01-01") ? iso.slice(0, 10) : undefined;

export interface CreatorSummary {
  uid?: number;
  name?: string;
  handle?: string;
  url?: string;
  verified?: boolean;
}

export function creatorSummary(c: Creator | undefined | null): CreatorSummary | undefined {
  if (!c || (!c.uid && !c.name)) return undefined;
  return {
    uid: c.uid || undefined,
    name: oneLine(c.name),
    handle: oneLine(c.handle),
    url: c.handle ? userUrl(c.handle) : undefined,
    verified: c.certificated || undefined,
  };
}

export interface ModelSummary {
  id: number;
  title: string;
  url: string;
  kind?: "3d" | "laser";
  creator?: CreatorSummary;
  license?: string;
  likes?: number;
  downloads?: number;
  prints?: number;
  collections?: number;
  comments?: number;
  created?: string;
  tags?: string[];
  cover?: string;
  flags?: string[];
  liked?: boolean;
  collected?: boolean;
}

export function modelSummary(d: DesignHit): ModelSummary {
  const flags = [
    d.isOfficial || d.is_official ? "official" : "",
    d.isStaffPicked ? "featured" : "",
    d.isExclusive ? "exclusive" : "",
    d.isPointRedeemable || d.is_point_redeemable ? "costs points" : "",
    d.isAIGC ? "AI-generated" : "",
    d.nsfw ? "NSFW" : "",
  ].filter(Boolean);
  return {
    id: d.id ?? 0,
    title: oneLine(d.title) ?? "",
    url: modelUrl(d.id ?? 0, d.slug),
    kind: d.designType === 1 ? "laser" : d.designType === 0 ? "3d" : undefined,
    creator: creatorSummary(d.designCreator),
    license: d.license || undefined,
    likes: d.likeCount,
    downloads: d.downloadCount,
    prints: d.printCount,
    collections: d.collectionCount,
    comments: d.commentCount,
    created: day(d.createTime),
    tags: d.tags?.length ? d.tags.slice(0, 12).map((t) => oneLine(t) ?? "") : undefined,
    cover: d.cover || d.coverUrl || undefined,
    flags: flags.length ? flags : undefined,
    liked: d.hasLike || undefined,
    collected: d.hasCollect || undefined,
  };
}

/** Seconds → `1 h 25 min`. */
export function duration(seconds: number | undefined | null): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const min = Math.round(seconds / 60);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

export function fileSize(bytes: number | undefined | null): string | undefined {
  if (!bytes || bytes <= 0) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const printerName = (c: Compatibility | undefined | null) =>
  c?.devProductName
    ? `${c.devProductName}${c.nozzleDiameter && c.nozzleDiameter !== 0.4 ? ` (${c.nozzleDiameter} mm)` : ""}`
    : undefined;

function filamentSummary(f: Filament) {
  return {
    type: f.type || undefined,
    color: f.color || undefined,
    grams: f.usedG ? Number(f.usedG) || undefined : undefined,
    meters: f.usedM ? Number(f.usedM) || undefined : undefined,
  };
}

export interface ProfileSummary {
  profile_id: number;
  title?: string;
  printer?: string;
  also_fits?: string[];
  print_time?: string;
  print_seconds?: number;
  weight_g?: number;
  plates?: number;
  filaments?: ReturnType<typeof filamentSummary>[];
  needs_ams?: boolean;
  rating?: number;
  ratings?: number;
  downloads?: number;
  prints?: number;
  by?: CreatorSummary;
  is_default?: boolean;
  published?: string;
}

export function profileSummary(i: Instance, defaultId?: number): ProfileSummary {
  const info = i.extention?.modelInfo;
  const compat = info?.compatibility ?? i.compatibility;
  const others = (info?.otherCompatibility ?? i.otherCompatibility ?? [])
    .map((c) => printerName(c))
    .filter((n): n is string => !!n);
  const filaments = (i.instanceFilaments ?? []).map(filamentSummary);
  return {
    profile_id: i.id ?? 0,
    title: oneLine(i.title),
    printer: printerName(compat),
    also_fits: others.length ? [...new Set(others)] : undefined,
    print_time: duration(i.prediction),
    print_seconds: i.prediction || undefined,
    weight_g: i.weight || undefined,
    plates: info?.plates?.length || i.plateCnt || undefined,
    filaments: filaments.length ? filaments : undefined,
    needs_ams: i.needAms || undefined,
    rating: i.ratingCount ? Math.round(((i.ratingScoreTotal ?? 0) / i.ratingCount) * 100) / 100 : undefined,
    ratings: i.ratingCount || undefined,
    downloads: i.downloadCount,
    prints: i.printCount,
    by: creatorSummary(i.instanceCreator),
    is_default: (defaultId !== undefined && i.id === defaultId) || i.isDefault || undefined,
    published: day(i.publishTime ?? i.createTime),
  };
}

export interface ProfileDetail extends ProfileSummary {
  description?: string;
  settings?: { layer_height?: string; wall_loops?: string; infill?: string };
  file_size?: string;
  rating_distribution?: Record<string, number>;
  plate_details?: {
    index?: number;
    name?: string;
    print_time?: string;
    weight_g?: number;
    filaments?: ReturnType<typeof filamentSummary>[];
    thumbnail?: string;
  }[];
  pictures?: string[];
}

export function profileDetail(i: Instance, defaultId?: number, maxChars = 2000): ProfileDetail {
  const info = i.extention?.modelInfo;
  let distribution: Record<string, number> | undefined;
  try {
    const parsed = i.rateingInfo ? (JSON.parse(i.rateingInfo) as Record<string, number>) : undefined;
    if (parsed && typeof parsed === "object") distribution = parsed;
  } catch {
    /* ignore */
  }
  const s = info?.projectSettings;
  const settings = {
    layer_height: s?.layerHeight || undefined,
    wall_loops: s?.wallLoops || undefined,
    infill: s?.sparseInfillDensity || undefined,
  };
  return {
    ...profileSummary(i, defaultId),
    description: htmlToText(i.summary, maxChars) || undefined,
    settings: Object.values(settings).some(Boolean) ? settings : undefined,
    file_size: fileSize(info?.f3mf?.size),
    rating_distribution: distribution,
    plate_details: info?.plates?.map((p) => ({
      index: p.index,
      name: oneLine(p.name),
      print_time: duration(p.prediction),
      weight_g: p.weight || undefined,
      filaments: p.filaments?.map(filamentSummary),
      thumbnail: p.thumbnail?.url || undefined,
    })),
    pictures: i.pictures?.map((p) => p.url).filter((u): u is string => !!u),
  };
}

export interface FileSummary {
  name: string;
  type?: string;
  size?: string;
  updated?: string;
  note?: string;
}

/** The creator's model files with their folder path (`parts/hull.stl`); folders themselves are left out. */
export function walkFiles(
  files: ModelFile[] | undefined | null,
  prefix = "",
): { name: string; file: ModelFile }[] {
  return (files ?? []).flatMap((f) => {
    const name = `${prefix}${f.modelName ?? ""}`;
    if (f.isDir || f.children?.length) return walkFiles(f.children, `${name}/`);
    return f.modelName ? [{ name, file: f }] : [];
  });
}

export function fileSummaries(files: ModelFile[] | undefined | null): FileSummary[] {
  return walkFiles(files).map(({ name, file: f }) => ({
    name,
    type: f.modelType || undefined,
    size: fileSize(f.modelSize),
    updated: day(f.modelUpdateTime),
    note: oneLine(f.note),
  }));
}

export interface ModelDetail extends ModelSummary {
  description?: string;
  categories?: string[];
  updated?: string;
  remix_allowed?: boolean;
  remix_of?: { title?: string; author?: string; url?: string; model_id?: number }[];
  raw_downloads?: number;
  files?: FileSummary[];
  images?: string[];
  has_bom?: boolean;
  points_price?: number;
  contest?: string;
  default_profile_id?: number;
  profile_count?: number;
  profiles?: ProfileSummary[];
}

/**
 * The print profile a model offers by default: the creator's default when MakerWorld still lists it,
 * else the most downloaded one. `defaultInstanceId` can name a profile that is gone (model 40146,
 * checked live on 2 December 2026).
 */
export function defaultProfile(
  d: Pick<DesignDetail, "instances" | "defaultInstanceId">,
): Instance | undefined {
  const instances = d.instances ?? [];
  return (
    instances.find((i) => i.id === d.defaultInstanceId) ??
    [...instances].sort((a, b) => (b.downloadCount ?? 0) - (a.downloadCount ?? 0))[0]
  );
}

export function modelDetail(
  d: DesignDetail,
  opts: { maxChars?: number; profiles?: number } = {},
): ModelDetail {
  const instances = d.instances ?? [];
  const defaultId = defaultProfile(d)?.id;
  // The default first, then the most downloaded.
  const sorted = [...instances].sort(
    (a, b) =>
      Number(b.id === defaultId) - Number(a.id === defaultId) ||
      (b.downloadCount ?? 0) - (a.downloadCount ?? 0),
  );
  const originals = (d.originals ?? [])
    .map((o) => ({
      title: oneLine(o.title),
      author: o.author || undefined,
      url: o.designId ? modelUrl(o.designId) : o.link || undefined,
      model_id: o.designId || undefined,
    }))
    .filter((o) => o.title || o.url);
  const images = (d.designExtension?.design_pictures ?? []).map((p) => p.url).filter((u): u is string => !!u);
  return {
    ...modelSummary(d),
    description: opts.maxChars === 0 ? undefined : htmlToText(d.summary, opts.maxChars ?? 4000) || undefined,
    categories: d.categories?.map((c) => c.name).filter((n): n is string => !!n),
    updated: day(d.updateTime),
    remix_allowed: d.allowReCreation,
    remix_of: originals.length ? originals : undefined,
    raw_downloads: d.rawModelFileDownloadCount,
    files: fileSummaries(d.designExtension?.model_files),
    images: images.length ? images.slice(0, 12) : undefined,
    has_bom: d.designExtension?.boms_needed || undefined,
    points_price: d.pointRedeemDetail?.price || undefined,
    contest: d.contest?.contestName || undefined,
    default_profile_id: defaultId || undefined,
    profile_count: instances.length,
    profiles: sorted.slice(0, opts.profiles ?? 5).map((i) => profileSummary(i, defaultId)),
  };
}

export interface CommentSummary {
  id?: number;
  kind: "comment" | "rating";
  author?: CreatorSummary;
  text?: string;
  stars?: number;
  profile_id?: number;
  profile?: string;
  printed?: boolean;
  issues?: string[];
  images?: string[];
  likes?: number;
  replies?: number;
  created?: string;
  first_replies?: { author?: string; text?: string }[];
}

export function commentSummary(h: CommentHit, maxChars = 600): CommentSummary | undefined {
  const rating = h.ratingItem ?? undefined;
  const body: CommentBody | undefined = rating ?? h.comment ?? undefined;
  if (!body) return undefined;
  const replies = (body.instRatingReply ?? body.commentReply ?? [])
    .slice(0, 3)
    .map((r) => ({ author: oneLine((r.creator ?? r.user)?.name), text: richText(r.content, 300) }))
    .filter((r) => r.text);
  const issues = (body.lowScoreReasons ?? []).map((r) => r.reason).filter((r): r is string => !!r);
  return {
    id: body.id,
    kind: rating ? "rating" : "comment",
    author: creatorSummary(body.creator ?? body.user),
    text: richText(body.content, maxChars),
    stars: rating ? body.score : undefined,
    profile_id: rating ? body.instanceId || body.instInfo?.id || undefined : undefined,
    profile: rating ? oneLine(body.instInfo?.title) : undefined,
    printed: rating ? body.successPrinted : undefined,
    // The site lists the selectable reasons on every rating; they only apply to low scores.
    issues: rating && (body.score ?? 5) <= 3 && issues.length ? issues : undefined,
    images: body.images?.length ? body.images.slice(0, 4) : undefined,
    likes: body.likeCount,
    replies: body.replyCount,
    created: day(body.createTime),
    first_replies: replies.length ? replies : undefined,
  };
}

function clip(s: string | undefined | null, max: number): string | undefined {
  const t = s?.trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}

const LOOKS_LIKE_HTML = /<\/?[a-z][^>]*>|&(?:[a-z]+|#\d+|#x[\da-f]+);/i;

/** User text that may be HTML: tags and entities become text; plain text such as "< 5 mm" stays as it is. */
function richText(s: string | undefined | null, max: number): string | undefined {
  if (!s || !LOOKS_LIKE_HTML.test(s)) return clip(s, max);
  return htmlToText(s, max) || undefined;
}

export interface UserSummary extends CreatorSummary {
  followers?: number;
  following?: number;
  models?: number;
  level?: number;
  joined?: string;
}

export function userSummary(u: UserHit): UserSummary {
  return {
    ...creatorSummary(u),
    followers: u.fanCount,
    following: u.followCount,
    models: u.MWCount?.designCount || undefined,
    level: u.level || undefined,
    joined: day(u.createTime),
  };
}

export interface UserDetail extends UserSummary {
  bio?: string;
  links?: string[];
  official?: boolean;
  likes_received?: number;
  collections_received?: number;
  downloads_received?: number;
  prints_received?: number;
  boosts_received?: number;
  public_collections?: number;
  contest_wins?: number;
  featured_models?: number;
  pinned_models?: { id: number; title?: string; url: string }[];
}

export function userDetail(p: UserProfile): UserDetail {
  const pinned = (p.personal?.designsInfo ?? [])
    .filter((d) => d.id)
    .map((d) => ({ id: d.id!, title: oneLine(d.title), url: modelUrl(d.id!, d.slug) }));
  const links = (p.personal?.links ?? [])
    .map((l) => oneLine(typeof l === "string" ? l : undefined)?.slice(0, 300))
    .filter((l): l is string => !!l)
    .slice(0, 10);
  return {
    ...creatorSummary(p),
    followers: p.fanCount,
    following: p.followCount,
    models: p.MWCount?.designCount,
    level: p.personal?.userLevel?.level || p.level || undefined,
    bio: richText(p.personal?.bio, 1500),
    // One line each: a link with line breaks must not read as lines of the tool's own text.
    links: links.length ? links : undefined,
    official: p.isOfficial || undefined,
    likes_received: p.likeCount,
    collections_received: p.collectionCount,
    downloads_received: p.downloadCount,
    prints_received:
      (p.MWCount?.myDesignPrintCount ?? 0) + (p.MWCount?.myInstancePrintCount ?? 0) || undefined,
    boosts_received: p.boostGained,
    public_collections: p.favoritesCount,
    contest_wins: p.winContestTimes || undefined,
    featured_models: p.featuredDesignCnt || undefined,
    pinned_models: pinned.length ? pinned : undefined,
  };
}

export interface CollectionSummary {
  id: number;
  title?: string;
  url: string;
  description?: string;
  owner?: CreatorSummary;
  models?: number;
  followers?: number;
  tags?: string[];
  private?: boolean;
}

export function collectionSummary(c: CollectionHit): CollectionSummary {
  return {
    id: c.id ?? 0,
    title: oneLine(c.title),
    url: collectionUrl(c.id ?? 0, c.slug),
    description: richText(c.description, 400),
    owner: creatorSummary(c.creator),
    models: c.designCnt,
    followers: c.likeCount,
    tags: c.tags?.length ? c.tags.slice(0, 10).map((t) => oneLine(t) ?? "") : undefined,
    private: c.status === 1 || undefined,
  };
}

const CONTEST_STATUS: Record<number, string> = { 1: "upcoming", 2: "running", 3: "judging", 4: "ended" };

export interface ContestSummary {
  id: number;
  name?: string;
  url: string;
  tagline?: string;
  status?: string;
  starts?: string;
  ends?: string;
  results?: string;
  entries?: number;
  prizes?: string[];
}

export function contestSummary(c: ContestHit): ContestSummary {
  const prizes = (c.incentiveInfo ?? [])
    .filter((p) => p.reward)
    .map(
      (p) =>
        `${p.rank ? `#${p.rank}` : "Prize"}${p.count && p.count > 1 ? ` (×${p.count})` : ""}: ${p.reward}`,
    );
  return {
    id: c.id ?? 0,
    name: oneLine(c.contestName || c.theme),
    url: contestUrl(c.id ?? 0),
    tagline: richText(c.contestDesc, 300),
    status: c.status !== undefined ? (CONTEST_STATUS[c.status] ?? `status ${c.status}`) : undefined,
    starts: day(c.startTime),
    ends: day(c.endTime),
    results: day(c.publicityTime),
    entries: c.contestantsCount,
    prizes: prizes.length ? prizes.slice(0, 10) : undefined,
  };
}

/** Community posts store rich text as JSON nodes (`{content: [{type, text}]}`). */
export function postText(content: string | undefined | null, maxChars = 800): string | undefined {
  if (!content) return undefined;
  let text = content;
  try {
    const parsed = JSON.parse(content) as { content?: { text?: string }[] };
    if (Array.isArray(parsed?.content)) text = parsed.content.map((n) => n.text ?? "").join("");
  } catch {
    /* plain text */
  }
  return clip(text.replace(/\n{3,}/g, "\n\n"), maxChars);
}

export interface PostSummary {
  id: number;
  url: string;
  author?: CreatorSummary;
  title?: string;
  text?: string;
  images?: string[];
  model?: { id: number; title?: string; url: string };
  likes?: number;
  comments?: number;
  published?: string;
}

export function postSummary(p: PostBody, maxChars = 800): PostSummary {
  return {
    id: p.id ?? 0,
    url: postUrl(p.id ?? 0),
    author: creatorSummary(p.user),
    title: oneLine(p.title),
    text: postText(p.content, maxChars),
    images: p.images?.length ? p.images.slice(0, 4) : undefined,
    model: p.design?.id
      ? { id: p.design.id, title: oneLine(p.design.title), url: modelUrl(p.design.id, p.design.slug) }
      : undefined,
    likes: p.likeCount,
    comments: p.commentCount,
    published: day(p.publishTime),
  };
}
