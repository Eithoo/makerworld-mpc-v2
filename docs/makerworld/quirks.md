# Quirks

Behaviour that is probably intended but surprising. **Reported** is `n/a` for behaviour that is
clearly intended and `no` where Bambu Lab might want to change it. Format:
[README](README.md#entry-format).

### QUIRK-001 Reads right after a change show the old state

- **Area:** library · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** After a like, follow or collection change, the read endpoints keep showing the old state (`hasLike`, `isFollowed`, counts) for a few seconds. A check right after a write is not a reliable test.
- **Server handling:** Tools report the change from the request they sent, not from a new read, and say that MakerWorld shows it with a delay. Answers cached before the change are dropped (`src/tools/library.ts`, `src/mw/client.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### QUIRK-002 Comments name their author in `user`, ratings in `creator`

- **Area:** comments · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** The comment and rating list (`/comment-service/commentandrating`) mixes both kinds; a comment carries its author in `user`, a rating in `creator`.
- **Server handling:** The mappers read `creator` and fall back to `user` (`src/mw/mappers.ts`).
- **Reported:** n/a
- **Sources:** `test/fixtures/data.ts`

### QUIRK-003 Pending ratings carry the date 1970-01-01

- **Area:** ratings · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** Print profiles that wait for the account's rating (`/comment-service/rating/my`) have the timestamp 1970-01-01 instead of no date.
- **Server handling:** Dates on 1970-01-01 are treated as missing (`src/mw/mappers.ts`).
- **Reported:** no
- **Sources:** `test/unit/mappers.test.ts`

### QUIRK-004 The personal homepage sections answer with no models

- **Area:** search · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** The homepage navigation lists "Following" and "For You", but asking the section endpoint for them answers with no models, also with a token.
- **Server handling:** `browse_models` opens "Following" as the account's following feed and leaves "For You" out (API-001) (`src/tools/discovery.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### QUIRK-005 Most changing calls answer 200 with an empty body

- **Area:** api · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** Like, unlike, unfollow, collection changes, deleting a comment and sending the sign-in code answer 200 with an empty body. Exceptions: follow (`{needSubscriptionToast}`), a model's collection membership (`{total}`), creating a collection (`{id, favorites}`) and posting a comment (the whole comment).
- **Server handling:** The client accepts an empty body as success (`src/mw/client.ts`); the payload snapshots pin the requests (`test/integration/payload-snapshots.test.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### QUIRK-006 Collection status 1 is private, 2 is public

- **Area:** collections · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** Collections have a numeric `status`; an anonymous visitor sees only those with 2.
- **Server handling:** `manage_collection` maps `private: true` to 1 and creates public collections (2) by default (`src/tools/library.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### QUIRK-007 A draft without photos has no `realPictures` field

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Observed:** Reading a draft that has no real photos returns no `realPictures` field at all, not an empty list.
- **Server handling:** Missing picture lists count as empty, and saving sends the whole form with all lists (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### QUIRK-008 v3 draft details wrap the payload under `draftInfo`

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-23 (v1.3.0)
- **Observed:** `GET /design-service/my/draft/detail/{id}` returns `{ draftInfo: { draftId, designId, modelId, version: 3, draftExtInfo } }`, unlike v2 `GET /design-service/my/draft/{id}` which returns the draft fields at the top level.
- **Server handling:** `draftDetail` unwraps `draftInfo` when present (`src/mw/client.ts`).
- **Reported:** n/a
- **Sources:** `test/fixtures/publish.ts`

### QUIRK-009 Existing `realPictures` on published-model edit drafts use `isRealLifePhoto: 0`

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-23 (v1.3.0)
- **Observed:** When opening an `editDesign` draft on a published model, `draftExtInfo.modelBaseInfo.realPictures` items come back with `isRealLifePhoto: 0`, whereas newly uploaded photos send `1` and renders send `-1`.
- **Server handling:** Untouched `realPictures` entries keep their existing flags so editing a published model does not misclassify them (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** `test/fixtures/publish.ts`

### QUIRK-010 Submitting a published-model edit enters moderation (`Reviewing`)

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-30 (v1.3.0)
- **Observed:** Submitting an `editDesign` draft via `POST /design-service/my/draft/{id}/submit` returns HTTP 200 and moves the draft to `Reviewing`; the public `GET /design-service/design/{id}` stays unchanged until MakerWorld's review approves it. Calling `POST /design-service/my/draft/{id}/withdraw` + `DELETE` cancels the pending review without affecting the live model. While the draft is `Reviewing` (`status: 10`), `POST /design-service/update/design/v3/draft` still answers HTTP 200.
- **Server handling:** `publish_model` states clearly that submitted edits enter review, refuses to save edits while the draft is in review and offers `withdraw_draft` (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** `test/integration/publish-tools.test.ts`

### QUIRK-011 `/my/design/{id}/modelfile` answered 403 for a Bearer client

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-23 (v1.3.0)
- **Observed:** Calling `GET /design-service/my/design/{id}/modelfile` with a valid Bearer token returned HTTP 403 (`{ code: -1 }`) on an owned model while v3 draft detail endpoints succeeded.
- **Server handling:** Published-model file edits read `draftExtInfo.modelAssets.originModelFiles` from `GET /design-service/my/draft/detail/{id}` instead (`src/tools/publish.ts`).
- **Reported:** no
- **Sources:** `src/tools/publish.ts`

### QUIRK-012 `GET /my/draft/{id}` returns a stripped v2-shaped payload for a v3 edit draft

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-30 (v1.3.0)
- **Observed:** Calling the v2 endpoint `GET /design-service/my/draft/{id}` on an open v3 `editDesign` draft returns HTTP 200 with a v2-shaped object where `designId` is populated, while `draftExtInfo` and `realPictures` are absent and `license`, `modelSource`, `modelFiles`, and `designPictures` are empty.
- **Server handling:** When `submit` or `delete_draft` is called without `design_id`, `publish_model` checks for this stripped/linked shape via `GET /design-service/my/draft/detail/{id}` and asks the caller to pass `design_id` instead of taking the v2 path; `update_draft` does the same check and points to `edit_published` (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** `src/tools/publish.ts`

### QUIRK-013 Plain v2 drafts have `draftExtInfo` in `draft/detail` too

- **Area:** drafts · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-31 (v1.3.0)
- **Observed:** `GET /design-service/my/draft/detail/{id}` on a plain v2 draft of a new model returns HTTP 200 with `designId: 0`, `version: 0` and a `draftExtInfo` whose `otherInfo.draftType` is `newDesign`. Only `designId` and `draftType` (`editDesign`) tell an edit draft apart. How the v2 read looks for a new model's draft with `version: 3` was not checked.
- **Server handling:** `publish_model` takes a draft for an edit draft by `designId` or `draftType`, not by `draftExtInfo`. To be safe, `update_draft` also refuses a `version: 3` draft whose v2 read has no license and no model files, and points to the website (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** `test/fixtures/publish.ts`

### QUIRK-014 Hidden print profiles report `status: 3` to the owner and disappear for anonymous reads

- **Area:** profiles · **Status:** open · **Evidence:** live · **Last verified:** 2027-01-01 (unreleased)
- **Observed:** Calling `PUT /design-service/my/instance/{id}/offline` (`{ id }`) sets the profile's `status` from `1` to `3`. While offline, authenticated `GET /design-service/design/{id}` and `GET /design-service/my/instance/published` still include the profile with `status: 3`, while anonymous `GET /design-service/design/{id}` omits it. `PUT /design-service/my/instance/{id}/online` (`{ id }`) restores `status: 1`. On a single-profile model, `GET /design-service/design/{id}` reported `isDefault: false` while `GET /design-service/my/instance/published` reported `isDefault: true`.
- **Server handling:** `manage_print_profile` (`set_visibility`) reads the model fresh and checks `status === 1` / `status === 3` before confirming or calling MakerWorld, returning early when already in the requested state (`src/tools/profiles.ts`).
- **Reported:** n/a
- **Sources:** `src/tools/profiles.ts` · `test/integration/profile-tools.test.ts`
