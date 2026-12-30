# Limits

Rate limits, bot protection, sign-in restrictions, upload and size limits. MakerWorld documents
none of them; each entry says how it was found. Format: [README](README.md#entry-format).

### LIMIT-001 About 30 requests in half a minute block the IP address for minutes

- **Area:** api · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Limit:** A burst of about 30 searches within half a minute was answered with HTTP 429 for several minutes, for every caller behind the same address.
- **Server handling:** All requests go through one throttle: at most 30 per minute, 300 ms apart, a call that would wait more than 20 seconds is not sent, and after a 429 nothing is sent for the time MakerWorld asks for (5 seconds to 15 minutes) or 60 seconds. The pause is shared with the other server processes of the computer through `ratelimit.json` in the config folder, since every MCP client starts its own process behind the same address (`src/mw/client.ts`, `src/index.ts`).
- **Reported:** n/a
- **Sources:** `test/unit/client.test.ts` · `docs/configuration.md`

### LIMIT-002 Cloudflare answers some networks with a challenge page

- **Area:** api · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Limit:** From some networks (VPNs, data centers) and after bursts, MakerWorld answers with Cloudflare's HTML challenge ("Just a moment…") instead of JSON.
- **Server handling:** The client recognises the page and answers with a hint to wait or change the network instead of a parse error (`src/mw/client.ts`).
- **Reported:** n/a
- **Sources:** `test/unit/client.test.ts`

### LIMIT-003 Scripted sign-in fails with two-factor authentication and from some networks

- **Area:** login · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Limit:** The e-mail code sign-in cannot finish for accounts with two-factor authentication (`loginType: "tfa"`), and from some networks Bambu Lab answers it without JSON.
- **Server handling:** `makerworld-mcp login` says so and points to the browser session's `token` cookie as `MAKERWORLD_TOKEN` (`src/mw/auth.ts`).
- **Reported:** n/a
- **Sources:** `test/unit/auth.test.ts` · README → Your account

### LIMIT-004 The account token lasts about three months

- **Area:** account · **Status:** open · **Evidence:** live · **Last verified:** 2026-12-02 (v1.0.0)
- **Limit:** A token from the sign-in expires after about three months (the sign-in answer says how long); MakerWorld then answers HTTP 401. The same token also opens the account's printers and cloud files.
- **Server handling:** `status` shows the expiry of a stored token and checks it with one request; a 401 answers with the sign-in hint (`src/cli.ts`, `src/mw/client.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0 · `SECURITY.md`

### LIMIT-005 Upload and picture limits of a model

- **Area:** upload · **Status:** open · **Evidence:** bundle · **Last verified:** 2026-12-23 (unreleased)
- **Limit:** One upload request names at most 20 files. A v2 draft accepts at most 16 photos and 16 renders; MakerWorld's v3 upload/edit form accepts at most 16 media items total (photos + renders + video), at most 10 tags, at most 100 raw model files (still capped at 1.5 GB), pictures up to 30 MB, and requires at least 3 real photos of a print before publishing.
- **Server handling:** `publish_model` checks the limits before uploading and lists what is missing before publishing (`src/tools/publish.ts`).
- **Reported:** n/a
- **Sources:** CHANGELOG 1.0.0 · `src/tools/publish.ts`

### LIMIT-006 Print profile `.3mf` limits and cloud slicer rate limit

- **Area:** profiles · **Status:** open · **Evidence:** live, bundle · **Last verified:** 2026-12-23 (unreleased)
- **Limit:** Each sliced `.3mf` print profile upload is capped at 200 MB (`MAX_3MF_BYTES`), a model holds at most 20 print profiles, and `POST /design-service/batch/my/model/slice` can return `{ errCode: 99 }` when the cloud slicer queue is rate-limited.
- **Server handling:** `manage_print_profile` validates `.3mf` files up to 200 MB locally via `parseThreeMfFile` before uploading, rejects models already at 20 profiles, and surfaces `errCode: 99` as a rate-limit error asking the user to wait (`src/lib/threemf.ts`, `src/tools/profiles.ts`).
- **Reported:** n/a
- **Sources:** `src/lib/threemf.ts` · `src/tools/profiles.ts`
