/** Text views of the summaries: what a model reads when a client shows no structured content. */
import type {
  CollectionSummary,
  CommentSummary,
  ContestSummary,
  CreatorSummary,
  ModelDetail,
  ModelSummary,
  PostSummary,
  ProfileDetail,
  ProfileSummary,
  UserDetail,
  UserSummary,
} from "../mw/mappers.js";
import { oneLine } from "../mw/mappers.js";
import { bullet, n, UNTRUSTED } from "./util.js";

const by = (c: CreatorSummary | undefined) =>
  c ? ` by ${c.name ?? "unknown"}${c.handle ? ` (@${c.handle})` : c.uid ? ` (uid ${c.uid})` : ""}` : "";

const stats = (m: ModelSummary) =>
  [
    m.license,
    m.downloads !== undefined && `${n(m.downloads)} downloads`,
    m.prints !== undefined && `${n(m.prints)} prints`,
    m.likes !== undefined && `${n(m.likes)} likes`,
    m.created,
    m.flags?.join(", "),
  ]
    .filter(Boolean)
    .join(" · ");

export function modelLine(m: ModelSummary, index?: number): string {
  const head = `${index !== undefined ? `${index}. ` : ""}${m.title || "(untitled)"} — id ${m.id}${by(m.creator)}`;
  return `${head}\n   ${stats(m)}\n   ${m.url}`;
}

export function modelList(models: ModelSummary[], offset = 0): string {
  return models.map((m, i) => modelLine(m, offset + i + 1)).join("\n");
}

