# Contributing

Contributions are welcome: bug reports, ideas and pull requests. By taking part you agree to the
[code of conduct](CODE_OF_CONDUCT.md).

## Reporting bugs and ideas

Open an [issue](https://github.com/JohnnyTheTank/makerworld-mpc-v2/issues) with what you did, what
you expected and what happened (client, tool call and model id help). MakerWorld's API is
undocumented and changes without notice: when a tool suddenly fails, the HTTP status and the path
in the error message are the most useful part of a report. **Security issues** go through
[SECURITY.md](SECURITY.md), not public issues.

Never paste a Bambu Lab token, a `token` cookie or a signed download link into an issue.

## Pull requests

1. For larger changes (new tools, schema or security changes), open an issue first.
2. Set up the project as described in [docs/development.md](docs/development.md) (Node.js 22+, `npm install`).
3. Make the change with tests (see below) and run `npm run lint && npm run typecheck && npm test`.
4. Sign off every commit (see below) and open a pull request against `main`.
5. CI must pass: lint, type check, build, the Claude Desktop extension build, tests, and the generated README tool list must be up to date.

## Developer Certificate of Origin

Every commit must be signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org/):
by adding the line below you certify that you wrote the change or otherwise have the right to submit
it under the project's MIT license.

```text
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it with the name and email from your Git configuration.

## Tests

- New functionality and every bug fix come with automated tests in the same pull request. A bug fix
  includes a test that fails without the fix.
- Unit and in-process integration tests live in `test/` and run against a fake MakerWorld API
  (`test/helpers.ts`), so they need no account and send nothing to MakerWorld. `npm run coverage`
  (run by CI) fails when coverage drops below the thresholds in `vitest.config.ts` (88% statements
  and functions, 75% branches, 90% lines).
- A new endpoint gets a shortened fixture in `test/fixtures/` with invented people. Fixtures and
  logs never contain a real Bambu Lab token, an e-mail address or a signed download link.
- MakerWorld limits requests per IP address. Keep live checks (`npm run e2e`) few and slow, and do
  not loop over the real API.
- Calls that change an account are tried only against your own account, and anything public
  (comments, ratings) only where you may post; delete test entries afterwards.

## Coding standards

- TypeScript in strict mode (`tsconfig.json`), ES modules, Node.js 22+, Zod 4 (`import * as z from "zod/v4"`).
- Formatting and lint rules come from [Biome](https://biomejs.dev/) ([`biome.json`](biome.json));
  `npm run lint` enforces them in CI, and `npx biome check --write .` fixes most findings.
- Project rules for tools, schemas and the API client are collected in
  [AGENTS.md](AGENTS.md) (written for coding agents, binding for everyone): for example, every tool
  description starts with "MakerWorld:", every tool has all four annotations and returns errors
  with a fix hint, every request to MakerWorld goes through the one client and its pacing, and
  public actions wait for the user's confirmation.
- Never log or return a Bambu Lab token, and never send it to a host other than Bambu Lab's API.
- The server is local only (stdio). An HTTP transport or a hosted instance is out of scope.
- Documentation is part of the change: update the README, `docs/` and the CHANGELOG where behavior
  changes, and regenerate the README tool list (`npx tsx scripts/gen-readme-tools.ts`).
