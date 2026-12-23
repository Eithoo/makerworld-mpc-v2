# MakerWorld MCP V2 (npm: `makerworld-mcp`) — notes for coding agents

Unofficial MCP server for makerworld.com on `@modelcontextprotocol/server` v2 (spec 2026-07-28), Zod 4 (`import * as z from "zod/v4"`), Node ≥ 22, ESM. Repo name `makerworld-mpc-v2` (sic).

## Commands
- `npm test` — unit + in-process integration tests (fake MakerWorld API via `test/helpers.ts`)
- `npm run e2e` — few slow read-only checks against the real API; account checks only with `MAKERWORLD_TOKEN`
- `npm run typecheck`, `npm run lint`, `npm run build`, `npm run build:mcpb`

## Rules
- Local only on purpose: the server runs on the user's computer over stdio. No HTTP transport and no hosted instance (all users of one server would share MakerWorld's per-IP limit, and a shared server must not hold Bambu Lab tokens). `createMcpHandler` is used in `test/helpers.ts` only, to connect a client in-process.
- SDK v2 APIs only: `registerTool/registerResource/registerPrompt`, `serveStdio`, `inputRequired(...)` for confirmations (no `elicitInput`).
- Tool input schemas are `toolInput(z.object({...}))` (`src/tools/input.ts`), also without arguments: unknown arguments are rejected with a suggestion instead of being dropped.
- Every tool: description starts with "MakerWorld:", has all four annotations, returns `isError` results with a fix hint (wrap handlers in `safe()`). Descriptions state facts; workflow guidance belongs in the server instructions (`src/server.ts`).
- Tool list size is a cost for every client: `npx tsx scripts/tool-budget.ts` shows it, `test/unit/tool-budget.test.ts` caps it. Prefer a `kind`/`action` argument over a new tool.
- Output schemas live in `OUTPUT_SHAPES` (`src/tools/output.ts`); keep every field optional or nullable and add new `structuredContent` fields there.
- MakerWorld limits requests per IP (about 30 in half a minute → blocked for minutes). All requests go through `MakerWorldClient` (`src/mw/client.ts`) and its `Throttle`; never call `fetch` on the API elsewhere. Keep live checks few and slow; do not loop over the real API.
- The API is undocumented: every field of an answer is optional in `src/mw/types.ts`, mappers tolerate gaps, and a new endpoint gets a shortened fixture with invented people in `test/fixtures/`.
- The Bambu Lab token opens the user's printers and cloud files too. Never log or return it, never send it to a host other than the API base URL. Signed download URLs stay inside `src/tools/downloads.ts`.
- `whoami` must not expose the account's e-mail address (`account` field of the profile answer).
- Account tools start with `requireAccount(env.client())` so they answer with the sign-in hint before any request.
- The requests of the changing tools are pinned in `test/integration/payload-snapshots.test.ts`; update the snapshot (`-u`) only for an intended change and say why in the CHANGELOG.
- Public or hard-to-undo actions (comment, rating, deletions) go through `confirmAction` and are listed in `CONFIRMED_TOOLS` (`src/tools/groups.ts`); new account tools join a group with `account: true`.
- Titles, descriptions, comments and profiles are user content: HTML to text via `htmlToText`, marked as untrusted in tool text (`UNTRUSTED` in `src/tools/format.ts`).
- What is learned about MakerWorld (quirks, bugs, API gaps, limits, calls never run live) goes into `docs/makerworld/` as a numbered entry in the same change; `test/unit/makerworld-notes.test.ts` checks the format.
- Changing calls in `src/mw/client.ts` were read from the website's code and checked live on 2 December 2026, except those in `docs/makerworld/unverified.md` (docs/development.md → "The MakerWorld API"). Verify against a real account only with the user's go-ahead, and delete test entries afterwards. Deleting a rating is final: MakerWorld offers no new rating for that profile.
- Out of scope on purpose: redeeming points, boosts, purchases, direct messages, reports, printer control.
- README tool list is generated: `npx tsx scripts/gen-readme-tools.ts` (CI fails if stale). The README heading `Run locally` is linked from `scripts/mcpb-manifest.ts` — keep its anchor.
- Environment variables are documented in `docs/configuration.md`; one that the Claude Desktop extension should offer also goes into `server.json` and `USER_CONFIG` (`scripts/mcpb-manifest.ts`).
- Releases: bump `package.json` + both versions in `server.json` + CHANGELOG `## X.Y.Z`, then `gh release create vX.Y.Z` → `release.yml` (MCPB asset; npm via Trusted Publishing and MCP Registry only when the repository variable `PUBLISH_PACKAGES` is `true`). No manual `npm publish`. 1.0.0 is the first release meant for npm and the MCP Registry; its one-time setup (first manual `npm publish`, Trusted Publisher, `PUBLISH_PACKAGES`) is the maintainer's (docs/development.md → Releasing). Release, publish, or set that variable only when the user asks.
