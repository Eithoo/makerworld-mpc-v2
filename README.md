<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/JohnnyTheTank/makerworld-mpc-v2/main/docs/assets/logo-dark.svg">
    <img src="https://raw.githubusercontent.com/JohnnyTheTank/makerworld-mpc-v2/main/docs/assets/logo-light.svg" alt="MakerWorld MCP V2" width="96">
  </picture>
  <h1>MakerWorld MCP V2</h1>
  <p>
    <b>Let your AI assistant search, compare and download 3D models on MakerWorld.</b><br>
    Models · print profiles · ratings &amp; comments · creators · collections · contests · your own library
  </p>
  <p>
    <a href="#quickstart">Quickstart</a> ·
    <a href="#tools">Tools</a> ·
    <a href="#your-account">Your account</a> ·
    <a href="#troubleshooting">Troubleshooting</a> ·
    <a href="#faq">FAQ</a> ·
    <a href="docs/configuration.md">Configuration</a> ·
    <a href="docs/development.md">Development</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/makerworld-mcp"><img src="https://img.shields.io/npm/v/makerworld-mcp.svg?color=cb3837&label=npm" alt="npm version"></a>
    <a href="https://registry.modelcontextprotocol.io/v0.1/servers?search=makerworld-mpc-v2"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0.1%2Fservers%2Fio.github.JohnnyTheTank%252Fmakerworld-mpc-v2%2Fversions%2Flatest&query=%24.server.version&label=MCP%20Registry&logo=modelcontextprotocol" alt="MCP Registry"></a>
    <a href="https://modelcontextprotocol.io/specification/2026-07-28"><img src="https://img.shields.io/badge/MCP_spec-2026--07--28-6e40c9?logo=modelcontextprotocol" alt="MCP spec 2026-07-28"></a>
    <a href="https://github.com/JohnnyTheTank/makerworld-mpc-v2/actions/workflows/ci.yml"><img src="https://github.com/JohnnyTheTank/makerworld-mpc-v2/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/JohnnyTheTank/makerworld-mpc-v2" alt="MIT license"></a>
    <a href="https://glama.ai/mcp/servers/JohnnyTheTank/makerworld-mpc-v2"><img src="https://glama.ai/mcp/servers/JohnnyTheTank/makerworld-mpc-v2/badges/score.svg" alt="MakerWorld MCP V2 server on Glama"></a>
  </p>
  <p>
    <a href="https://github.com/JohnnyTheTank/makerworld-mpc-v2/releases/latest/download/makerworld-mcp.mcpb"><img src="https://img.shields.io/badge/Claude_Desktop-Download_extension-D97757?style=for-the-badge&logo=claude&logoColor=white" alt="Download the Claude Desktop extension"></a>
    <a href="https://cursor.com/en/install-mcp?name=makerworld&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIm1ha2Vyd29ybGQtbWNwIl19"><img src="https://custom-icon-badges.demolab.com/badge/Add_to_Cursor-000000?style=for-the-badge&logo=cursor-ai-white" alt="Add to Cursor"></a>
    <a href="https://vscode.dev/redirect/mcp/install?name=makerworld&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22makerworld-mcp%22%5D%7D"><img src="https://custom-icon-badges.demolab.com/badge/Add_to_VS_Code-007ACC?style=for-the-badge&logo=vsc&logoColor=white" alt="Add to VS Code"></a>
    <a href="https://insiders.vscode.dev/redirect/mcp/install?name=makerworld&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22makerworld-mcp%22%5D%7D&quality=insiders"><img src="https://custom-icon-badges.demolab.com/badge/VS_Code_Insiders-24bfa5?style=for-the-badge&logo=vsc&logoColor=white" alt="Add to VS Code Insiders"></a>
  </p>
</div>

> [!NOTE]
> Community project, not affiliated with Bambu Lab. MakerWorld has no public API: this server uses the API of the website and the Bambu Handy app, which can change or stop working without notice.

## What you can do

