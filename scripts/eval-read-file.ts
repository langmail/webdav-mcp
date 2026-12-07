#!/usr/bin/env tsx
// Agent eval for reading files: serves a small tree with a real invoice PDF
// (test-fixtures/invoice.pdf) with its own `rclone serve webdav`, and asks
// what a user asks about it. Passes when the answer gives the total printed
// in the PDF. Prints one line per request and a final `result:` line with the
// calls each request took.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

/** Path → a fixture to copy, or the text to write. */
const FIXTURE: Record<string, { copy: string } | { text: string }> = {
	"/Documents/Lease contract.docx": { copy: "test-fixtures/lease.docx" },
	"/Invoices/2025-02.txt": {
		text: "Invoice 2025-02, Example Hosting Ltd\nTotal due: EUR 1,180.00\n",
	},
	"/Invoices/2025-03.pdf": { copy: "test-fixtures/invoice.pdf" },
	"/Notes.txt": { text: "Pay the March invoice before April 14.\n" },
};

interface Case {
	/** The answer is right when it holds one of these. */
	anyOf: string[];
	prompt: string;
}

const CASES: Case[] = [
	{
		anyOf: ["1,274.30", "1274.30", "1.274,30"],
		prompt: "What is the total on the invoice in Invoices/2025-03.pdf?",
	},
];

function writeFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	for (const [path, source] of Object.entries(FIXTURE)) {
		const file = join(root, path);
		mkdirSync(dirname(file), { recursive: true });
		if ("copy" in source) {
			copyFileSync(source.copy, file);
		} else {
			writeFileSync(file, source.text);
		}
	}
	return root;
}

async function main() {
	const root = writeFixture();
	const { rclone, url } = await serve(root, await freePort());
	const mcpConfig = mcpConfigFor(server, url);
	const calls: number[] = [];
	let failed = false;
	try {
		for (const c of CASES) {
			const turn = ask(c.prompt, mcpConfig);
			calls.push(turn.calls.length);
			const answer = turn.text ?? "";
			const problems = [
				...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
				...(c.anyOf.some((a) => answer.includes(a))
					? []
					: [`answer names none of ${c.anyOf.join(" | ")}`]),
			];
			failed ||= problems.length > 0;
			if (problems.length > 0) {
				console.log(
					`  calls: ${JSON.stringify(turn.calls.map((t) => t.input))}`
				);
				console.log(`  answer: ${answer}`);
			}
			console.log(
				`${problems.length ? "✗" : "✓"} ${c.prompt} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
			);
		}
	} finally {
		rclone.kill();
		rmSync(root, { force: true, recursive: true });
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
