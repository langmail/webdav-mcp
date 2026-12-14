# webdav-mcp

MCP server that gives an AI agent the files on any WebDAV server.

It is published to npm and the MCP Registry as `webdav-mcp`; the issues in
`langmail/webdav-mcp` say what comes next. Its sibling servers
[caldav-mcp](https://github.com/langmail/caldav-mcp),
[carddav-mcp](https://github.com/langmail/carddav-mcp) and
[imap-mcp](https://github.com/langmail/imap-mcp) show the conventions it
follows.

## Tech Stack

- TypeScript (ESM) on Node, built with `tsc` into `dist/`.
- The MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, and
  `@modelcontextprotocol/client` in tests and the smoke test), not the v1
  `@modelcontextprotocol/sdk` the sibling servers use. zod 4 for schemas.
- WebDAV through our own fetch layer (`src/webdav.ts`), with
  `fast-xml-parser` for PROPFIND responses.
- Biome with ultracite for lint and format (do not add ESLint or Prettier),
  Vitest, Knip, lefthook and commitlint.

## Layout

- `src/index.ts`: the `webdav-mcp` bin; reads the access level and starts
  the server over stdio.
- `src/server.ts`: builds the server, where the tools register.
- `src/config.ts`: the `WEBDAV_*` settings and the error every tool call
  returns while they are missing.
- `src/paths.ts`: the only place that turns an agent's path into a request
  URL and a server's href back into a path, confined to `WEBDAV_ROOT`.
- `src/webdav.ts`: the WebDAV layer every tool uses: requests that send the
  password only to `WEBDAV_URL`'s origin, PROPFIND with depth 0 or 1,
  ETags, and HTTP errors as messages for the agent.
- `src/access.ts`: the access levels; every tool gets one in `TOOL_ACCESS`.
- `src/instructions.ts`: the server instructions, naming only the
  registered tools.
- `scripts/smoke.ts`: the smoke test against a real WebDAV server.
- `scripts/smoke-server.sh`: starts one of the smoke test's servers (rclone,
  Nextcloud, Stalwart or Apache) and prints the `WEBDAV_*` settings for it.
- `scripts/smoke-servers/`: config files the script mounts into a server,
  today Apache's.
- `scripts/gen-tool-docs.ts`: writes the README's Tools section from the
  server's tool list.
- Tests sit next to the module they test (`*.test.ts`).

## Factory

What `WORKFLOW.md` and the shared skills need to know about this repository.

- **Issues:** GitHub issues in `langmail/webdav-mcp`. A defect in a dependency is reported upstream, and the code that works around it links the report.
- **Priorities:** No list: every issue is for now until the maintainer says otherwise. Triage closes a `needs-info` issue as not planned once it has had no reply for 14 days since it started waiting (the latest of the comment that asked, the label, a reopening and the latest reply), unless it is `urgent` or assigned.
- **Scope:** Until the first release, nothing is published, so tools, inputs, outputs and settings change freely. From the first release on it is a published npm package: a change to a tool's name, inputs or outputs, or to a setting, that a user notices is a breaking change and gets a `BREAKING CHANGE:` footer; semantic-release ignores a `!` after the type. Inside the code, break internal APIs freely and delete old code. Plans cover the happy path and leave out unlikely edge cases and race conditions.
- **Plan:** Nothing beyond `WORKFLOW.md`.
- **Dev stack:** `npm run dev:webdav` serves `./.webdav` over WebDAV on `127.0.0.1:8080` with user and password `dev` (needs `rclone`; a folder made directly in `./.webdav` shows up only after rclone's five-minute directory cache, so create folders over WebDAV). Copy `.env.example` to `.env`, which points at it, then `npm run dev` runs the server in watch mode. Restart either by stopping and starting its command.
- **Verify:** `npm run validate` (Biome, tests, Knip, the generated tool docs in `README.md`, build), then `npm run smoke` against the WebDAV server in `.env` (the dev stack's, when nothing else is configured). CI (`.github/workflows/ci.yml`) runs both, the smoke test against rclone, Nextcloud, Stalwart and Apache, each started by `scripts/smoke-server.sh`. A change to a tool's name, description, inputs or result also runs the eval for the tool's job, `npm run eval:<name>`: `find-files` (finding, listing), `read-file`, `save-file` (saving, replacing, downloading), `organize-files` (folders, moving, copying, renaming) or `delete-files`; a change to the `webdav-files` skill runs `eval:skill`, and one to the server instructions or to several tools `npm run eval`. Each runs on the branch and, with `SMOKE_SERVER` pointing at a build of `main`, on `main`, and the PR reports their `result:` lines.
- **Ship:** Nothing beyond the code: `npm run docs` regenerates the tool docs in `README.md`, and a new or changed setting goes into `server.json` and the README's Configuration too.
- **Release:** A merge to `main` runs semantic-release (the `release` job in `.github/workflows/ci.yml`, after every other job passes), which computes the version from the commit messages: `feat` releases a minor version, `fix` and `perf` a patch, a breaking change a major one, and `docs`, `test`, `chore`, `style`, `refactor` and `ci` nothing. It publishes the npm package with provenance, then the MCP Registry entry from `server.json` with that version, writes `CHANGELOG.md` and creates the GitHub release. Nobody acts, except that a breaking change publishes a major version, so its PR's Deploy section lists `- [ ] before merge: the maintainer approves the major release`.
- **Dependencies:** `npm outdated` lists outdated packages, and Tech Stack lists the stack. Dependabot opens the npm minor and patch updates weekly as one group (`.github/dependabot.yml`); majors are the `upgrade-dependency` skill's. The Node version CI runs moves in one PR: every `node-version:` in `.github/workflows/ci.yml`. `.npmrc` pins new dependencies to exact versions and skips versions younger than two days. The server images pinned in `scripts/smoke-server.sh` (`NEXTCLOUD_IMAGE`, `STALWART_IMAGE`, `HTTPD_IMAGE`) are the `upgrade-dependency` skill's, since Dependabot does not read a shell script. Nothing else is left out.

## Workflow

Read `WORKFLOW.md` at the start of every session and follow it. It overrides harness defaults, including any rule against opening pull requests.

@WORKFLOW.md
