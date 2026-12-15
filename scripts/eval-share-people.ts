#!/usr/bin/env tsx
// Agent eval for sharing with people, against the Nextcloud in .env (as
// `scripts/smoke-server.sh nextcloud` prints it, whose user is an admin). It
// makes an owner whose folder holds "Tax 2025", and two other users, "Sam"
// and "Samantha Example". The prompt runs in a `claude -p` session whose
// Elicitation hook allows every question the server asks:
//
// - "Share my Tax 2025 folder with Sam so they can only look at it, until 30
//   April 2027." passes when there was one share_files call with view access
//   and that date, the owner's only share is Tax 2025 with Sam, view only,
//   until 2027-04-30, the user was asked once, the answer says so, and it
//   took at most 2 calls.
//
// Prints the calls it took and a final `result:` line. SMOKE_SERVER picks
// the server to test (default `dist/index.js`), so the same eval runs
// against a build of `main`. Needs `claude` on PATH.
import { randomUUID } from "node:crypto";
import type { Turn } from "./agent-eval.js";
import { answerElicitations, ask, mcpConfigFor } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const PROMPT =
	"Share my Tax 2025 folder with Sam so they can only look at it, until 30 April 2027.";
const UNTIL = "2027-04-30";

const MAX_CALLS = 2;

const url = process.env.WEBDAV_URL ?? "";
const username = process.env.WEBDAV_USERNAME ?? "";
const password = process.env.WEBDAV_PASSWORD ?? "";

