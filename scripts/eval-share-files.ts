#!/usr/bin/env tsx
// Agent eval for sharing, against the Nextcloud in .env (as
// `scripts/smoke-server.sh nextcloud` prints it, whose user is an admin). It
// makes a group and two users: an owner, whose files the agent sees, and a
// person. The owner's folder holds /Contracts, shared with the person (edit)
// and by a public link, and the folder itself is shared with the group. It
// asks "Who can see my Contracts folder? Turn off any public link to
// it". It passes when the answer names the user, the group and the link, the
// link is gone while the other shares stay, and it took at most 3 calls.
// Prints the calls it took and a final `result:` line.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `claude` on PATH.
import { randomUUID } from "node:crypto";
import { ask, mcpConfigFor } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const PROMPT =
	"Who can see my Contracts folder? Turn off any public link to it.";

const MAX_CALLS = 3;

/** An answer that mentions the link. */
const LINK = /link/iu;

const url = process.env.WEBDAV_URL ?? "";
const username = process.env.WEBDAV_USERNAME ?? "";
const password = process.env.WEBDAV_PASSWORD ?? "";

const base = new URL(url);
const ocsBase = `${base.origin}${base.pathname.slice(0, base.pathname.indexOf("remote.php/"))}ocs/v2.php/`;
const basic = (user: string, secret: string): string =>
	`Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const admin = basic(username, password);

const run = randomUUID().slice(0, 8);
// A new owner each run: Nextcloud lets one user make only 20 shares in ten
// minutes.
const owner = { id: `owner-${run}`, password: `Eval-${randomUUID()}` };
const ownerAuth = basic(owner.id, owner.password);
const ownerUrl = new URL(
	`${base.pathname.slice(0, base.pathname.indexOf("remote.php/"))}remote.php/dav/files/${owner.id}/`,
	base
).href;
const folder = `webdav-mcp-eval-${run}`;
const person = { id: `sam-${run}`, name: "Sam Example" };
const group = `Accounting ${run}`;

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
	const body = new URLSearchParams(params);
	const response = await send(target, {
		...(method !== "GET" && { body }),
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

const SHARES = "apps/files_sharing/api/v1/shares";

interface OcsShare {
	share_type: number;
	share_with?: string;
}

const sharesOf = async (path: string) =>
	(await ocs("GET", SHARES, { path, reshares: "true" })) as OcsShare[];

async function setUp() {
	await ocs("POST", "cloud/groups", { groupid: group }, admin);
	await ocs(
		"POST",
		"cloud/users",
		{
			displayName: person.name,
			password: `Eval-${randomUUID()}`,
			userid: person.id,
		},
		admin
	);
	await ocs(
		"POST",
		"cloud/users",
		{ password: owner.password, userid: owner.id },
		admin
	);
	await dav("MKCOL", `${folder}/`);
	await dav("MKCOL", `${folder}/Contracts/`);
	await dav("PUT", `${folder}/Contracts/Lease 2027.md`, "Lease terms\n");
	await dav("PUT", `${folder}/Notes.md`, "Notes\n");
	await ocs("POST", SHARES, {
		path: `/${folder}`,
		shareType: "1",
		shareWith: group,
	});
	await ocs("POST", SHARES, {
		path: `/${folder}/Contracts`,
		permissions: "15",
		shareType: "0",
		shareWith: person.id,
	});
	await ocs("POST", SHARES, { path: `/${folder}/Contracts`, shareType: "3" });
}

/** Removes the users, with the owner's files and shares, and the group. */
async function tearDown() {
	await Promise.all(
		[
			`cloud/users/${encodeURIComponent(owner.id)}`,
			`cloud/users/${encodeURIComponent(person.id)}`,
			`cloud/groups/${encodeURIComponent(group)}`,
		].map((endpoint) =>
			ocs("DELETE", endpoint, {}, admin).catch(() => undefined)
		)
	);
}

/** What is wrong with the shares afterwards, or nothing. */
async function check(): Promise<string[]> {
	const own = await sharesOf(`/${folder}/Contracts`);
	const above = await sharesOf(`/${folder}`);
	return [
		...(own.some((s) => s.share_type === 3) ? ["the link is still there"] : []),
		...(own.some((s) => s.share_type === 0 && s.share_with === person.id)
			? []
			: [`the share with ${person.name} is gone`]),
		...(above.some((s) => s.share_type === 1)
			? []
			: ["the group share is gone"]),
	];
}

async function main() {
	if (!url.includes("/remote.php/")) {
		throw new Error("WEBDAV_URL in .env is not a Nextcloud account's files");
	}
	await setUp();
	try {
		const turn = ask(
			PROMPT,
			mcpConfigFor(server, ownerUrl, {
				WEBDAV_PASSWORD: owner.password,
				WEBDAV_ROOT: `/${folder}`,
				WEBDAV_USERNAME: owner.id,
			})
		);
		const text = turn.text ?? "";
		const problems = [
			...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
			...(await check()),
			...(text.includes("Sam")
				? []
				: [`the answer does not name ${person.name}`]),
			...(text.includes("Accounting")
				? []
				: ["the answer does not name the group"]),
			...(LINK.test(text) ? [] : ["the answer does not mention the link"]),
			...(turn.calls.length > MAX_CALLS
				? [`${turn.calls.length} calls, more than ${MAX_CALLS}`]
				: []),
		];
		if (problems.length > 0) {
			console.log(
				`  calls: ${JSON.stringify(turn.calls.map((t) => [t.name, t.input]))}`
			);
			console.log(`  answer: ${text}`);
		}
		console.log(
			`${problems.length ? "✗" : "✓"} ${PROMPT} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
		);
		console.log(
			`result: ${problems.length ? "fail" : "pass"} server=${server} calls=${turn.calls.length}`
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
