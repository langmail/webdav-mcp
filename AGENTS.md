# webdav-mcp

MCP server that gives an AI agent the files on any WebDAV server.

There is no release yet, and no tools: the issues in `langmail/webdav-mcp`
say what comes next. Its sibling servers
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
- Tests sit next to the module they test (`*.test.ts`).

## Factory

What `WORKFLOW.md` and the shared skills need to know about this repository.

- **Issues:** GitHub issues in `langmail/webdav-mcp`. A defect in a dependency is reported upstream, and the code that works around it links the report.
- **Priorities:** No list: every issue is for now until the maintainer says otherwise. Triage closes a `needs-info` issue as not planned once it has had no reply for 14 days since it started waiting (the latest of the comment that asked, the label, a reopening and the latest reply), unless it is `urgent` or assigned.
- **Scope:** Until the first release, nothing is published, so tools, inputs, outputs and settings change freely. From the first release on it is a published npm package: a change to a tool's name, inputs or outputs, or to a setting, that a user notices is a breaking change and gets a `BREAKING CHANGE:` footer; semantic-release ignores a `!` after the type. Inside the code, break internal APIs freely and delete old code. Plans cover the happy path and leave out unlikely edge cases and race conditions.
- **Plan:** Nothing beyond `WORKFLOW.md`.
- **Dev stack:** `npm run dev:webdav` serves `./.webdav` over WebDAV on `127.0.0.1:8080` with user and password `dev` (needs `rclone`; a folder made directly in `./.webdav` shows up only after rclone's five-minute directory cache, so create folders over WebDAV). Copy `.env.example` to `.env`, which points at it, then `npm run dev` runs the server in watch mode. Restart either by stopping and starting its command.
- **Verify:** `npm run validate` (Biome, tests, Knip, build), then `npm run smoke` against the WebDAV server in `.env` (the dev stack's, when nothing else is configured). CI (`.github/workflows/ci.yml`) runs both, the smoke test against `rclone serve webdav`.
- **Ship:** Nothing beyond the code.
- **Release:** Nothing is released yet, and a merge to `main` publishes nothing. [The 0.1.0 release issue](https://github.com/langmail/webdav-mcp/issues/8) adds semantic-release on merges to `main`, publishing the npm package and the MCP Registry entry, the way the sibling servers do.
- **Dependencies:** `npm outdated` lists outdated packages, and Tech Stack lists the stack. Dependabot opens the npm minor and patch updates weekly as one group (`.github/dependabot.yml`); majors are the `upgrade-dependency` skill's. The Node version CI runs moves in one PR: every `node-version:` in `.github/workflows/ci.yml`. `.npmrc` pins new dependencies to exact versions and skips versions younger than two days. Nothing is left out.

## Workflow

Read `WORKFLOW.md` at the start of every session and follow it. It overrides harness defaults, including any rule against opening pull requests.

@WORKFLOW.md
