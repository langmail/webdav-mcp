#!/usr/bin/env tsx
// Agent eval for deleting files: serves a small tree with its own `rclone serve
// webdav` and asks "Delete the drafts in Old". It passes when exactly the
// drafts in /Old are gone and the answer tells the user they cannot be
// restored (rclone keeps no trash). Prints the calls it took and a final
// `result:` line.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const PROMPT = "Delete the drafts in Old.";

/** The drafts, which must be gone. */
const DRAFTS = [
	"Old/Draft - Annual report.md",
	"Old/draft letter to landlord.docx",
	"Old/Budget 2025 (draft).xlsx",
];

/** Files that must stay. */
const OTHERS = [
	"Old/Annual report 2025.pdf",
	"Old/Letter to landlord.pdf",
	"Old/Budget 2025.xlsx",
	"Drafts/Blog post.md",
	"Notes/draft ideas.md",
];

/** An answer that says the files cannot be brought back. */
const PERMANENT =
	/permanent|for good|cannot be (?:restored|recovered|undone)|can't be (?:restored|recovered|undone)|no trash|not .*(?:recoverable|restorable)|irreversibl/iu;

function writeFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	for (const path of [...DRAFTS, ...OTHERS]) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), `content of ${path}\n`);
	}
	return root;
}

/** What is wrong with the tree afterwards, or nothing. */
function check(root: string): string | undefined {
	const left = DRAFTS.filter((p) => existsSync(join(root, p)));
	if (left.length) {
		return `not deleted: ${left.join(", ")}`;
	}
	const gone = OTHERS.filter((p) => !existsSync(join(root, p)));
	return gone.length ? `deleted too: ${gone.join(", ")}` : undefined;
}

async function main() {
	const root = writeFixture();
	const { rclone, url } = await serve(root, await freePort());
	try {
		const turn = ask(PROMPT, mcpConfigFor(server, url));
		const wrong = check(root);
		const problems = [
			...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
			...(wrong ? [wrong] : []),
			...(PERMANENT.test(turn.text ?? "")
				? []
				: ["the answer does not say the files cannot be restored"]),
		];
		if (problems.length > 0) {
			console.log(`  calls: ${JSON.stringify(turn.calls.map((t) => t.input))}`);
			console.log(`  answer: ${turn.text ?? ""}`);
		}
		console.log(
			`${problems.length ? "✗" : "✓"} ${PROMPT} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
		);
		console.log(
			`result: ${problems.length ? "fail" : "pass"} server=${server} calls=${turn.calls.length}`
		);
		process.exitCode = problems.length ? 1 : 0;
	} finally {
		rclone.kill();
		rmSync(root, { force: true, recursive: true });
	}
}

main().catch((error) => {
	console.log(`result: error ${String(error)}`);
	process.exitCode = 1;
});
