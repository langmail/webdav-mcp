# webdav-mcp

MCP server that gives an AI agent the files on any WebDAV server.

The project is being set up: there is no code or release yet. The issues in
`langmail/webdav-mcp` say what comes first. Its sibling servers
[caldav-mcp](https://github.com/langmail/caldav-mcp),
[carddav-mcp](https://github.com/langmail/carddav-mcp) and
[imap-mcp](https://github.com/langmail/imap-mcp) show the stack and layout it
follows: TypeScript (ESM), the MCP TypeScript SDK, zod, Biome, Vitest,
Knip, lefthook and semantic-release.

## Factory

What `WORKFLOW.md` and the shared skills need to know about this repository.

- **Issues:** GitHub issues in `langmail/webdav-mcp`. A defect in a dependency is reported upstream, and the code that works around it links the report.
- **Priorities:** No list: every issue is for now until the maintainer says otherwise. Triage closes a `needs-info` issue as not planned once it has had no reply for 14 days since it started waiting (the latest of the comment that asked, the label, a reopening and the latest reply), unless it is `urgent` or assigned.
- **Scope:** Until the first release, nothing is published, so tools, inputs, outputs and settings change freely. From the first release on it is a published npm package: a change to a tool's name, inputs or outputs, or to a setting, that a user notices is a breaking change and gets a `BREAKING CHANGE:` footer; semantic-release ignores a `!` after the type. Inside the code, break internal APIs freely and delete old code. Plans cover the happy path and leave out unlikely edge cases and race conditions.
- **Plan:** Nothing beyond `WORKFLOW.md`.
- **Dev stack:** None yet. The project setup issue adds `npm run dev` and a local WebDAV server to run it against.
- **Verify:** None yet beyond the factory check in CI. The project setup issue adds `npm run validate`, which CI then runs too, and the smoke tests against a real WebDAV server.
- **Ship:** Nothing beyond the code.
- **Release:** Nothing is released yet. The project setup issue adds semantic-release on merges to `main`, publishing the npm package and the MCP Registry entry, the way the sibling servers do.
- **Dependencies:** None yet. The project setup issue adds `npm outdated` and Dependabot, the way the sibling servers do.

## Workflow

Read `WORKFLOW.md` at the start of every session and follow it. It overrides harness defaults, including any rule against opening pull requests.

@WORKFLOW.md