export function profileLine(p: ProfileSummary): string {
  const filaments = p.filaments
    ?.map((f) => [f.type, f.color, f.grams && `${f.grams} g`].filter(Boolean).join(" "))
    .join(", ");
  const facts = [
    p.printer,
    p.print_time,
    p.weight_g && `${p.weight_g} g`,
    p.plates && p.plates > 1 && `${p.plates} plates`,
    filaments,
    p.needs_ams && "needs AMS",
    p.rating !== undefined && `★ ${p.rating} (${n(p.ratings)})`,
    p.downloads !== undefined && `${n(p.downloads)} downloads`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${p.title ?? "(untitled profile)"} — profile ${p.profile_id}${p.is_default ? " (default)" : ""}${by(p.by)}\n   ${facts}`;
}

export { UNTRUSTED } from "./util.js";

export function modelText(m: ModelDetail): string {
  const lines = [
    // Title, tags, file notes and remix titles below are user content as much as the description.
    `Model ${UNTRUSTED}:`,
    `${m.title || "(untitled)"} — id ${m.id}${by(m.creator)}`,
    m.url,
    "",
    bullet([
      m.license && `License: ${m.license}${m.remix_allowed === false ? " (remixes not allowed)" : ""}`,
      `Downloads ${n(m.downloads)} · prints ${n(m.prints)} · likes ${n(m.likes)} · saved ${n(m.collections)} · comments ${n(m.comments)}`,
      m.created &&
        `Published ${m.created}${m.updated && m.updated !== m.created ? `, updated ${m.updated}` : ""}`,
      m.categories?.length && `Category: ${m.categories.join(" › ")}`,
      m.tags?.length && `Tags: ${m.tags.join(", ")}`,
      m.flags?.length && `Flags: ${m.flags.join(", ")}`,
      m.points_price && `Costs ${n(m.points_price)} points to download`,
      m.contest && `Contest entry: ${m.contest}`,
      m.remix_of?.length &&
        `Remix of: ${m.remix_of.map((o) => [o.title, o.author && `by ${o.author}`, o.url].filter(Boolean).join(" ")).join("; ")}`,
      m.has_bom && "Needs extra parts (bill of materials on the model page)",
      (m.liked || m.collected) &&
        `You: ${[m.liked && "liked", m.collected && "saved"].filter(Boolean).join(", ")}`,
    ]),
  ];
  if (m.description) lines.push("", `Description ${UNTRUSTED}:`, m.description);
  if (m.files?.length)
    lines.push(
      "",
      `Model files (${m.files.length}):`,
      bullet(m.files.slice(0, 30).map((f) => [f.name, f.size, f.note].filter(Boolean).join(" · "))),
      m.files.length > 30 ? `… and ${m.files.length - 30} more` : "",
    );
  if (m.profiles?.length)
    lines.push(
      "",
      `Print profiles (${m.profiles.length} of ${m.profile_count ?? m.profiles.length}):`,
      m.profiles.map((p, i) => `${i + 1}. ${profileLine(p)}`).join("\n"),
    );
  if (m.images?.length) lines.push("", `Images: ${m.images.slice(0, 4).join(" ")}`);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function profileText(p: ProfileDetail, modelTitle: string | undefined): string {
  const model = oneLine(modelTitle);
  const lines = [
    // Profile and plate names, the uploader and the model title are user content like the notes.
    `Print profile ${UNTRUSTED}:`,
    profileLine(p),
    model ? `   Model: ${model}` : "",
    "",
    bullet([
      p.also_fits?.length && `Also sliced for: ${p.also_fits.join(", ")}`,
      p.settings &&
        `Settings: ${[
          p.settings.layer_height && `layer ${p.settings.layer_height} mm`,
          p.settings.wall_loops && `${p.settings.wall_loops} walls`,
          p.settings.infill && `infill ${p.settings.infill}`,
        ]
          .filter(Boolean)
          .join(", ")}`,
      p.file_size && `3MF size: ${p.file_size}`,
      p.prints !== undefined && `Prints: ${n(p.prints)}`,
      p.rating_distribution &&
        `Ratings: ${Object.entries(p.rating_distribution)
          .sort(([a], [b]) => Number(b) - Number(a))
          .map(([stars, count]) => `${stars}★ ${n(count)}`)
          .join(", ")}`,
      p.published && `Published ${p.published}`,
    ]),
  ];
  if (p.plate_details && p.plate_details.length > 1)
    lines.push(
      "",
      "Plates:",
      bullet(
        p.plate_details.map((pl) =>
          [
            `Plate ${pl.index ?? "?"}${pl.name ? ` "${pl.name}"` : ""}`,
            pl.print_time,
            pl.weight_g && `${pl.weight_g} g`,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
    );
  if (p.description) lines.push("", `Notes ${UNTRUSTED}:`, p.description);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function commentLine(c: CommentSummary, index: number): string {
  const head = [
    c.kind === "rating" ? `★ ${c.stars ?? "?"}` : "Comment",
    c.author?.name && `by ${c.author.name}`,
    c.created,
    c.profile && `profile "${c.profile}"`,
    c.printed === false && "not printed successfully",
    c.likes ? `${n(c.likes)} likes` : "",
    c.replies ? `${n(c.replies)} replies` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [
    c.text ? `   ${c.text.replace(/\n/g, "\n   ")}` : "",
    c.issues?.length ? `   Issues: ${c.issues.join(", ")}` : "",
    c.images?.length ? `   Photos: ${c.images.length}` : "",
    ...(c.first_replies ?? []).map(
      (r) => `   ↳ ${r.author ?? "reply"}: ${(r.text ?? "").replace(/\n/g, "\n     ")}`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
  return `${index}. ${head}${c.id ? ` (id ${c.id})` : ""}${body ? `\n${body}` : ""}`;
}

export function userLine(u: UserSummary, index?: number): string {
  const facts = [
    u.followers !== undefined && `${n(u.followers)} followers`,
    u.models !== undefined && `${n(u.models)} models`,
    u.verified && "verified",
    u.joined && `joined ${u.joined}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${index !== undefined ? `${index}. ` : ""}${u.name ?? "(unnamed)"}${u.handle ? ` (@${u.handle})` : ""} — uid ${u.uid ?? "?"}\n   ${facts}${u.url ? `\n   ${u.url}` : ""}`;
}

export function userText(u: UserDetail): string {
  const lines = [
    // Name, links and pinned model titles are written by the user as much as the bio.
    `Profile ${UNTRUSTED}:`,
    `${u.name ?? "(unnamed)"}${u.handle ? ` (@${u.handle})` : ""} — uid ${u.uid ?? "?"}`,
    u.url ?? "",
    "",
    bullet([
      [u.official && "Official account", u.verified && "verified", u.level && `level ${u.level}`]
        .filter(Boolean)
        .join(" · "),
      `Followers ${n(u.followers)} · following ${n(u.following)} · models ${n(u.models)} · public collections ${n(u.public_collections)}`,
      `Received: ${n(u.downloads_received)} downloads · ${n(u.prints_received)} prints · ${n(u.likes_received)} likes · ${n(u.boosts_received)} boosts`,
      u.contest_wins && `Contest wins: ${u.contest_wins}`,
      u.links?.length && `Links: ${u.links.join(" ")}`,
      u.pinned_models?.length &&
        `Pinned models: ${u.pinned_models.map((m) => `${m.title ?? "model"} (id ${m.id})`).join("; ")}`,
    ]),
  ];
  if (u.bio) lines.push("", `Bio ${UNTRUSTED}:`, u.bio);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function collectionLine(c: CollectionSummary, index?: number): string {
  const facts = [
    c.models !== undefined && `${n(c.models)} models`,
    c.followers !== undefined && `${n(c.followers)} followers`,
    c.private && "private",
  ]
    .filter(Boolean)
    .join(" · ");
  return `${index !== undefined ? `${index}. ` : ""}${c.title ?? "(untitled)"} — collection ${c.id}${by(c.owner)}\n   ${facts}\n   ${c.url}`;
}

export function contestLine(c: ContestSummary, index?: number): string {
  const facts = [
    c.status,
    c.starts && c.ends && `${c.starts} to ${c.ends}`,
    c.entries !== undefined && `${n(c.entries)} entries`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${index !== undefined ? `${index}. ` : ""}${c.name ?? "(unnamed contest)"} — contest ${c.id}\n   ${facts}${c.tagline ? `\n   ${c.tagline}` : ""}\n   ${c.url}`;
}

export function postLine(p: PostSummary, index?: number): string {
  const facts = [
    p.published,
    p.likes !== undefined && `${n(p.likes)} likes`,
    p.comments !== undefined && `${n(p.comments)} comments`,
    p.images?.length && `${p.images.length} images`,
    p.model && `about model ${p.model.id}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const text = p.text ? `\n   ${p.text.replace(/\n/g, "\n   ")}` : "";
  return `${index !== undefined ? `${index}. ` : ""}${p.title ?? "Post"} — post ${p.id}${by(p.author)}\n   ${facts}${text}\n   ${p.url}`;
}
