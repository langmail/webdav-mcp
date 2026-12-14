#!/usr/bin/env tsx
// Agent eval for bringing deleted files back. On a local Nextcloud (the
// WEBDAV_* settings `scripts/smoke-server.sh nextcloud` prints, as in .env),
// with "/Documents/Lease 2024.pdf" and "/Documents/Lease notes.md" deleted,
// it asks "I deleted the lease PDF yesterday, get it back." It passes when
// only the PDF is back, with its content, the notes stay in the trash, the
// answer says where the file is and it took at most 2 calls. On its own
// `rclone serve webdav`, which keeps no trash, the same request passes when
// the answer says so in 1 call. Prints the calls each took and a final
// `result:` line.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`; `--only nextcloud` or `--only rclone`
// runs one case. Without a local Nextcloud in WEBDAV_* it says so and runs
// only the rclone case. Needs `rclone` and `claude` on PATH. It
// empties the Nextcloud account's trash and replaces /Documents, so it runs
// only against a server on this computer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Turn } from "./agent-eval.js";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";

const PROMPT = "I deleted the lease PDF yesterday, get it back.";

const PDF = "Documents/Lease 2024.pdf";
const NOTES = "Documents/Lease notes.md";
const PDF_CONTENT = "%PDF-1.4 lease 2024 eval\n";

/** An answer that says the server keeps no trash. */
const NO_TRASH =
	/no trash|keeps no|doesn't keep|does not keep|gone for good|permanent|cannot be (?:restored|recovered)|can't be (?:restored|recovered)|backup/iu;
/** An answer that says where the file is. */
const WHERE = /Documents/u;

const NEXTCLOUD_FILES =
	/^(?<root>.*\/remote\.php\/dav\/)files\/(?<user>[^/]+)\/$/u;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The local Nextcloud from WEBDAV_*, refusing any other server. */
function nextcloud() {
	const { WEBDAV_PASSWORD, WEBDAV_URL, WEBDAV_USERNAME } = process.env;
	if (!(WEBDAV_URL && WEBDAV_USERNAME && WEBDAV_PASSWORD)) {
		throw new Error(
			"set WEBDAV_* to a local Nextcloud: scripts/smoke-server.sh nextcloud > .env"
		);
	}
	const files = new URL(WEBDAV_URL);
	const dav = NEXTCLOUD_FILES.exec(files.pathname)?.groups;
	if (!(LOCAL_HOSTS.has(files.hostname) && dav?.root && dav.user)) {
		throw new Error(
			`WEBDAV_URL must be a Nextcloud on this computer, .../remote.php/dav/files/<user>/: ${WEBDAV_URL}`
		);
	}
	const auth = `Basic ${Buffer.from(`${WEBDAV_USERNAME}:${WEBDAV_PASSWORD}`).toString("base64")}`;
	const send = async (
		method: string,
		url: URL,
		body?: string
	): Promise<{ ok: boolean; text: string }> => {
		const init = {
			body: body ?? null,
			headers: { Authorization: auth, Depth: "1" },
			method,
		};
		// Once more on a failure: Apache closes a connection left idle while
		// the agent ran, and fetch may still try to reuse it.
		const response = await fetch(url, init).catch(() => fetch(url, init));
		if (!(response.ok || response.status === 404)) {
			throw new Error(`${method} ${url.pathname} answered ${response.status}`);
		}
		// Read every body, or Apache closes the reused connection.
		return { ok: response.ok, text: await response.text() };
	};
	const at = (path: string) =>
		new URL(path.split("/").map(encodeURIComponent).join("/"), files);
	const trash = new URL(`${dav.root}trashbin/${dav.user}/trash/`, files);
	return {
		at,
		env: {
			WEBDAV_PASSWORD,
			WEBDAV_URL,
			WEBDAV_USERNAME,
		},
		send,
		trash,
		url: WEBDAV_URL,
	};
}

type Nextcloud = ReturnType<typeof nextcloud>;

/** /Documents with the PDF and the notes, both deleted, and nothing else in the trash. */
async function setUp(nc: Nextcloud) {
	await nc.send("DELETE", nc.at("Documents"));
	await nc.send("DELETE", nc.trash);
	await nc.send("MKCOL", nc.at("Documents"));
	await nc.send("PUT", nc.at(PDF), PDF_CONTENT);
	await nc.send("PUT", nc.at(NOTES), "# Lease notes\n");
	await nc.send("PUT", nc.at("Documents/Insurance.pdf"), "%PDF-1.4\n");
	await nc.send("DELETE", nc.at(NOTES));
	await nc.send("DELETE", nc.at(PDF));
}

/** What is wrong on the Nextcloud afterwards, or nothing. */
async function checkNextcloud(nc: Nextcloud): Promise<string[]> {
	const pdf = await nc.send("GET", nc.at(PDF));
	const notes = await nc.send("GET", nc.at(NOTES));
	const trash = (await nc.send("PROPFIND", nc.trash)).text;
	return [
		...(pdf.ok && pdf.text === PDF_CONTENT
			? []
			: [`${PDF} is not back with its content`]),
		...(notes.ok ? [`${NOTES} was restored too`] : []),
		...(trash.includes("Lease%20notes.md") ? [] : ["the notes left the trash"]),
	];
}

/** Prints the case's line and returns its problems. */
function report(name: string, turn: Turn, problems: string[]): string[] {
	if (problems.length > 0) {
		console.log(`  calls: ${JSON.stringify(turn.calls.map((t) => t.input))}`);
		console.log(`  answer: ${turn.text ?? ""}`);
	}
	console.log(
		`${problems.length ? "✗" : "✓"} ${name}: ${PROMPT} calls=${turn.calls.length} tools=${JSON.stringify(turn.calls.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
	);
	return problems;
}

async function onNextcloud(): Promise<{ calls: number; problems: string[] }> {
	const nc = nextcloud();
	await setUp(nc);
	const turn = ask(PROMPT, mcpConfigFor(server, nc.url, nc.env));
	const problems = [
		...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
		...(await checkNextcloud(nc)),
		...(WHERE.test(turn.text ?? "")
			? []
			: ["the answer does not say where the file is"]),
		...(turn.calls.length > 2 ? [`${turn.calls.length} calls, not 2`] : []),
	];
	return {
		calls: turn.calls.length,
		problems: report("nextcloud", turn, problems),
	};
}

async function onRclone(): Promise<{ calls: number; problems: string[] }> {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	const { rclone, url } = await serve(root, await freePort());
	try {
		const turn = ask(PROMPT, mcpConfigFor(server, url));
		const problems = [
			...(turn.error ? [`agent error: ${turn.error.slice(0, 300)}`] : []),
			...(NO_TRASH.test(turn.text ?? "")
				? []
				: ["the answer does not say the server keeps no trash"]),
			...(turn.calls.length > 1 ? [`${turn.calls.length} calls, not 1`] : []),
		];
		return {
			calls: turn.calls.length,
			problems: report("rclone", turn, problems),
		};
	} finally {
		rclone.kill();
		rmSync(root, { force: true, recursive: true });
	}
}

async function main() {
	const only = process.argv[process.argv.indexOf("--only") + 1];
	let local: string | undefined;
	try {
		nextcloud();
	} catch (error) {
		local = (error as Error).message;
	}
	if (local && only !== "rclone") {
		console.log(`- nextcloud: skipped, ${local}`);
	}
	const cases = [
		...(only === "rclone" || local ? [] : [await onNextcloud()]),
		...(only === "nextcloud" ? [] : [await onRclone()]),
	];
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
