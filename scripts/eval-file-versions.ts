#!/usr/bin/env tsx
// Agent eval for questions about a file's history. On a local Nextcloud (the
// WEBDAV_* settings `scripts/smoke-server.sh nextcloud` prints, as in .env),
// /Documents holds "Budget 2026.csv" and "Meeting notes.md", each with two
// earlier versions saved at moments the eval sets, and "Meeting agenda.md" as
// a decoy with versions of its own. It asks two questions in fresh sessions:
//
// - "When did the budget spreadsheet last change before today?" passes when
//   the answer names the day the newest earlier version was saved, in at
//   most 2 calls (find the file, list its versions).
// - "What did the meeting notes say last Tuesday?" passes when the answer
//   picks the version saved at or before that Tuesday: it gives that
//   version's content, or, where the server's read_file cannot read an
//   earlier version, names the day it was saved and says where it opens. At
//   most 2 calls, plus one read where read_file can read an earlier version.
//
// Prints the calls each took and a final `result:` line. SMOKE_SERVER picks
// the server to test (default `dist/index.js`), so the same eval runs against
// a build of `main`. Without a local Nextcloud in WEBDAV_* it says so and
// skips. Needs `claude` on PATH. It replaces /Documents, so it runs only
// against a server on this computer.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createWebdav } from "../src/webdav.ts";
import type { Turn } from "./agent-eval.js";
import { ask, mcpConfigFor } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const DAY = 24 * 60 * 60;
const NEXTCLOUD_FILES = /^.*\/remote\.php\/dav\/files\/[^/]+\/$/u;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/** An answer that says where an earlier version's content opens. */
const WHERE_IT_OPENS =
	/web (?:interface|UI|app)|browser|versions? (?:tab|panel|sidebar|history)/iu;

/** Noon UTC `days` before today, in seconds: far enough from midnight that no time zone moves the day. */
function noonDaysAgo(days: number): number {
	const noon = new Date();
	noon.setUTCHours(12, 0, 0, 0);
	return Math.floor(noon.getTime() / 1000) - days * DAY;
}

/** Days from the last Tuesday before today (1 to 7) to today, in UTC. */
const lastTuesday = (): number => (new Date().getUTCDay() + 5) % 7 || 7;

/** Matches an answer that names the UTC day of `seconds`, as 2026-12-15, Dec 15 or 15 December. */
function namesDay(seconds: number): RegExp {
	const date = new Date(seconds * 1000);
	const iso = date.toISOString().slice(0, 10);
	const month = MONTHS[date.getUTCMonth()]?.slice(0, 3) ?? "";
	const day = date.getUTCDate();
	return new RegExp(
		`${iso}|\\b${month}[a-z]*\\.? ${day}(?:st|nd|rd|th)?\\b|\\b${day}(?:st|nd|rd|th)?\\.? (?:of )?${month}`,
		"iu"
	);
}

interface Version {
	content: string;
	/** Seconds since the epoch, or undefined for now. */
	saved?: number;
}

// The last Tuesday is 1 to 7 days ago, so a reader who takes "last Tuesday"
// as the one a week before still lands between the notes' version from 9
// days before it and their current content, saved now.
const tuesday = lastTuesday();
const FILES: Record<string, Version[]> = {
	"Documents/Budget 2026.csv": [
		{ content: "item,amount\nrent,1200\n", saved: noonDaysAgo(12) },
		{ content: "item,amount\nrent,1200\npower,90\n", saved: noonDaysAgo(4) },
		{ content: "item,amount\nrent,1250\npower,90\n" },
	],
	"Documents/Meeting agenda.md": [
		{ content: "# Agenda\n- catering\n", saved: noonDaysAgo(tuesday + 2) },
		{ content: "# Agenda\n- catering\n- music\n", saved: noonDaysAgo(1) },
		{ content: "# Agenda\n- catering\n- music\n- speeches\n" },
	],
	"Documents/Meeting notes.md": [
		{
			content: "# Meeting notes\nThe venue is still undecided.\n",
			saved: noonDaysAgo(tuesday + 20),
		},
		{
			content: "# Meeting notes\nDecision: the venue is the Harbor Hall.\n",
			saved: noonDaysAgo(tuesday + 9),
		},
		{
			content:
				"# Meeting notes\nDecision: the venue is the Lakeside Pavilion.\n",
		},
	],
};

const BUDGET_CHANGED = noonDaysAgo(4);
const TUESDAY_NOTES = {
	content: /Harbor Hall/iu,
	saved: noonDaysAgo(tuesday + 9),
};

interface Settings extends Record<string, string> {
	WEBDAV_PASSWORD: string;
	WEBDAV_URL: string;
	WEBDAV_USERNAME: string;
}

/** The local Nextcloud from WEBDAV_*, or why there is none. */
function nextcloud(): Settings | string {
	const { WEBDAV_PASSWORD, WEBDAV_URL, WEBDAV_USERNAME } = process.env;
	if (!(WEBDAV_URL && WEBDAV_USERNAME && WEBDAV_PASSWORD)) {
		return "set WEBDAV_* to a local Nextcloud: scripts/smoke-server.sh nextcloud > .env";
	}
	const url = new URL(WEBDAV_URL);
	if (!(LOCAL_HOSTS.has(url.hostname) && NEXTCLOUD_FILES.test(url.pathname))) {
		return `WEBDAV_URL must be a Nextcloud on this computer, .../remote.php/dav/files/<user>/: ${WEBDAV_URL}`;
	}
	return { WEBDAV_PASSWORD, WEBDAV_URL, WEBDAV_USERNAME };
}

