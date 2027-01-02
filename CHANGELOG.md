# Changelog — MakerWorld MCP V2

## Unreleased

### Manage print profile visibility and order (`manage_print_profile`)

- Added `manage_print_profile` (dedicated tool without an `outputSchema`, keeping `tools/list` output schema ceilings unchanged) for direct changes on published print profiles:
  - `set_visibility` (`profile_id`, `visibility: "public" | "private"`, optional `design_id`): works on the account's own profiles only (other people's profiles are refused, also on an own model), verifies the profile against a fresh `GET /design-service/design/{id}` or the account's first 200 published profiles, skips no-op calls (`status: 1` / `status: 3`), confirms with the user, and calls `PUT /design-service/my/instance/{id}/online` or `offline`.
  - `reorder` (`design_id`, `profile_ids`): rejects duplicates, unknown ids, and missing profiles from the model, skips no-op calls, shows the numbered new order with profile titles for confirmation, and calls `PUT /design-service/design/{id}/instancesOrder`.
  - Both read the model fresh instead of from the 5-minute cache, so a change made on the website in the meantime is seen.
- Added `UNCHECKED-003` (`docs/makerworld/unverified.md`): an actual `reorder` has not been run live yet.
- Added `QUIRK-014` (`docs/makerworld/quirks.md`) documenting offline print profile `status: 3` behavior and new request snapshots `set profile visibility` and `reorder print profiles` (`test/integration/payload-snapshots.test.ts`).

## 1.3.0 — 2026-12-31

`publish_model` can now edit models that are already published. Changes are collected in a private edit draft and go to MakerWorld's review only after the user confirms.

### Edit published models (`publish_model`)

- `edit_published` (`design_id`) opens the edit draft of a published model of the signed-in account and saves changes to it: title, description, category, tags, license, visibility and cover, and photos, renders and raw model files, which can be added, removed or replaced. Print profiles stay as they are. While the draft is in review it refuses to save and points to `withdraw_draft`: MakerWorld would accept such changes, and they could go live without the user having confirmed them.
- `submit` with `draft_id` and `design_id` shows what the edited model contains, asks the user and hands the draft to MakerWorld's review. The public page stays unchanged until MakerWorld approves the edit.
- `withdraw_draft` pulls a submitted draft back out of review.
- `delete_draft` with `draft_id` and `design_id` discards an edit draft after confirmation; the published model is not touched.
- `submit` and `delete_draft` without `design_id` recognise an edit draft and ask for it. `update_draft` refuses an edit draft before anything is uploaded and points to `edit_published`: MakerWorld's older draft endpoint answers without the files and pictures of such a draft, and saving that answer could empty it.
- New request snapshots: `edit published model`, `submit published edit`, `withdraw draft` and `delete published edit`. The existing ones are unchanged.

### Fixes

- A failed upload no longer puts the signed upload address into the error message.
- `publish_model` uploads exactly the file it checked: symbolic links are resolved once, and the file a link points to must have an accepted extension too. On Windows, upload folders are compared without regard to case.

### Project

- `CLAUDE.md` is now `AGENTS.md`, which other coding agents read as well.
- New notes on MakerWorld's edit drafts: QUIRK-008 to QUIRK-012; LIMIT-005 now covers the limits for edited models.
- `@modelcontextprotocol/server` 2.6.0.

## 1.2.0 — 2026-12-20

`publish_model` uploads only from the download folder unless `MW_UPLOAD_DIR` names other folders. Replies and confirmations check what they are about, and more text written by MakerWorld users is marked as such.

### Uploads only from the download folder by default

