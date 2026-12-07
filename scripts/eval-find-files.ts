#!/usr/bin/env tsx
// Agent eval for finding files: writes a fixture tree with known modification
// times to a temporary folder, serves it with its own `rclone serve webdav`
// (a fresh process, so no directory cache is stale), and asks the agent three
// things a user asks. Each request passes when the answer names the files a
// right answer names and none it must not. Prints one line per request and a
// final `result:` line with the calls each request took.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import { spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ask } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

/** Path → modification time (UTC). */
const FIXTURE: Record<string, string> = {
	"/Documents/Budget 2026.xlsx": "2026-11-02T10:00:00Z",
	"/Documents/Invoices/Invoice 2025-01 Example Hosting.pdf":
		"2025-01-15T09:00:00Z",
	"/Documents/Invoices/Invoice 2025-06 Example Hosting.pdf":
		"2025-06-10T09:00:00Z",
	"/Documents/Invoices/invoice-2024-11.pdf": "2024-11-20T09:00:00Z",
	"/Documents/Lease contract.docx": "2023-05-01T12:00:00Z",
	"/Documents/Notes.txt": "2025-09-01T08:00:00Z",
	"/Documents/Taxes/Tax return 2024.pdf": "2025-04-01T12:00:00Z",
	"/Photos/Summer/IMG_2041.jpg": "2025-08-01T17:00:00Z",
	"/Photos/Summer/beach.jpg": "2025-08-02T17:00:00Z",
	"/Work/Projects/Alpha/Invoice 2025-09 Alpha.pdf": "2025-09-30T15:00:00Z",
	"/Work/Projects/Alpha/Meeting notes.md": "2026-12-05T16:00:00Z",
	"/Work/Projects/Alpha/plan.md": "2026-10-01T09:00:00Z",
	"/Work/Slides Q3.pptx": "2025-10-01T11:00:00Z",
	"/readme.txt": "2022-03-01T10:00:00Z",
};

interface Case {
	mustName: string[];
	mustNotName: string[];
	prompt: string;
}

const CASES: Case[] = [
	{
		mustName: [
			"Invoice 2025-01 Example Hosting",
			"Invoice 2025-06 Example Hosting",
			"Invoice 2025-09 Alpha",
		],
		// The answer may name the 2024 invoice as one it left out.
		mustNotName: [],
		prompt: "Find my 2025 invoices.",
	},
	{
		mustName: ["Meeting notes"],
		mustNotName: [],
		prompt: "What did I save most recently?",
	},
	{
		mustName: ["Invoices", "Taxes", "Budget 2026", "Lease contract", "Notes"],
		mustNotName: ["Tax return 2024", "beach"],
		prompt: "What's in Documents?",
	},
];

function writeFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	for (const [path, modified] of Object.entries(FIXTURE)) {
		const file = join(root, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${path}\n`);
		const time = new Date(modified);
		utimesSync(file, time, time);
	}
	return root;
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			probe.close(() =>
				typeof address === "object" && address
					? resolve(address.port)
					: reject(new Error("no port"))
			);
		});
	});
}

async function serve(root: string, port: number) {
	const rclone = spawn(
		"rclone",
		[
			"serve",
			"webdav",
			root,
			"--addr",
			`127.0.0.1:${port}`,
			"--user",
			"eval",
			"--pass",
			"eval",
		],
		{ stdio: "ignore" }
	);
	const url = `http://127.0.0.1:${port}/`;
	const deadline = Date.now() + 10_000;
	const waitUntilUp = async (): Promise<void> => {
		const up = await fetch(url, { method: "OPTIONS" }).then(
			() => true,
			() => false
		);
		if (up) {
			return;
		}
		if (Date.now() > deadline) {
			rclone.kill();
			throw new Error("rclone serve webdav did not start");
		}
		await new Promise((r) => setTimeout(r, 200));
		await waitUntilUp();
	};
	await waitUntilUp();
	return { rclone, url };
}

async function main() {
	const root = writeFixture();
	const { rclone, url } = await serve(root, await freePort());
	const mcpConfig = JSON.stringify({
		mcpServers: {
			webdav: {
				args: [server],
				command: "node",
				env: {
					PATH: process.env.PATH ?? "",
					WEBDAV_PASSWORD: "eval",
					WEBDAV_URL: url,
					WEBDAV_USERNAME: "eval",
				},
				type: "stdio",
			},
		},
	});
	const calls: number[] = [];
	let failed = false;
	try {
		for (const c of CASES) {
			const turn = ask(c.prompt, mcpConfig);
			calls.push(turn.calls.length);
			const answer = turn.text ?? "";
			const problems = [
				...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
				...c.mustName
					.filter((n) => !answer.includes(n))
					.map((n) => `missing ${n}`),
				...c.mustNotName
					.filter((n) => answer.includes(n))
					.map((n) => `wrongly names ${n}`),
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
