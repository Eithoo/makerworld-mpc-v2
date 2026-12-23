# API gaps

Things the API cannot read or change although the website or the app suggests it should.
Format: [README](README.md#entry-format).

### API-001 No known endpoint for the "For You" section

- **Area:** search · **Status:** open · **Evidence:** live, bundle · **Last verified:** 2026-12-02 (v1.0.0)
- **Wanted:** The personal recommendations the website shows as "For You".
- **Today:** The homepage section endpoint answers with no models for it (QUIRK-004), and no other endpoint for it was found in the website's code.
- **Server handling:** `browse_models` does not offer the section (`src/tools/discovery.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0

### API-002 A deleted rating cannot be given again

- **Area:** ratings · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Wanted:** Rate a print profile again after the account's rating of it was deleted.
- **Today:** After `DELETE` of a rating, MakerWorld offers no new rating for that print profile.
- **Server handling:** `delete_comment` with `rating_id` asks for confirmation and says that the rating cannot be given again; `rate_print_profile` changes an existing rating instead (`src/tools/community.ts`).
- **Reported:** no
- **Sources:** CHANGELOG 1.0.0 · `AGENTS.md`
