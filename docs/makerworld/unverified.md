# Unverified calls

Calls and fields the server uses that were read from the website's code but never run against a
real account. They are the first candidates for the next live check (with the maintainer's
go-ahead; see [Checking entries live](README.md#checking-entries-live)). Format:
[README](README.md#entry-format).

### UNCHECKED-001 Submitting a draft for review

- **Area:** drafts · **Status:** unconfirmed · **Evidence:** bundle · **Last verified:** never
- **Call:** `POST /design-service/my/draft/{id}/submit` with `{}` hands a saved draft to MakerWorld's review and makes it public afterwards.
- **How to check:** Needs a draft with at least three real photos of a print the account owner made. Submit it with `publish_model` (`action: "submit"`), then check that it appears under `list_my_models` and on the website.
- **Server handling:** `publish_model` submits only after confirmation and only when the draft has everything the website asks for (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### UNCHECKED-002 Reading `realPictures` back from a draft

- **Area:** drafts · **Status:** unconfirmed · **Evidence:** bundle · **Last verified:** never
- **Call:** `GET /design-service/my/draft/{id}` returns the real photos as `realPictures` with `isRealLifePhoto: 1`.
- **How to check:** Add real photos to a test draft with `publish_model` (`update_draft`), read it back and compare; delete the draft afterwards.
- **Server handling:** Photos are read from `realPictures` and from pictures marked `isRealLifePhoto` in the other list (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### UNCHECKED-003 Deleting or removing a published print profile

- **Area:** profiles · **Status:** unconfirmed · **Evidence:** bundle · **Last verified:** never
- **Call:** `DELETE /design-service/my/instance/{id}` (`{ id }`) deletes the caller's own print profile; `PUT /design-service/my/instance/{id}/offlineByAuthor` (`{}`) removes another user's print profile from the caller's model.
- **How to check:** Create a disposable test profile on a throwaway published model (wait for review approval if needed), call `manage_print_profile` (`action: "delete"`), and check `get_model` that it disappears.
- **Server handling:** Both actions require explicit confirmation (`manage_print_profile` with `third_party: true` choosing `offlineByAuthor`) (`src/tools/profiles.ts`).
- **Reported:** n/a
- **Sources:** `src/mw/client.ts`

### UNCHECKED-004 Adding or editing a community print profile on another creator's model (`newInstance` / `editInstance`)

- **Area:** profiles · **Status:** unconfirmed · **Evidence:** bundle · **Last verified:** never
- **Call:** `POST /design-service/generate/design/modelid` + `POST /design-service/create/design/v3/draft` (`draftType: "newInstance"`) adds a profile to another creator's model; `POST /design-service/edit/my/design/draft` (`draftType: "editInstance"`) opens an existing community profile for editing.
- **How to check:** From a second test account, add and edit a profile on the throwaway model (`submit: false`), inspect the returned `draft_id`, and delete the draft afterwards.
- **Server handling:** `manage_print_profile` uses `newInstance` / `editInstance` when `designCreator.uid` differs from the signed-in user (`src/tools/profiles.ts`).
- **Reported:** n/a
- **Sources:** `src/tools/profiles.ts`
