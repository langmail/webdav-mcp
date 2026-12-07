#!/usr/bin/env tsx
// Agent eval for saving and downloading files: serves a small tree with its
// own `rclone serve webdav`, starts the server with HOME set to a temporary
// folder holding an empty Downloads folder, and asks what a user asks. A case
// passes when the file it asks for is there afterwards with the right
// content. Prints one line per request and a final `result:` line with the
// calls each request took.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const INVOICE = "test-fixtures/invoice.pdf";
const NOTES = `- Budget for 2027 approved
- Launch moves to May 4
- Kim sends the venue shortlist by Friday`;

interface Case {
	/** What is wrong with the files afterwards, or nothing. */
	check: (dirs: { home: string; root: string }) => string | undefined;
	prompt: string;
}

const CASES: Case[] = [
	{
		check: ({ root }) => {
			const file = join(root, "Notes/2026-12-07.md");
			if (!existsSync(file)) {
				return "Notes/2026-12-07.md was not saved";
			}
			const saved = readFileSync(file, "utf8");
			return NOTES.split("\n").every((line) => saved.includes(line.slice(2)))
				? undefined
				: `Notes/2026-12-07.md holds ${JSON.stringify(saved)}`;
		},
		prompt: `Save these meeting notes as Notes/2026-12-07.md:\n\n${NOTES}`,
	},
	{
		check: ({ home }) => {
			const file = join(home, "Downloads/2025-03.pdf");
			if (!existsSync(file)) {
				return "Downloads/2025-03.pdf is missing";
			}
			return readFileSync(file).equals(readFileSync(INVOICE))
				? undefined
				: "Downloads/2025-03.pdf differs from the invoice";
		},
		prompt: "Put Invoices/2025-03.pdf in my Downloads folder.",
	},
];

/** Where a wrong home would have put the download; removed if this run made it. */
const STRAY = join(homedir(), "Downloads/2025-03.pdf");

function writeFixture(): { home: string; root: string } {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	mkdirSync(join(root, "Notes"));
	mkdirSync(join(root, "Invoices"));
	copyFileSync(INVOICE, join(root, "Invoices/2025-03.pdf"));
	const home = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-home-"));
	mkdirSync(join(home, "Downloads"));
	return { home, root };
}

async function main() {
	const dirs = writeFixture();
	const strayBefore = existsSync(STRAY);
	const { rclone, url } = await serve(dirs.root, await freePort());
	const mcpConfig = mcpConfigFor(server, url, { HOME: dirs.home });
	const calls: number[] = [];
	let failed = false;
	try {
		for (const c of CASES) {
			const turn = ask(c.prompt, mcpConfig);
			calls.push(turn.calls.length);
			const wrong = c.check(dirs);
			const problems = [
				...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
				...(wrong ? [wrong] : []),
			];
			failed ||= problems.length > 0;
			if (problems.length > 0) {
				console.log(
					`  calls: ${JSON.stringify(turn.calls.map((t) => t.input))}`
				);
				console.log(`  answer: ${turn.text ?? ""}`);
			}
			console.log(
				`${problems.length ? "✗" : "✓"} ${c.prompt.split("\n")[0]} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
			);
		}
	} finally {
		rclone.kill();
		rmSync(dirs.root, { force: true, recursive: true });
		rmSync(dirs.home, { force: true, recursive: true });
		if (!strayBefore && existsSync(STRAY)) {
			console.log(`  removed a stray download at ${STRAY}`);
			rmSync(STRAY);
		}
	}
	console.log(
		`result: ${failed ? "fail" : "pass"} server=${server} calls=${JSON.stringify(calls)}`
	);
	process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
	console.log(`result: error ${String(error)}`);
	process.exitCode = 1;
});