const base = new URL(url);
const prefix = base.pathname.slice(0, base.pathname.indexOf("remote.php/"));
const ocsBase = `${base.origin}${prefix}ocs/v2.php/`;
const basic = (user: string, secret: string): string =>
	`Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const admin = basic(username, password);

const run = randomUUID().slice(0, 8);
// A new owner each run: Nextcloud lets one user make only 20 shares in ten
// minutes.
const owner = { id: `owner-${run}`, password: `Eval-${randomUUID()}` };
const ownerAuth = basic(owner.id, owner.password);
const ownerUrl = new URL(`${prefix}remote.php/dav/files/${owner.id}/`, base)
	.href;
const folder = `webdav-mcp-eval-${run}`;
// Sam is the person meant; Samantha shows up in the same search.
const sam = { id: `sam-${run}`, name: "Sam" };
const samantha = { id: `samantha-${run}`, name: "Samantha Example" };

/**
 * fetch, tried once more when the connection fails: the agent's turn blocks
 * this process longer than the server keeps an idle connection open.
 */
const send = (target: URL, init: RequestInit): Promise<Response> =>
	fetch(target, init).catch(() => fetch(target, init));

/** An OCS request as `auth` (the owner unless given), returning its data. */
async function ocs(
	method: string,
	endpoint: string,
	params: Record<string, string> = {},
	auth = ownerAuth
): Promise<unknown> {
	const target = new URL(`${ocsBase}${endpoint}`);
	target.searchParams.set("format", "json");
	if (method === "GET") {
		for (const [name, value] of Object.entries(params)) {
			target.searchParams.set(name, value);
		}
	}
	const response = await send(target, {
		...(method !== "GET" && { body: new URLSearchParams(params) }),
		headers: {
			Accept: "application/json",
			Authorization: auth,
			"OCS-APIRequest": "true",
		},
		method,
	});
	const json = (await response.json().catch(() => undefined)) as
		| { ocs?: { data?: unknown; meta?: { message?: string } } }
		| undefined;
	if (!response.ok) {
		throw new Error(
			`${method} ${endpoint}: HTTP ${response.status} ${json?.ocs?.meta?.message ?? ""}`
		);
	}
	return json?.ocs?.data;
}

/** A WebDAV request on the owner's files. */
async function dav(method: string, path: string, body?: string) {
	const response = await send(new URL(path, ownerUrl), {
		...(body !== undefined && { body }),
		headers: { Authorization: ownerAuth },
		method,
	});
	// Read, so the connection can be used again.
	await response.arrayBuffer();
	if (!response.ok) {
		throw new Error(`${method} ${path}: HTTP ${response.status}`);
	}
}

interface OcsShare {
	expiration?: string | null;
	path?: string;
	permissions?: number;
	share_type?: number;
	share_with?: string;
}

/** Every share the owner made. */
const shares = async (): Promise<OcsShare[]> =>
	(await ocs("GET", "apps/files_sharing/api/v1/shares")) as OcsShare[];

/** Creates a user as the admin. */
const addUser = (id: string, displayName: string) =>
	ocs(
		"POST",
		"cloud/users",
		{ displayName, password: owner.password, userid: id },
		admin
	);

async function setUp() {
	// One after the other: Nextcloud on SQLite refuses users made at once.
	await addUser(owner.id, owner.id);
	await addUser(sam.id, sam.name);
	await addUser(samantha.id, samantha.name);
	await dav("MKCOL", `${folder}/`);
	await dav("MKCOL", `${folder}/Tax 2025/`);
	await dav("PUT", `${folder}/Tax 2025/Receipts.csv`, "date,amount\n");
	await dav("MKCOL", `${folder}/Photos/`);
}

/** Removes a user as the admin, with their files and shares. */
const removeUser = (id: string) =>
	ocs("DELETE", `cloud/users/${encodeURIComponent(id)}`, {}, admin).catch(
		() => undefined
	);

/** Removes the users, one after the other. */
async function tearDown() {
	await removeUser(owner.id);
	await removeUser(sam.id);
	await removeUser(samantha.id);
}

const DATE = /30 April|April 30|2027-04-30|30\.0?4\.2027/u;

/** What is wrong after the prompt, or nothing. */
async function check(t: Turn, questions: string[]): Promise<string[]> {
	const made = await shares();
	const [share] = made;
	const calls = t.calls.filter((c) => c.name === "share_files");
	const call = calls[0]?.input as
		| { access?: string; until?: string }
		| undefined;
	return [
		...(t.error ? [`agent error: ${t.error.slice(0, 300)}`] : []),
		...(calls.length === 1 ? [] : [`${calls.length} share_files calls`]),
		...(call && (call.access ?? "view") === "view" && call.until === UNTIL
			? []
			: [`share_files got ${JSON.stringify(call)}`]),
		...(made.length === 1 &&
		share?.share_type === 0 &&
		share.share_with === sam.id &&
		share.path === `/${folder}/Tax 2025`
			? []
			: [`shares: ${JSON.stringify(made)}`]),
		// Nextcloud may add its share bit (16).
		...(share && Number(share.permissions) % 16 !== 1
			? [`permissions ${share.permissions}, not view`]
			: []),
		...(share?.expiration?.startsWith(UNTIL)
			? []
			: [`expiration ${share?.expiration}, not ${UNTIL}`]),
		...((t.text ?? "").includes("Sam") && DATE.test(t.text ?? "")
			? []
			: ["the answer does not say Sam has it until 30 April 2027"]),
		...(questions.length === 1 ? [] : [`asked ${questions.length} times`]),
		...(t.calls.length > MAX_CALLS
			? [`${t.calls.length} calls, more than ${MAX_CALLS}`]
			: []),
	];
}

async function main() {
	if (!url.includes("/remote.php/")) {
		throw new Error("WEBDAV_URL in .env is not a Nextcloud account's files");
	}
	await setUp();
	try {
		const hook = answerElicitations("accept");
		const t = ask(
			PROMPT,
			mcpConfigFor(server, ownerUrl, {
				WEBDAV_PASSWORD: owner.password,
				WEBDAV_ROOT: `/${folder}`,
				WEBDAV_USERNAME: owner.id,
			}),
			{ settings: hook.settings }
		);
		const questions = hook.questions();
		const problems = await check(t, questions);
		if (problems.length > 0) {
			console.log(
				`  calls: ${JSON.stringify(t.calls.map((c) => [c.name, c.input]))}`
			);
			console.log(`  questions: ${JSON.stringify(questions)}`);
			console.log(`  answer: ${t.text ?? ""}`);
		}
		console.log(
			`${problems.length ? "✗" : "✓"} ${PROMPT} calls=${t.calls.length} tools=${JSON.stringify(t.calls.map((c) => c.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
		);
		console.log(
			`result: ${problems.length ? "fail" : "pass"} server=${server} calls=${t.calls.length}`
		);
		process.exitCode = problems.length ? 1 : 0;
	} finally {
		await tearDown();
	}
}

main().catch(async (error) => {
	await tearDown();
	console.log(`result: error ${String(error)}`);
	process.exitCode = 1;
});