- `publish_model` now uploads files only from `MW_UPLOAD_DIR`, and without it from the download folder (`MW_DOWNLOAD_DIR`, default `~/Downloads/makerworld`). Before, an unset `MW_UPLOAD_DIR` allowed any file on the computer with an accepted extension (model formats, ZIP, pictures). A model following instructions planted in MakerWorld content could then upload such files, for example private photos, to a draft without asking. **To keep the old behaviour**, set `MW_UPLOAD_DIR=/` (on Windows a drive root such as `C:\`), or list the folders your models and photos are in. The Claude Desktop extension's *Upload folder* field works the same way.

### Replies and confirmations

- `post_comment` with `reply_to` checks that the comment belongs to the given model before it asks the user. The reply call takes only the comment id, so a wrong `model` used to name one model in the confirmation while the reply appeared under another. Now a comment that is not on the model is refused. A comment that is not among the 120 comments the tool reads (4 pages, like `list_comments`) is named as unchecked in the confirmation. A found comment is shown with its author and a short excerpt. Request snapshot `reply`: one more read (`GET /comment-service/commentandrating`) before the unchanged reply call.
- `delete_comment` refuses a `rating_id` the account does not have, instead of asking about a rating it cannot show. `rate_print_profile`, `delete_comment`, `save_to_collection` and `manage_collection` now say when an id lies beyond the 200 ratings or 100 collections they read, instead of saying the account has none.

### Text written by MakerWorld users

- `get_user` marks the whole profile as user content (name, links and pinned models, not only the bio), and keeps each link on one line: a link with line breaks could pass as lines of the tool's own text.
- `get_print_profile` marks the profile, its plates, its uploader and the model title; `get_contest` marks the awarded models; `download_model` shortens model and profile titles to one line and marks them.
- Replies in `list_comments` stay indented after a line break, so they cannot pose as a comment entry of their own.
- The "Similar" handles in the error for an unknown handle are shortened and marked.

### Fixes

- No `next_offset` beyond 10,000, the highest offset the list tools accept.
- User ids are checked like model ids: `0` and numbers beyond the safe integer range are refused before a request.
- `id` of models and `profile_id` of print profiles are optional in the output schemas, like every other field.

### Project

- CI no longer tests on macOS. GitHub's macOS runners were often not available; on `main`, where runs wait for each other, a macOS job waiting for a runner held up every later run. Linux and Windows on Node 22 and 24 stay required.
- `@modelcontextprotocol/server` 2.5.0.

## 1.1.1 — 2026-12-03

Several MCP clients on one computer now respect MakerWorld's rate limit together: after HTTP 429 every server process pauses, not only the one that got the answer.

### Rate limits across clients

- The pause after MakerWorld answers HTTP 429 now holds for every server process on the computer, not only the one that got the answer. Each MCP client (Claude Desktop, every Claude Code session, Cursor …) starts its own server, and MakerWorld blocks the whole IP address: before, the other processes kept sending and could extend the block. The pause is kept in `ratelimit.json` next to the stored token (`MW_CONFIG_DIR`), which holds only the time the pause ends; a missing, broken or unwritable file changes nothing. The budget per minute stays per process.

### Project

- CI tests macOS once (Node 24) and no longer requires it: GitHub's macOS runners were often not available, which turned runs red without a step having run. Linux and Windows on Node 22 and 24 stay required.
- The public live checks (`npm run e2e`) run once a week on the maintainer's computer as an early warning for API changes (docs/development.md).

## 1.1.0 — 2026-12-02

Tools now reject arguments they do not know instead of ignoring them. The requests of the changing tools are pinned by tests, what is known about MakerWorld's API is collected in `docs/makerworld/`, and the README shows the new install options.

### Unknown arguments are reported

- Every tool rejects arguments it does not know, before anything is sent to MakerWorld: `search_models {query: "clip", limt: 3}` now answers `unknown argument "limt" (it would be ignored). Did you mean "limit"?`. Before, such an argument was dropped without a word and the call ran without it. The tool list is unchanged.

### Tests and documentation

- Payload snapshots: known-good calls of the tools that change something (likes, follows, collections, comments, ratings, drafts) run against the fake API, and the requests they send are pinned in `test/integration/payload-snapshots.test.ts`. A change that should leave the live-checked requests alone now fails when it does not.
- `docs/makerworld/` collects what is known about MakerWorld's undocumented API as numbered entries: quirks, bugs, API gaps, limits and calls that were never checked live. A test checks their format.
- README: npm, MCP Registry and Glama badges; buttons for the Claude Desktop extension, Cursor and VS Code; the extension first in the Quickstart; setup for Windsurf, Codex and Goose; example prompts as a table.

## 1.0.1 — 2026-12-02

Security fixes from an audit of the local server: uploads can be limited to chosen folders, and confirmations show exactly what they are about.

### Security

- New setting `MW_UPLOAD_DIR` (also in the Claude Desktop extension): `publish_model` uploads files only from these folders. Symbolic links that point out of them are refused. Unset, any file with an accepted extension can be uploaded, as before.
- Submitting a draft for publication names every model file, photo and render in the confirmation, not only how many there are.
- Confirmation dialogs show model, profile, collection and draft titles on one line and at most 100 characters, so a title written by someone else cannot reword the question.
- Release workflow: no stored Git credentials in any job, and no dependency install scripts in the jobs that publish to npm or upload the extension.
- SECURITY.md describes `publish_model`: which local files it reads, `MW_UPLOAD_DIR`, and the confirmation before publishing.

## 1.0.0 — 2026-12-02

First release on npm and in the MCP Registry: `npx -y makerworld-mcp` starts the server, and the Claude Desktop extension (`makerworld-mcp.mcpb`) stays attached to the GitHub release. Adds publishing your own models (`publish_model`) and fixes what a full test against a live account found.

### Fixed

- `rate_print_profile` keeps the text and print result of a changed rating unless new ones are given (it used to publish an empty review), and refuses a `rating_id` that belongs to another profile than `profile_id`.
- List tools no longer repeat items on the next page when MakerWorld returns unusable hits; without a total, a full page offers a next one.
- A request waiting for its turn is no longer sent after another one was rate-limited; a cancelled wait gives its slot back; the pause after HTTP 429 stays between 5 seconds and 15 minutes.
- `download_model`'s "Did you mean" hint, `get_print_profile` with an unknown profile in the URL (no silent fallback), `description_chars: 0`, and `manage_collection` deleting an unknown or the default collection.
- Signing in with `makerworld-mcp login` works: sending the e-mail code answers with an empty body, which was taken for a block page. Ctrl+D at a prompt now ends the sign-in with exit code 1.
- `download_model` without a profile, `get_print_profile` and `get_model` use the most downloaded print profile when the model's default one is no longer listed (model 40146); the download used to fail.
- `list_comments` shows who wrote a comment and its replies (MakerWorld names them in another field than for ratings).
- `browse_models` opens "Following" as the account's following feed; "For You" is no longer offered, since MakerWorld answers it with no models.
- `search_models` takes `nozzle_mm` as a number (0.4) as well as text; pending ratings no longer show the date 1970-01-01.
- `delete_comment` warns that a deleted rating cannot be given again for that print profile.
- Checked against a live account: every tool, the sign-in and the downloads, including replies and creating, changing and deleting ratings.

### Security and robustness

- Downloads never overwrite an existing file unless asked, also when the same file is downloaded twice at once; a stalled file server is given up after 60 seconds; file names are cut to 200 bytes with the extension kept and avoid Windows device names.
- User text: titles, names and tags are kept on one line, every list and `get_model` mark their text as user content, comments, bios and collection and contest texts in HTML become text, and very long HTML no longer blocks the server.
- `follow_user` follows an exact handle only. `MW_API_URL` accepts `https://` or `http://localhost` only, since the token goes with every request. The token file is written with owner-only permissions from the start.
- File system errors of downloads name `MW_DOWNLOAD_DIR` as the fix.

### Added

- `whoami` says until when a stored sign-in is valid; `makerworld-mcp status` checks the token with MakerWorld (exit code 1 when it is refused).
- `delete_comment` shows the rating it is about to take back.
- Resource template `makerworld://users/{uid}`.
- `publish_model` (account): creates a private draft from local model files, a cover, photos of the print and renders; changes a draft and adds files (`update_draft`); hands a complete draft to MakerWorld's review (`submit`, asks for confirmation); deletes a draft (`delete_draft`, asks for confirmation). Submitting needs at least 3 real photos of a printed copy, as MakerWorld does; renders are a separate input and never count as photos.
- Tried live: uploading, creating and saving a draft, and deleting it. Submitting has not been tried live yet.

### Project

- CI tests Node 22 and 24 on Linux, Windows and macOS and checks the npm package contents, production dependencies and `server.json`; a release run stops on an "unreleased" CHANGELOG heading and publishes only from a release tag.
- About 40 more tests (cache, cancellation, client failures, confirmation dialogs, a stdio smoke test of the command); coverage thresholds raised.
- README: client configs for VS Code and Cursor, troubleshooting.

### Known limits

- Submitting a draft for publication (`publish_model` with `submit`) sends the requests the website sends, read from its code, and was checked against a fake API only.
- MakerWorld has no public API; the server uses the website's, which can change without notice. MakerWorld limits requests per IP address, so the server paces its requests and caches answers.

## 0.2.0 — 2026-12-02

First release, on GitHub only: the Claude Desktop extension (`makerworld-mcp.mcpb`) is attached to the release. Not on npm or in the MCP Registry yet, so `npx makerworld-mcp` does not work yet. Version 0.1.0 was never released. The server runs on the user's computer over stdio.

### Public tools (no account)

- Find models: `search_models` with MakerWorld's own filters (printer, print time, filament weight, license, category, time range, sort order), `browse_models` for homepage sections such as Trending, `list_categories`.
- Inspect a model: `get_model` (description, license, files, images, print profiles), `get_print_profile` (plates, filaments, slicer settings, rating distribution), `list_related_models` (similar models and remixes), `list_comments` (comments and ratings with reported print issues).
- People and collections: `get_user`, `list_user_models`, `search_users`, `get_collection`, `search_collections`.
- Contests and community: `list_contests`, `get_contest`, `search_posts`.
- Resource template `makerworld://models/{id}`; prompts `find_model` and `review_model`.

### Account tools

- `makerworld-mcp login` signs in with the e-mail code of the Bambu Lab account and stores the token for the user only; `logout` and `status` manage it. `MAKERWORLD_TOKEN` takes a token from the browser session instead.
- Reading: `whoami`, `list_my_models` (published, drafts, print profiles), `list_my_library` (likes, collections, history, following feed, ratings).
- `download_model` saves a print profile's 3MF or one of the creator's model files below the download folder. Files come from Bambu Lab's file servers only and are limited in size.
- Library: `like_model`, `save_to_collection`, `manage_collection`, `follow_user`.
- Public writing, after the user's confirmation: `post_comment`, `rate_print_profile`, `delete_comment`.

### Known limits

- Likes, follows, collections and posting and deleting a comment were checked against a live account, like reading and downloading. Replies and ratings send the requests the website sends, read from its code, and were checked against a fake API only.
- The e-mail code sign-in follows the community documentation of the Bambu Lab account API and was not run against a live account. The token of the browser session works in any case.
- Publishing models (drafts, file and image upload) is not part of this version.
- MakerWorld limits requests per IP address. The server paces its requests (at most 30 per minute by default) and caches answers.
- Local only on purpose: no HTTP transport and no hosted server. All users of a shared server would share that request limit, and it could not offer the account tools.
