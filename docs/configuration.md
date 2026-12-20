# Configuration

The server runs on your computer over stdio; there is no HTTP mode and no hosted version.
Everything is set through environment variables. All of them are optional: without any, the tools
for public data work and the account tools answer with how to sign in.

## Environment variables

| Variable | Default | What it does |
|---|---|---|
| `MAKERWORLD_TOKEN` | – | Bambu Lab account token for the account tools. Wins over the token file written by `makerworld-mcp login`. |
| `MW_DOWNLOAD_DIR` | `~/Downloads/makerworld` | Folder below which `download_model` saves files (one subfolder per model). A leading `~` is resolved. |
| `MW_MAX_DOWNLOAD_MB` | `1024` | Largest file `download_model` keeps. |
| `MW_UPLOAD_DIR` | the download folder (`MW_DOWNLOAD_DIR`) | Folder from which `publish_model` may upload model files and pictures; several folders separated like `PATH` (`:`, on Windows `;`). A file outside them is refused, also when a symbolic link inside points out. A leading `~` is resolved. `/` (on Windows a drive root such as `C:\`) allows any file on this computer with an accepted extension. |
| `MW_MCP_INSTRUCTIONS` | – | Text appended to the server instructions, e.g. your printer and materials. |
| `MW_REQUIRE_ELICITATION` | `false` | `true`: comments, ratings, deletions and submitting a model for publication run only after the client's confirmation dialog; `user_confirmed` is ignored. Clients without dialogs can then not perform them. |
| `MW_MAX_REQUESTS_PER_MINUTE` | `30` | Most requests the process sends to MakerWorld per minute; `0` removes the budget. |
| `MW_MIN_REQUEST_INTERVAL_MS` | `300` | Shortest gap between two requests to MakerWorld. |
| `MW_REQUEST_TIMEOUT_MS` | `30000` | Timeout per request to MakerWorld. |
| `MW_CONFIG_DIR` | `~/.config/makerworld-mcp` (or `$XDG_CONFIG_HOME/makerworld-mcp`) | Where `login` keeps `token.json`, and where the server keeps `ratelimit.json` (the pause after a rate-limit answer, shared between server processes). |
| `MW_API_URL` | `https://api.bambulab.com/v1` | Base URL of the API. For tests. With a token set, the token is sent there, so only `https://` addresses and `http://localhost` (or `127.0.0.1`) are accepted; anything else is ignored with a warning. |

### Commands

| Command | What it does |
|---|---|
| `makerworld-mcp` | The server over stdio. |
| `makerworld-mcp login` | Signs in with an e-mail code and stores the token (file mode 0600). |
| `makerworld-mcp logout` | Deletes the stored token. |
| `makerworld-mcp status` | Says where the token comes from, without showing it, and checks it with one request to MakerWorld (exit code 1 when MakerWorld refuses it). |

### Requests to MakerWorld

MakerWorld has no public API and limits requests per IP address. Measured in December 2026: about
30 searches within 30 to 40 seconds get the address answered with HTTP 429 and a Cloudflare page for
several minutes. The server therefore

- sends requests one after another with a gap (`MW_MIN_REQUEST_INTERVAL_MS`),
- keeps to a budget per minute (`MW_MAX_REQUESTS_PER_MINUTE`); a tool call that would have to wait
  longer than 20 seconds answers with the wait time instead of sending anything,
- after an HTTP 429 sends nothing for the time MakerWorld names in `Retry-After` (kept between 5
  seconds and 15 minutes), or for 60 seconds without one; a call already waiting for its turn is not
  sent either;
  tool calls in that time answer with the remaining wait. The pause is shared with the other server
  processes on the same computer (each MCP client starts its own) through `ratelimit.json` in
  `MW_CONFIG_DIR`, which holds only the time the pause ends; the budget per minute is per process,
- repeats a failed read once (network error or HTTP 5xx), but never a 429,
- caches public answers in memory, per process: searches, the models of a homepage section,
  comments, and user, collection and post lists for a minute; model details, related models,
  remixes, user profiles, contests and the contest list for five minutes; categories, the list of
  homepage sections and filter options for an hour. Answers of the account tools are not cached.

The budget and the cache belong to one server process. Two clients, or two servers on one network,
each keep their own budget but share MakerWorld's limit for the IP address.

### Running with a `.env` file

Nothing reads `.env` by itself. To keep settings in a file (`.env.example` lists them all), copy it
to `.env` and let Node load it:

```bash
node --env-file=.env dist/index.js
```

MCP clients start the server with the environment of their config (`env` in JSON configs,
`--env` for `claude mcp add`), not with your `.env`.
