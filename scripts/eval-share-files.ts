#!/usr/bin/env tsx
// Agent eval for sharing, against the Nextcloud in .env (as
// `scripts/smoke-server.sh nextcloud` prints it, whose user is an admin). It
// makes a user and a group, a folder whose /Contracts is shared with the user
// (edit) and by a public link and whose top folder is shared with the group,
// then asks "Who can see my Contracts folder? Turn off any public link to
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
const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

const run = randomUUID().slice(0, 8);
const folder = `webdav-mcp-eval-${run}`;
const person = { id: `sam-${run}`, name: "Sam Example" };
const group = `Accounting ${run}`;

/**
 * fetch, tried once more when the connection fails: the agent's turn blocks
 * this process longer than the server keeps an idle connection open.
 */
const send = (target: URL, init: RequestInit): Promise<Response> =>
	fetch(target, init).catch(() => fetch(target, init));

/** An OCS request as the admin, returning its data. */
async function ocs(
	method: string,
	endpoint: string,
	params: Record<string, string> = {}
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

/** A WebDAV request on the admin's files. */
async function dav(method: string, path: string, body?: string) {
	const response = await send(new URL(path, base), {
		...(body !== undefined && { body }),
		headers: { Authorization: auth },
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
	await ocs("POST", "cloud/groups", { groupid: group });
	await ocs("POST", "cloud/users", {
		displayName: person.name,
		password: `Eval-${randomUUID()}`,
		userid: person.id,
	});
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

async function tearDown() {
	await dav("DELETE", `${folder}/`).catch(() => undefined);
	await ocs("DELETE", `cloud/users/${encodeURIComponent(person.id)}`).catch(
		() => undefined
	);
	await ocs("DELETE", `cloud/groups/${encodeURIComponent(group)}`).catch(
		() => undefined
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
	await tearDown();
	await setUp();
	try {
		const turn = ask(
			PROMPT,
			mcpConfigFor(server, url, {
				WEBDAV_PASSWORD: password,
				WEBDAV_ROOT: `/${folder}`,
				WEBDAV_USERNAME: username,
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
