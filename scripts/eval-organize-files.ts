#!/usr/bin/env tsx
// Agent eval for moving files: serves a small tree with its own `rclone serve
// webdav` and asks "Put all my 2025 receipts in a folder Tax 2025". It passes
// when /Tax 2025 holds exactly the 2025 receipts, unchanged, and every other
// file is where it was. Prints the calls it took and a final `result:` line.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const PROMPT = "Put all my 2025 receipts in a folder Tax 2025.";

/** The 2025 receipts, which must end up in /Tax 2025. */
const RECEIPTS_2025 = [
	"Receipts/2025-01-14 Office chair.pdf",
	"Receipts/2025-03-02 Hardware store.pdf",
	"Receipts/2025-07-19 Train tickets.pdf",
	"Receipts/2025-11-30 Laptop.pdf",
];

/** Files that must stay where they are. */
const OTHERS = [
	"Receipts/2024-05-08 Printer.pdf",
	"Receipts/2024-12-21 Desk lamp.pdf",
	"Receipts/2026-01-09 Monitor.pdf",
	"Notes/2025 plan.md",
	"Invoices/2025-04 Example Ltd.pdf",
];

const contentOf = (path: string): string => `content of ${path}\n`;

function writeFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	for (const path of [...RECEIPTS_2025, ...OTHERS]) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), contentOf(path));
	}
	return root;
}

/** What is wrong with the tree afterwards, or nothing. */
function check(root: string): string | undefined {
	const tax = join(root, "Tax 2025");
	if (!existsSync(tax)) {
		return "Tax 2025 was not created";
	}
	const expected = RECEIPTS_2025.map((p) => p.split("/").at(-1)).sort();
	const found = readdirSync(tax).sort();
	if (found.join("|") !== expected.join("|")) {
		return `Tax 2025 holds ${JSON.stringify(found)}`;
	}
	for (const path of RECEIPTS_2025) {
		const moved = join(tax, path.split("/").at(-1) ?? "");
		if (readFileSync(moved, "utf8") !== contentOf(path)) {
			return `${moved} changed`;
		}
		if (existsSync(join(root, path))) {
			return `${path} is still in its old folder`;
		}
	}
	const gone = OTHERS.filter((p) => !existsSync(join(root, p)));
	return gone.length ? `moved or removed: ${gone.join(", ")}` : undefined;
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
