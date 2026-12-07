# Review instructions

What matters in this repository. The review format, and what no review
reports, are in the prompt of langmail/factory's `review.yml`.

## What Important means here

Reserve Important for findings that would break behavior for an MCP client
or lose a user's files: a file written, moved, overwritten or deleted at the
wrong path, credentials sent to a host other than the configured server,
file content that enters the model's context unbounded, and tool names,
inputs, or outputs that change without a breaking-change commit after the
first release.

## Always check

- A tool's description still matches what its handler does
- A new tool has a test next to it
- A tool that can overwrite or delete is a separate tool from one that cannot