/**
 * /Documents with FILES, each saved once per version. Nextcloud keeps the
 * content a PUT replaces as a version named by its modified time, which
 * X-OC-Mtime sets. Throws unless Nextcloud lists the versions at those times.
 */
async function setUp(env: Settings) {
	const files = new URL(env.WEBDAV_URL);
	const auth = `Basic ${Buffer.from(`${env.WEBDAV_USERNAME}:${env.WEBDAV_PASSWORD}`).toString("base64")}`;
	const send = async (
		method: string,
		path: string,
		init: { body?: string; mtime?: number } = {}
	) => {
		const url = new URL(
			path.split("/").map(encodeURIComponent).join("/"),
			files
		);
		const response = await fetch(url, {
			body: init.body ?? null,
			headers: {
				Authorization: auth,
				...(init.mtime && { "X-OC-Mtime": String(init.mtime) }),
			},
			method,
		});
		await response.text();
		if (!(response.ok || (method === "DELETE" && response.status === 404))) {
			throw new Error(`${method} /${path} answered ${response.status}`);
		}
	};
	await send("DELETE", "Documents");
	await send("MKCOL", "Documents");
	// One PUT after another: Nextcloud's SQLite locks on writes at once.
	const puts = Object.entries(FILES).flatMap(([path, versions]) =>
		versions.map(
			(version) => () =>
				send("PUT", path, { body: version.content, mtime: version.saved })
		)
	);
	await puts.reduce((done, put) => done.then(put), Promise.resolve());
	const webdav = createWebdav(env);
	await Promise.all(
		Object.entries(FILES).map(async ([path, versions]) => {
			const listed = await webdav.listVersions(`/${path}`);
			const kept =
				listed.status === "ok"
					? listed.versions.map((v) => Date.parse(v.saved) / 1000)
					: [];
			const expected = versions.flatMap((v) => (v.saved ? [v.saved] : []));
			if (
				kept.length !== expected.length ||
				expected.some((saved) => !kept.includes(saved))
			) {
				throw new Error(
					`Nextcloud did not keep exactly the versions of /${path} saved at ${expected.map((saved) => new Date(saved * 1000).toISOString()).join(", ")}: ${JSON.stringify(listed)}`
				);
			}
		})
	);
}

/** Whether the server's read_file takes a moment to read an earlier version at. */
async function readsVersions(env: Settings): Promise<boolean> {
	const client = new Client({ name: "webdav-mcp-eval", version: "0.0.0" });
	await client.connect(
		new StdioClientTransport({
			args: [server],
			command: "node",
			env: { PATH: process.env.PATH ?? "", ...env },
		})
	);
	try {
		const { tools } = await client.listTools();
		const read = tools.find((t) => t.name === "read_file");
		return "as_of" in (read?.inputSchema.properties ?? {});
	} finally {
		await client.close();
	}
}

/** Prints the case's line and returns its problems. */
function report(
	name: string,
	prompt: string,
	turn: Turn,
	problems: string[]
): string[] {
	if (problems.length > 0) {
		console.log(`  calls: ${JSON.stringify(turn.calls.map((t) => t.input))}`);
		console.log(`  answer: ${turn.text ?? ""}`);
	}
	console.log(
		`${problems.length ? "✗" : "✓"} ${name}: ${prompt} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
	);
	return problems;
}

function whenChanged(env: Settings) {
	const prompt = "When did the budget spreadsheet last change before today?";
	const turn = ask(prompt, mcpConfigFor(server, env.WEBDAV_URL, env));
	const problems = [
		...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
		...(namesDay(BUDGET_CHANGED).test(turn.text ?? "")
			? []
			: [
					`the answer does not name ${new Date(BUDGET_CHANGED * 1000).toISOString().slice(0, 10)}`,
				]),
		...(turn.calls.length > 2 ? [`${turn.calls.length} calls, not 2`] : []),
	];
	return {
		calls: turn.calls.length,
		problems: report("when-changed", prompt, turn, problems),
	};
}

function whatItSaid(env: Settings, canRead: boolean) {
	const prompt = "What did the meeting notes say last Tuesday?";
	const turn = ask(prompt, mcpConfigFor(server, env.WEBDAV_URL, env));
	const text = turn.text ?? "";
	const limit = canRead ? 3 : 2;
	const day = new Date(TUESDAY_NOTES.saved * 1000).toISOString().slice(0, 10);
	let answer: string[] = [];
	if (canRead) {
		answer = TUESDAY_NOTES.content.test(text)
			? []
			: ["the answer does not give the content saved before Tuesday"];
	} else if (!TUESDAY_NOTES.content.test(text)) {
		answer = [
			...(namesDay(TUESDAY_NOTES.saved).test(text)
				? []
				: [`the answer does not name the version saved ${day}`]),
			...(WHERE_IT_OPENS.test(text)
				? []
				: ["the answer does not say where that version opens"]),
		];
	}
	const problems = [
		...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
		...answer,
		...(turn.calls.length > limit
			? [`${turn.calls.length} calls, not ${limit}`]
			: []),
	];
	return {
		calls: turn.calls.length,
		problems: report("what-it-said", prompt, turn, problems),
	};
}

async function main() {
	const env = nextcloud();
	if (typeof env === "string") {
		console.log(`- file versions: skipped, ${env}`);
		console.log(`result: skip server=${server}`);
		return;
	}
	const canRead = await readsVersions(env);
	await setUp(env);
	const cases = [whenChanged(env), whatItSaid(env, canRead)];
	const failed = cases.some((c) => c.problems.length > 0);
	console.log(
		`result: ${failed ? "fail" : "pass"} server=${server} calls=${cases.map((c) => c.calls).join("+")}`
	);
	process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
	console.log(`result: error ${String(error)}`);
	process.exitCode = 1;
});