- **Find models** with the site's own filters: printer, print time, filament weight, license, category, time range.
- **Judge a model before printing**: print profiles with print time, filament and rating, the newest ratings and the comments about print problems.
- **Look at people and collections**: what a creator published, which collections they keep, running contests.
- **With your Bambu Lab account**: download 3MF print profiles and model files, like and collect models, follow creators, comment and rate, and upload your own models as drafts and publish them (with at least three real photos of your print, as MakerWorld requires). Public actions wait for your confirmation.
- **Careful with MakerWorld's limits**: requests are paced and cached, so a busy conversation does not get your network blocked ([why](#troubleshooting)).

## Quickstart

The server runs on your computer over stdio. Searching and reading need no account and no API key; the account tools tell you how to sign in until you did ([Your account](#your-account)). There is no hosted version: see the [FAQ](#faq).

**Claude Desktop:** download [`makerworld-mcp.mcpb`](https://github.com/JohnnyTheTank/makerworld-mpc-v2/releases/latest/download/makerworld-mcp.mcpb) and open it (or drop it on *Settings → Extensions*). It brings its own Node.js and needs no config file. Its settings dialog has six fields, all optional: the account token, the download folder, the upload folder (where `publish_model` may take files from; by default the download folder), your setup (text appended to the server instructions, e.g. your printer), *Confirm only through dialogs* and the request timeout. They map to the variables in [docs/configuration.md](docs/configuration.md). Without a token in the dialog, the extension uses the token stored by `makerworld-mcp login`.

**Every other client** needs [Node.js](https://nodejs.org) 22 or newer (`node --version`) and starts the server with `npx -y makerworld-mcp`. In Claude Code:

```bash
claude mcp add makerworld -- npx -y makerworld-mcp
```

Cursor and VS Code: click the buttons above, or add it by hand like the other clients:

<details>
<summary><b>Claude Desktop (config file instead of the extension)</b></summary>

Settings → Developer → **Edit Config**, add to `claude_desktop_config.json` and restart Claude Desktop:

```json
{
  "mcpServers": {
    "makerworld": {
      "command": "npx",
      "args": ["-y", "makerworld-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Cursor</b></summary>

`~/.cursor/mcp.json` for all projects, or `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "makerworld": {
      "command": "npx",
      "args": ["-y", "makerworld-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>VS Code</b></summary>

`.vscode/mcp.json` in the workspace (or *MCP: Open User Configuration* for all workspaces). VS Code uses `servers`, not `mcpServers`:

```json
{
  "servers": {
    "makerworld": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "makerworld-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Windsurf</b></summary>

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "makerworld": {
      "command": "npx",
      "args": ["-y", "makerworld-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Codex</b></summary>

```bash
codex mcp add makerworld -- npx -y makerworld-mcp
```
</details>

<details>
<summary><b>Goose</b></summary>

`goose configure` → Add Extension → **Command-line Extension** → name `makerworld`, command `npx -y makerworld-mcp`.
</details>

<details>
<summary><b>Other clients</b></summary>

Add a stdio server with the command `npx` and the arguments `-y makerworld-mcp`. Clients without stdio servers cannot use it: there is no remote version ([FAQ](#faq)).
</details>

> [!TIP]
> **Windows:** `npx` is a batch file (`npx.cmd`) there, and clients that start commands without a shell can fail with `spawn npx ENOENT`. Use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "makerworld-mcp"]`, or start the server from a checkout ([Run locally](#run-locally)).

### Passing the account token

The simplest way: run `makerworld-mcp login` once in a terminal ([Your account](#your-account)). It stores the token in a file only you can read, and the server picks it up from there, so the token never sits in a client's config file, which is easy to share or commit by accident. The Claude Desktop extension can also keep it in the system keychain (its settings dialog).

If you use a token from the browser instead, give it to the server as the environment variable `MAKERWORLD_TOKEN`:

<details>
<summary><b>Setup per client</b></summary>

- **Claude Code:** `claude mcp add --env MAKERWORLD_TOKEN=your-token makerworld -- npx -y makerworld-mcp`
- **Codex:** `codex mcp add makerworld --env MAKERWORLD_TOKEN=your-token -- npx -y makerworld-mcp`
- **JSON configs** (Claude Desktop, Cursor, Windsurf): add `"env": { "MAKERWORLD_TOKEN": "your-token" }` next to `"args"`.
- **VS Code** can ask for it instead of storing it:

  ```json
  {
    "inputs": [
      { "type": "promptString", "id": "makerworld-token", "description": "Bambu Lab token", "password": true }
    ],
    "servers": {
      "makerworld": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "makerworld-mcp"],
        "env": { "MAKERWORLD_TOKEN": "${input:makerworld-token}" }
      }
    }
  }
  ```

- **Goose:** add the environment variable `MAKERWORLD_TOKEN` in the extension's settings.
</details>

Never commit a config that contains the token.

## Example prompts

| Use case | Prompt |
| --- | --- |
| Find a part | *"Find a well-rated cable clip for a 20 mm desk edge that prints in under an hour on an A1 mini."* |
| Check before printing | *"What do people say about print problems with this model? https://makerworld.com/en/models/…"* |
| Trends and licenses | *"Which Gridfinity bins are trending this week, and which of them allow commercial use?"* |
| Compare profiles | *"Compare the three most downloaded print profiles of this model by print time and filament."* |
| Contests | *"Which design contests are running, and what do they ask for?"* |
| Download 🔑 | *"Download the best-rated profile for my P1S."* |
| Organize 🔑 | *"Save this to my Workshop collection and follow the creator."* |
| Publish 🔑 | *"Make a draft from `~/prints/key-tag.3mf` with these three photos of my print. Don't publish yet."* |

🔑 needs your Bambu Lab account.

## Tools

<!-- START AUTOMATED TOOLS -->
<!-- Generated by scripts/gen-readme-tools.ts — do not edit by hand. -->

**28 tools** · 📖 read-only · ✏️ changes data · ⚠️ needs confirmation · 🔑 needs your Bambu Lab account

<details>
<summary><b>🔎 Find models</b> (3)</summary>

| | Tool | What it does |
|:-:|---|---|
| 📖 | `search_models` | Search 3D models by keyword, or list the models of a category without one. |
| 📖 | `browse_models` | List the models of a homepage section such as Trending, a top-level category or a current campaign. |
| 📖 | `list_categories` | The category tree (ids and names) for the category filter of search_models. |

</details>

<details>
<summary><b>🧩 Inspect a model</b> (4)</summary>

| | Tool | What it does |
|:-:|---|---|
| 📖 | `get_model` | One model with description, license, creator, counts, categories, tags, file list, image URLs and its print profiles (printer, print time, filament, rating). |
| 📖 | `get_print_profile` | One print profile of a model (a sliced 3MF for a printer): printer and other printers it is sliced for, plates, print time, filaments, slicer settings, rating distribution and the uploader's notes. |
| 📖 | `list_related_models` | Models similar to a model, or the remixes made from it. |
| 📖 | `list_comments` | Comments and print-profile ratings of a model, with stars, text, reported print issues, like and reply counts and the first replies. |

</details>

<details>
<summary><b>👥 People & collections</b> (5)</summary>

| | Tool | What it does |
|:-:|---|---|
| 📖 | `get_user` | A user's public profile with bio, links, follower and model counts, received downloads, prints, likes and boosts, and pinned models. |
| 📖 | `list_user_models` | The models a user has published, newest first. |
| 📖 | `search_users` | Find creators and other users by name or handle. |
| 📖 | `get_collection` | The models in a public collection (pass collection), or the public collections of a user (pass user). |
| 📖 | `search_collections` | Find public collections (user-curated lists of models) by keyword. |

</details>

<details>
<summary><b>🏆 Contests & community</b> (3)</summary>

| | Tool | What it does |
|:-:|---|---|
| 📖 | `list_contests` | Design contests, newest first, with status, dates, number of entries and prizes. |
| 📖 | `get_contest` | One contest with its theme, rules, judging criteria, prizes and the awarded models once results are out. |
| 📖 | `search_posts` | Search community posts (makes, questions, showcases) by keyword. |

</details>

<details>
<summary><b>👤 Your account</b> (4)</summary>

| | Tool | What it does |
|:-:|---|---|
| 📖 | `whoami` 🔑 | The signed-in account with name, handle, uid, points, boosts, follower and model counts, and the number of unread notifications. |
| 📖 | `list_my_models` 🔑 | The signed-in account's own uploads as a list: published models (kind: published, the default), drafts that are not yet public (drafts), or print profiles added to own or other people's models (print_profiles). |
| 📖 | `list_my_library` 🔑 | The signed-in account's library as a list: liked models (kind: liked, the default), own collections with their ids for save_to_collection (collections), recently viewed models (history), new models of followed creators (following), or given ratings and print profiles that wait for one, with ids for rate_print_profile (ratings). |
| ✏️ | `download_model` 🔑 | Download a file of a model to this computer and return its path. |

</details>

<details>
<summary><b>⭐ Your library</b> (4)</summary>

| | Tool | What it does |
|:-:|---|---|
| ✏️ | `like_model` 🔑 | Like a model with the signed-in account, or take the like back (liked: false). |
| ✏️ | `save_to_collection` 🔑 | Put a model into one of the signed-in account's collections, or take it out (remove: true). |
| ⚠️ | `manage_collection` 🔑 | Create, change or delete a collection of the signed-in account. |
| ✏️ | `follow_user` 🔑 | Follow a creator with the signed-in account, or stop following (follow: false). |

</details>

<details>
<summary><b>💬 Comments & ratings</b> (3)</summary>

| | Tool | What it does |
|:-:|---|---|
| ⚠️ | `post_comment` 🔑 | Post a public comment on a model with the signed-in account, or reply to a comment (reply_to: comment id from list_comments). |
| ⚠️ | `rate_print_profile` 🔑 | Rate a print profile with 1–5 stars and an optional text, or change the account's rating. |
| ⚠️ | `delete_comment` 🔑 | Delete one of the signed-in account's own comments or replies (comment_id) or take back one of its ratings (rating_id). |

</details>

<details>
<summary><b>📤 Publish models</b> (2)</summary>

| | Tool | What it does |
|:-:|---|---|
| ⚠️ | `publish_model` 🔑 | Upload a new model or edit an already-published model of the signed-in account. |
| ⚠️ | `manage_print_profile` 🔑 | Change a published print profile's visibility (set_visibility: profile_id, visibility 'public' or 'private', optional design_id) or reorder the print profiles of a model (reorder: design_id, profile_ids in the new order). |

</details>
<!-- END AUTOMATED TOOLS -->

The server also offers the resource templates `makerworld://models/{id}` and `makerworld://users/{uid}` and two prompts (`find_model`, `review_model`).

## Your account

Account tools (🔑 above) need a sign-in. Sign in once:

```bash
npx -y makerworld-mcp login
```

The command asks for the e-mail address of your Bambu Lab account, has Bambu Lab send a code to it and stores the token that the code buys in a file readable by you only. It never asks for your password. Restart your MCP client afterwards. `npx -y makerworld-mcp status` shows where the token comes from (without showing it) and checks it with MakerWorld, `npx -y makerworld-mcp logout` removes the file.

Where the token file is:

| | Path |
|---|---|
| macOS, Linux | `~/.config/makerworld-mcp/token.json`, or `$XDG_CONFIG_HOME/makerworld-mcp/token.json` when `XDG_CONFIG_HOME` is set |
| Windows | `%USERPROFILE%\.config\makerworld-mcp\token.json` (the file mode 0600 has no effect there; your user profile's permissions protect it) |
| Any system | `$MW_CONFIG_DIR/token.json` when `MW_CONFIG_DIR` is set; it wins over both |

The server looks for the file with *its own* environment. If you set `MW_CONFIG_DIR` or `XDG_CONFIG_HOME` in your shell for `login`, set the same variable in the client's config too, or the server looks in the default place. A `MAKERWORLD_TOKEN` in the environment always wins over the file.

Accounts with two-factor authentication, and networks from which Bambu Lab blocks scripted sign-ins, use the token of the browser session instead: sign in on makerworld.com, open the developer tools → Application → Cookies → `makerworld.com`, copy the value of the cookie named `token` and set it as `MAKERWORLD_TOKEN` ([Passing the account token](#passing-the-account-token)).

> [!IMPORTANT]
> The token is valid for about three months and also opens your printers and cloud files at Bambu Lab. The server sends it to Bambu Lab only and never puts it into tool results, errors or logs. Treat it like a password.

What the server does with the account:

- **Reading** (`whoami`, `list_my_models`, `list_my_library`) and **downloads** run without asking. A download counts as a download on MakerWorld; files are saved below `~/Downloads/makerworld` (`MW_DOWNLOAD_DIR`).
- **Library changes** (likes, collections, follows) run without asking, because each has its opposite. Deleting a collection asks first.
- **Comments and ratings** are public under your name. The assistant shows you the exact text, and the server acts only after you agreed: through your client's confirmation dialog or, in clients without one, after you said yes in the chat. `MW_REQUIRE_ELICITATION=true` accepts the dialog only.

Not offered on purpose: redeeming points, boosts, purchases, direct messages, reports and anything that controls a printer.

## Run locally

```bash
git clone https://github.com/JohnnyTheTank/makerworld-mpc-v2.git
cd makerworld-mpc-v2
npm ci
npm run build
node dist/index.js            # stdio; waits for a client, logs to stderr
node dist/index.js status     # or login, logout, --help
```

Point your client at `node /absolute/path/to/makerworld-mpc-v2/dist/index.js` instead of `npx -y makerworld-mcp` (on Windows e.g. `C:/Users/you/makerworld-mpc-v2/dist/index.js`; forward slashes work and need no escaping in JSON). Use an absolute path (`pwd` prints it): clients start the server from a folder of their own, and most do not expand `~`. For example:

```bash
claude mcp add makerworld -- node /absolute/path/to/makerworld-mpc-v2/dist/index.js
```

```json
{
  "mcpServers": {
    "makerworld": {
      "command": "node",
      "args": ["/absolute/path/to/makerworld-mpc-v2/dist/index.js"]
    }
  }
}
```

The terminal commands work the same way: `node dist/index.js login` instead of `npx -y makerworld-mcp login`. After `git pull`, run `npm ci && npm run build` again and restart your client. All settings are environment variables: [docs/configuration.md](docs/configuration.md). To try settings from a file, copy `.env.example` to `.env` and start the server with `node --env-file=.env dist/index.js`; nothing reads `.env` on its own.

## Troubleshooting

**Where are the logs?** The server writes to stderr only (stdout carries the protocol). On start it prints one line such as `[makerworld-mcp] 1.0.0 ready on stdio (public data only)`, or `(with account)` when it found a token. Where clients show stderr:

- **Claude Code**: `/mcp` shows the server's state; start `claude --debug` for its output.
- **Claude Desktop**: `~/Library/Logs/Claude/mcp-server-makerworld.log` on macOS, `%APPDATA%\Claude\logs\mcp-server-makerworld.log` on Windows (Settings → Developer also opens the folder; the extension's log is there too).
- **Cursor**: View → Output → *MCP Logs*.
- **VS Code**: Command Palette → *MCP: List Servers* → makerworld → *Show Output*.

**Is my account set up?** Run `npx -y makerworld-mcp status` (or `node dist/index.js status`). It says whether the token comes from `MAKERWORLD_TOKEN`, from the token file (with the date it expires) or from nowhere, and checks a configured token with one request to MakerWorld: it names the signed-in account, or says that MakerWorld refuses the token (exit code 1). An expired token file counts as none. Run `status` with the same environment as your client: a variable set only in the client's config is not visible in your terminal, and the other way round.

**The server does not start, or exits at once.** Check `node --version`: Node.js 22 or newer is required; older versions are not supported and may fail at start (npm only warns `EBADENGINE`, it does not stop). Clients started from the Dock or Start menu may find a different `node` than your terminal, e.g. one from a version manager; put the full path of the right `node` into `"command"`. On Windows see the `npx` tip in the [Quickstart](#quickstart).

**"rate limited" or "budget used up".** MakerWorld blocks an IP address for minutes after about 30 requests in half a minute. So the server sends at most 30 requests per minute, 300 ms apart. A tool call that would have to wait more than 20 seconds for its turn is not sent and answers with the wait time instead. After an HTTP 429 from MakerWorld the server sends nothing for the time MakerWorld asks for (5 seconds to 15 minutes), or for 60 seconds, and every call in that time answers with the remaining wait. Wait, then ask for fewer things at once. Several servers on one network (two clients, a colleague) share the same limit. Settings: [docs/configuration.md → Requests to MakerWorld](docs/configuration.md#requests-to-makerworld).

**"bot protection blocked this request".** MakerWorld answered with a Cloudflare page. Wait a few minutes; if it keeps happening, MakerWorld does not accept requests from this network (some VPNs and data centers).

**`login` fails.** "two-factor authentication" or "answered HTTP … without JSON" (Bambu Lab blocks scripted sign-ins from this network) both mean: use the token of the browser session ([Your account](#your-account)). A wrong or expired code says so; run `login` again. A token that stopped working (HTTP 401) needs a new `login` or a fresh `MAKERWORLD_TOKEN`; tokens last about three months.

**Behind a proxy.** Node's built-in `fetch`, which the server uses, ignores `HTTP_PROXY` and `HTTPS_PROXY` by default. On Node 24, also set `NODE_USE_ENV_PROXY=1` in the server's environment and it uses them. Otherwise the server needs direct access to `api.bambulab.com` (and Bambu Lab's file servers for downloads).

## Security

Titles, descriptions, comments and profiles are written by MakerWorld users and reach the model as marked, untrusted content. Public actions need your confirmation, downloads stay inside the download folder and are fetched from Bambu Lab's file servers only, and the account token never leaves your computer except toward Bambu Lab. The full model and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## FAQ

**Is this allowed?** The server makes the same requests as the website, at a slow pace, and identifies itself with its own User-Agent. Bambu Lab does not document or support this API. Use it for yourself, respect the license of every model, and do not build a scraper on it.

**Is there a hosted version or a remote connector?** No, on purpose. MakerWorld limits requests per IP address, so all users of one server would share a budget of about 30 requests per minute. And the account features need your Bambu Lab token, which also opens your printers and cloud files and should not sit on a shared server. The server therefore runs on your computer only, over stdio.

**Why does a tool answer "rate limited"?** MakerWorld blocks an IP address for a few minutes after a burst of requests. The server paces its requests and caches answers; when the budget is used up, a tool says how long to wait. More in [Troubleshooting](#troubleshooting).

**Can it print a model?** No. It downloads the 3MF to your computer; opening it in Bambu Studio or OrcaSlicer and printing is up to you.

**Does it work with makerworld.com.cn?** Model URLs of the Chinese site are understood, but the server talks to the global API only.

**Why are model files sometimes not downloadable?** Some models cost points or are exclusive to members. The server then says so and links the model.

## More

- [Configuration](docs/configuration.md) · [Development and releases](docs/development.md) · [MakerWorld notes](docs/makerworld/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)
- API notes this server builds on: [Doridian/OpenBambuAPI](https://github.com/Doridian/OpenBambuAPI)

## License

[MIT](LICENSE). Models on MakerWorld belong to their creators and come with their own licenses.
