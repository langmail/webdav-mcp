#!/usr/bin/env tsx
// Checks the built server and the WebDAV layer against a real WebDAV server:
// the server starts over stdio with no settings and with the ones in the
// environment, serves its skill over protocol revision 2026-07-28 (the one
// Claude Code loads MCP skills over), the WebDAV layer lists a folder it just filled, the
// list_folder and search_files tools find the file in it and read_file reads
// it, and create_folder, save_file, download_file, move_files, copy_files
// and rename_file write without replacing anything, replace_file replaces
// only the version it was given, delete_files deletes, list_deleted_files
// finds a deleted file in the trash and restore_deleted_files puts it back,
// or both say the server keeps none, list_file_versions lists the content a
// replaced file had before and read_file reads it with as_of, or both say the
// server keeps none, and
// create_share_links makes a link the client confirms, list_shares lists it and stop_sharing turns it off,
// share_files shares with a group the client confirms and stop_sharing stops
// it, or on other servers they say that sharing is not available. Everything it
// creates sits in one `webdav-mcp-smoke-<uuid>`
// folder, deleted at the end, and one local temporary folder.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Webdav } from "../src/webdav.ts";
import { createWebdav } from "../src/webdav.ts";

function log(step: string, detail?: unknown) {
	const suffix =
		detail === undefined
			? ""
			: ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
	console.log(`▶ ${step}${suffix}`);
}

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		console.error(`Missing env var: ${name}`);
		process.exit(1);
	}
	return value;
}

/** Starts dist/index.js with `env`, runs initialize and tools/list, stops it. */
async function checkStart(label: string, env: Record<string, string>) {
	const client = new Client({ name: "webdav-mcp-smoke", version: "0.0.0" });
	await client.connect(
		new StdioClientTransport({
			args: ["dist/index.js"],
			command: "node",
			env: { PATH: process.env.PATH ?? "", ...env },
			stderr: "inherit",
		})
	);
	try {
		if (client.getServerVersion()?.name !== "webdav-mcp") {
			throw new Error(
				`Unexpected server: ${JSON.stringify(client.getServerVersion())}`
			);
		}
		if (!client.getInstructions()?.includes("WebDAV")) {
			throw new Error("The server sent no instructions");
		}
		const { tools } = await client.listTools();
		log(`started ${label}`, {
			tools: tools.map((t) => t.name),
		});
	} finally {
		await client.close();
	}
}

/**
 * Connects over protocol revision 2026-07-28, the one Claude Code needs
 * before it loads a server's skills, and reads the webdav-files skill.
 */
async function checkSkill() {
	const client = new Client(
		{ name: "webdav-mcp-smoke", version: "0.0.0" },
		{ versionNegotiation: { mode: { pin: "2026-07-28" } } }
	);
	await client.connect(
		new StdioClientTransport({
			args: ["dist/index.js"],
			command: "node",
			env: { PATH: process.env.PATH ?? "" },
			stderr: "inherit",
		})
	);
	try {
		if (client.getProtocolEra() !== "modern") {
			throw new Error(
				`Connected over ${client.getNegotiatedProtocolVersion()}, not 2026-07-28`
			);
		}
		const skills = new SkillsClient(client);
		const entry = skills.supported
			? (await skills.list()).skills.find(
					(s) => s.frontmatter.name === "webdav-files"
				)
			: undefined;
		const text = entry ? (await skills.read(entry)).text : "";
		if (!text.includes("webdav-files")) {
			throw new Error(
				"The server serves no webdav-files skill over 2026-07-28"
			);
		}
		log("served the skill over 2026-07-28", { uri: entry?.uri });
	} finally {
		await client.close();
	}
}

function textOf(result: unknown): string {
	const { content } = result as { content?: Array<{ text?: string }> };
	return (content ?? []).map((c) => c.text ?? "").join("");
}

/** Calls list_folder and search_files over stdio; each must find `file`. */
async function checkTools(
	env: Record<string, string>,
	webdav: Webdav,
	folder: string,
	file: string
) {
	// It declares elicitation and accepts every question, the way a user
	// allows the link create_share_links asks about.
	const client = new Client(
		{ name: "webdav-mcp-smoke", version: "0.0.0" },
		{ capabilities: { elicitation: { form: {} } } }
	);
	const questions: string[] = [];
	client.setRequestHandler("elicitation/create", (request) => {
		questions.push(request.params.message);
		return Promise.resolve({ action: "accept" as const, content: {} });
	});
	await client.connect(
		new StdioClientTransport({
			args: ["dist/index.js"],
			command: "node",
			env: { PATH: process.env.PATH ?? "", ...env },
			stderr: "inherit",
		})
	);
	try {
		const calls = [
			{ arguments: { folder }, name: "list_folder" },
			{
				arguments: { folder, kind: "text", name: "notes ideas" },
				name: "search_files",
			},
		];
		const results = await Promise.all(
			calls.map((call) => client.callTool(call))
		);
		for (const [i, result] of results.entries()) {
			const text = textOf(result);
			if (result.isError || !text.includes(JSON.stringify(file))) {
				throw new Error(`${calls[i]?.name} did not find ${file}: ${text}`);
			}
			log(`${calls[i]?.name} found the file`);
		}
		const read = await client.callTool({
			arguments: { path: file },
			name: "read_file",
		});
		const [meta, content] = read.content as { text?: string }[];
		const { etag, path } = JSON.parse(meta?.text ?? "{}");
		if (
			read.isError ||
			path !== file ||
			!etag ||
			content?.text !== "webdav-mcp smoke"
		) {
			throw new Error(
				`read_file did not read ${file}: ${JSON.stringify(read)}`
			);
		}
		log("read_file read the file", { etag });
		await checkShares(client, webdav, folder, file, questions);
		await checkWrites(client, folder, file);
	} finally {
		await client.close();
	}
}

/**
 * On a server that shares (Nextcloud), makes a public link to `file` with
 * create_share_links, which asks the client once (`questions`), checks that
 * list_shares lists it, for the file and in the listing of everything
 * shared, and that stop_sharing turns it off; elsewhere, that the three say
 * sharing is not available. Deleting `folder` at the end removes any share
 * left.
 */
async function checkShares(
	client: Client,
	webdav: Webdav,
	folder: string,
	file: string,
	questions: string[]
) {
	const { sharing } = await webdav.capabilities();
	if (!sharing) {
		await refused(
			client,
			"create_share_links",
			{ paths: [file] },
			"Sharing is not available here"
		);
		await refused(
			client,
			"list_shares",
			{ path: file },
			"Sharing is not available here"
		);
		await refused(
			client,
			"stop_sharing",
			{ path: file },
			"Sharing is not available here"
		);
		await refused(
			client,
			"share_files",
			{ paths: [file], with: ["admin"] },
			"Sharing is not available here"
		);
		log(
			"create_share_links, share_files, list_shares and stop_sharing said sharing is not available here"
		);
		return;
	}
	const created = JSON.parse(
		await callOk(client, "create_share_links", { paths: [file] })
	) as { results: { status: string; url?: string }[] };
	const link = created.results[0]?.url;
	if (
		created.results[0]?.status !== "created" ||
		!link ||
		questions.length !== 1 ||
		!questions[0]?.includes(file)
	) {
		throw new Error(
			`create_share_links did not make the link: ${JSON.stringify({ created, questions })}`
		);
	}
	log("create_share_links made a link once the client confirmed", {
		question: questions[0],
	});
	const forFile = JSON.parse(
		await callOk(client, "list_shares", { path: file })
	) as { shares: { url?: string; via?: string; who: { type: string } }[] };
	const own = forFile.shares.find((s) => s.url === link);
	if (!(own && own.who.type === "link" && own.via === undefined)) {
		throw new Error(
			`list_shares did not list the link: ${JSON.stringify(forFile)}`
		);
	}
	const everything = JSON.parse(await callOk(client, "list_shares", {})) as {
		shares: { path?: string; url?: string }[];
	};
	if (!everything.shares.some((s) => s.url === link && s.path === file)) {
		throw new Error(
			`list_shares without a path did not list the link: ${JSON.stringify(everything)}`
		);
	}
	log("list_shares listed a link share", { folder });
	const stopped = JSON.parse(
		await callOk(client, "stop_sharing", { path: file, with: [link] })
	) as { results: { status: string }[] };
	const after = JSON.parse(
		await callOk(client, "list_shares", { path: file })
	) as { shares: { url?: string }[] };
	if (
		stopped.results[0]?.status !== "stopped" ||
		after.shares.some((s) => s.url === link)
	) {
		throw new Error(
			`stop_sharing did not turn off the link: ${JSON.stringify({ after, stopped })}`
		);
	}
	log("stop_sharing turned off the link");
	await checkShareWithGroup(client, file, questions);
}

/**
 * Shares `file` with the smoke server's "admin" group through share_files,
 * which asks the client once more, checks that list_shares lists the group
 * and that stop_sharing removes it.
 */
async function checkShareWithGroup(
	client: Client,
	file: string,
	questions: string[]
) {
	const asked = questions.length;
	const shared = JSON.parse(
		await callOk(client, "share_files", { paths: [file], with: ["admin"] })
	) as { results: { status: string; who?: { type: string } }[] };
	const question = questions[asked];
	const [first] = shared.results;
	if (
		first?.status !== "shared" ||
		first.who?.type !== "group" ||
		questions.length !== asked + 1 ||
		!question?.includes("admin (group)")
	) {
		throw new Error(
			`share_files did not share with the group: ${JSON.stringify({ question, shared })}`
		);
	}
	const listed = JSON.parse(
		await callOk(client, "list_shares", { path: file })
	) as { shares: { who: { id?: string; type: string } }[] };
	if (
		!listed.shares.some((s) => s.who.type === "group" && s.who.id === "admin")
	) {
		throw new Error(
			`list_shares did not list the group share: ${JSON.stringify(listed)}`
		);
	}
	log("share_files shared with a group once the client confirmed", {
		question,
	});
	const stopped = JSON.parse(
		await callOk(client, "stop_sharing", { path: file, with: ["admin"] })
	) as { results: { status: string }[] };
	if (stopped.results[0]?.status !== "stopped") {
		throw new Error(
			`stop_sharing did not stop the group share: ${JSON.stringify(stopped)}`
		);
	}
	log("stop_sharing stopped the group share");
}

/** The tool's result, or an Error naming the call. */
async function callOk(client: Client, name: string, args: object) {
	const result = await client.callTool({ arguments: args, name });
	const text = textOf(result);
	if (result.isError) {
		throw new Error(`${name} failed: ${text}`);
	}
	return text;
}

/** An error result from the tool that contains `hint`, or an Error. */
async function refused(
	client: Client,
	name: string,
	args: object,
	hint: string
) {
	const result = await client.callTool({ arguments: args, name });
	const text = textOf(result);
	if (!(result.isError && text.includes(hint))) {
		throw new Error(`${name} did not refuse with "${hint}": ${text}`);
	}
}

/**
 * create_folder, save_file (text and a local file) and download_file, each
 * refusing to replace what is there.
 */
async function checkWrites(client: Client, folder: string, file: string) {
	const nested = `${folder}/Projects/2027`;
	const made = JSON.parse(
		await callOk(client, "create_folder", { path: nested })
	);
	if (made.created.length !== 2) {
		throw new Error(`create_folder made ${JSON.stringify(made)}`);
	}
	const again = JSON.parse(
		await callOk(client, "create_folder", { path: nested })
	);
	if (again.created.length !== 0) {
		throw new Error(`create_folder again made ${JSON.stringify(again)}`);
	}
	log("create_folder created the folders, then said they exist");

	const notes = `${nested}/Notes.md`;
	const saved = JSON.parse(
		await callOk(client, "save_file", { path: notes, text: "# Notes\n" })
	);
	if (saved.size !== 8 || !saved.etag) {
		throw new Error(`save_file returned ${JSON.stringify(saved)}`);
	}
	await refused(
		client,
		"save_file",
		{ path: notes, text: "other" },
		"replace_file"
	);
	await refused(
		client,
		"save_file",
		{ path: `${folder}/Missing/a.md`, text: "x" },
		"create_folder"
	);
	log("save_file saved text and refused to replace it", { etag: saved.etag });

	const local = mkdtempSync(join(tmpdir(), "webdav-mcp-smoke-"));
	try {
		const upload = join(local, "upload.bin");
		const bytes = randomBytes(256 * 1024);
		writeFileSync(upload, bytes);
		const uploaded = `${nested}/upload.bin`;
		await callOk(client, "save_file", { localFile: upload, path: uploaded });
		const download = JSON.parse(
			await callOk(client, "download_file", {
				localPath: local,
				path: file,
			})
		);
		if (readFileSync(download.localPath, "utf8") !== "webdav-mcp smoke\n") {
			throw new Error(`download_file wrote ${JSON.stringify(download)}`);
		}
		const back = join(local, "back.bin");
		await callOk(client, "download_file", { localPath: back, path: uploaded });
		if (!readFileSync(back).equals(bytes)) {
			throw new Error("The uploaded file came back different");
		}
		await refused(
			client,
			"download_file",
			{ localPath: back, path: uploaded },
			"already exists"
		);
		log("save_file uploaded a local file and download_file brought it back");
	} finally {
		rmSync(local, { force: true, recursive: true });
	}
	await checkOrganize(client, folder);
	await checkReplaceAndDelete(client, notes, saved.etag);
}

/**
 * replace_file, refusing an ETag that is not the file's, and delete_files,
 * safe to call again.
 */
async function checkReplaceAndDelete(
	client: Client,
	notes: string,
	etag: string
) {
	const replaced = JSON.parse(
		await callOk(client, "replace_file", {
			etag,
			path: notes,
			text: "# Notes\n- more\n",
		})
	);
	if (replaced.size !== 15 || !replaced.etag || replaced.etag === etag) {
		throw new Error(`replace_file returned ${JSON.stringify(replaced)}`);
	}
	// The ETag from before the change is stale now.
	await refused(
		client,
		"replace_file",
		{ etag, path: notes, text: "lost" },
		"Nothing was written"
	);
	log("replace_file replaced the file and refused a stale ETag", {
		etag: replaced.etag,
	});
	await checkVersions(client, notes, replaced.etag);

	const deleted = await callOk(client, "delete_files", { paths: [notes] });
	expectStatuses("delete_files", deleted, ["deleted"]);
	expectStatuses(
		"delete_files again",
		await callOk(client, "delete_files", { paths: [notes] }),
		["not_found"]
	);
	const projects = notes.slice(0, notes.lastIndexOf("/"));
	expectStatuses(
		"delete_files of a folder",
		await callOk(client, "delete_files", { paths: [projects] }),
		["deleted"]
	);
	log(
		"delete_files deleted the file and a folder, then found nothing to delete",
		{
			deleted_to: JSON.parse(deleted).deleted_to,
		}
	);
	await checkTrash(client, notes, JSON.parse(deleted).deleted_to);
}

/**
 * On Nextcloud, list_file_versions lists the content `notes` had before it
 * was replaced, 8 bytes ("# Notes\n"), and the content it has now, and
 * read_file with as_of reads that earlier content; on other servers both say
 * they keep no versions.
 */
async function checkVersions(client: Client, notes: string, etag: string) {
	const listed = JSON.parse(
		await callOk(client, "list_file_versions", { path: notes })
	);
	if (!process.env.WEBDAV_URL?.includes("/remote.php/dav/files/")) {
		if (!listed.note?.includes("keeps no earlier versions")) {
			throw new Error(
				`list_file_versions did not say there are no versions: ${JSON.stringify(listed)}`
			);
		}
		const read = await callOk(client, "read_file", {
			as_of: "2000-01-01",
			path: notes,
		});
		if (!read.includes("keeps no earlier versions")) {
			throw new Error(
				`read_file with as_of did not say there are no versions: ${read}`
			);
		}
		log("list_file_versions and read_file said the server keeps no versions");
		return;
	}
	if (
		listed.current?.etag !== etag ||
		listed.current.size !== 15 ||
		listed.versions?.[0]?.size !== 8 ||
		!listed.versions[0].saved
	) {
		throw new Error(
			`list_file_versions did not list the earlier version of ${notes}: ${JSON.stringify(listed)}`
		);
	}
	log("list_file_versions listed the version from before the change", {
		total: listed.total,
		version: listed.versions[0],
	});
	const result = await client.callTool({
		arguments: { as_of: listed.versions[0].saved, path: notes },
		name: "read_file",
	});
	const [first, second] = result.content as { text?: string }[];
	const meta = JSON.parse(first?.text ?? "{}");
	if (
		result.isError ||
		second?.text !== "# Notes" ||
		meta.etag ||
		meta.version?.saved !== listed.versions[0].saved
	) {
		throw new Error(
			`read_file with as_of did not read the earlier version of ${notes}: ${JSON.stringify(result)}`
		);
	}
	log("read_file with as_of read the version from before the change", {
		version: meta.version,
	});
}

/**
 * list_deleted_files finds `deleted` in the trash when delete_files said it
 * went there and restore_deleted_files puts it back once its folder, deleted
 * after it, is back; otherwise both say the server keeps no trash.
 */
async function checkTrash(client: Client, deleted: string, deletedTo: string) {
	const folder = deleted.slice(0, deleted.lastIndexOf("/"));
	const name = deleted.slice(deleted.lastIndexOf("/") + 1);
	const listed = JSON.parse(
		await callOk(client, "list_deleted_files", { folder, name })
	);
	if (deletedTo === "trash") {
		const found = listed.entries?.find(
			(f: { path: string }) => f.path === deleted
		);
		if (!(found?.deleted && found.kind === "text")) {
			throw new Error(
				`list_deleted_files did not find ${deleted}: ${JSON.stringify(listed)}`
			);
		}
		log("list_deleted_files found the deleted file in the trash", found);
		// The folder it was in is deleted too: it stays in the trash until
		// that folder is back.
		expectStatuses(
			"restore_deleted_files without its folder",
			await callOk(client, "restore_deleted_files", { paths: [deleted] }),
			["failed"]
		);
		const restored = JSON.parse(
			await callOk(client, "restore_deleted_files", {
				paths: [folder, deleted],
			})
		);
		const back = JSON.parse(await callOk(client, "list_folder", { folder }));
		if (
			restored.counts?.restored !== 2 ||
			!back.entries?.some((f: { path: string }) => f.path === deleted)
		) {
			throw new Error(
				`restore_deleted_files did not put back ${folder} and ${deleted}: ${JSON.stringify(restored)}`
			);
		}
		log(
			"restore_deleted_files put the folder and the file back, once the folder was",
			restored.counts
		);
		return;
	}
	if (!listed.note?.includes("keeps no trash")) {
		throw new Error(
			`list_deleted_files did not say there is no trash: ${JSON.stringify(listed)}`
		);
	}
	log("list_deleted_files said the server keeps no trash");
	const restored = JSON.parse(
		await callOk(client, "restore_deleted_files", { paths: [deleted] })
	);
	if (!restored.note?.includes("keeps no trash")) {
		throw new Error(
			`restore_deleted_files did not say there is no trash: ${JSON.stringify(restored)}`
		);
	}
	log("restore_deleted_files said the server keeps no trash");
}

/** The statuses in a move_files or copy_files result. */
const statuses = (text: string): string[] =>
	JSON.parse(text).results.map((r: { status: string }) => r.status);

function expectStatuses(tool: string, text: string, expected: string[]) {
	if (statuses(text).join() !== expected.join()) {
		throw new Error(`${tool} returned ${text}`);
	}
}

/**
 * move_files, copy_files and rename_file, each refusing to replace what is
 * there and safe to call again.
 */
async function checkOrganize(client: Client, folder: string) {
	const inbox = `${folder}/Inbox`;
	const tax = `${folder}/Tax 2025`;
	await callOk(client, "create_folder", { path: inbox });
	await callOk(client, "create_folder", { path: tax });
	await Promise.all(
		[`${inbox}/a.txt`, `${inbox}/b.txt`, `${tax}/b.txt`].map((path) =>
			callOk(client, "save_file", { path, text: path })
		)
	);
	const move = { folder: tax, paths: [`${inbox}/a.txt`, `${inbox}/b.txt`] };
	expectStatuses("move_files", await callOk(client, "move_files", move), [
		"moved",
		"conflict",
	]);
	expectStatuses("move_files again", await callOk(client, "move_files", move), [
		"already_there",
		"conflict",
	]);
	await refused(
		client,
		"move_files",
		{ folder: `${folder}/Missing`, paths: [`${inbox}/b.txt`] },
		"create_folder"
	);
	log(
		"move_files moved a file, kept the one in the way, and is safe to repeat"
	);

	const copy = {
		files: [{ name: "a copy.txt", path: `${tax}/a.txt` }],
		folder: inbox,
	};
	expectStatuses("copy_files", await callOk(client, "copy_files", copy), [
		"copied",
	]);
	expectStatuses("copy_files again", await callOk(client, "copy_files", copy), [
		"conflict",
	]);
	log("copy_files copied a file under a new name, then reported the copy");

	const renamed = JSON.parse(
		await callOk(client, "rename_file", {
			name: "a final.txt",
			path: `${inbox}/a copy.txt`,
		})
	);
	if (renamed.path !== `${inbox}/a final.txt`) {
		throw new Error(`rename_file returned ${JSON.stringify(renamed)}`);
	}
	await refused(
		client,
		"rename_file",
		{ name: "b.txt", path: `${inbox}/a final.txt` },
		"already exists"
	);
	const listed = await callOk(client, "list_folder", { folder: inbox });
	for (const name of ["a final.txt", "b.txt"]) {
		if (!listed.includes(JSON.stringify(name))) {
			throw new Error(`${inbox} lacks ${name}: ${listed}`);
		}
	}
	const read = await client.callTool({
		arguments: { path: `${tax}/b.txt` },
		name: "read_file",
	});
	if (!textOf(read).includes(`${tax}/b.txt`)) {
		throw new Error(`${tax}/b.txt was replaced: ${textOf(read)}`);
	}
	log("rename_file renamed a file and refused a name that exists");

	// A folder, with a file in it, copied and then moved.
	expectStatuses(
		"copy_files of a folder",
		await callOk(client, "copy_files", {
			files: [{ name: "Inbox copy", path: inbox }],
			folder,
		}),
		["copied"]
	);
	expectStatuses(
		"move_files of a folder",
		await callOk(client, "move_files", { folder: tax, paths: [inbox] }),
		["moved"]
	);
	await Promise.all(
		[`${folder}/Inbox copy/b.txt`, `${tax}/Inbox/b.txt`].map((path) =>
			callOk(client, "read_file", { path })
		)
	);
	log("copy_files and move_files took a folder with what is in it");
}

async function smokeWebdav() {
	const settings = {
		WEBDAV_PASSWORD: requireEnv("WEBDAV_PASSWORD"),
		WEBDAV_URL: requireEnv("WEBDAV_URL"),
		WEBDAV_USERNAME: requireEnv("WEBDAV_USERNAME"),
		...(process.env.WEBDAV_ROOT && { WEBDAV_ROOT: process.env.WEBDAV_ROOT }),
	};
	await checkStart("with settings", settings);

	const webdav = createWebdav(settings);
	const folder = `/webdav-mcp-smoke-${randomUUID()}`;
	const file = `${folder}/Notes & ideas.txt`;
	const content = "webdav-mcp smoke\n";
	await webdav.request("MKCOL", folder, { folder: true });
	log("created folder", folder);
	try {
		await webdav.request("PUT", file, {
			body: content,
			headers: { "Content-Type": "text/plain" },
		});
		const entries = await webdav.propfind(folder, 1);
		log("listed folder", entries);
		const listed = entries.find((e) => e.path === file);
		if (!listed) {
			throw new Error(`${file} is missing from the listing`);
		}
		if (listed.isFolder || listed.size !== Buffer.byteLength(content)) {
			throw new Error(
				`Unexpected entry for ${file}: ${JSON.stringify(listed)}`
			);
		}
		if (!entries.some((e) => e.path === folder && e.isFolder)) {
			throw new Error(`${folder} itself is missing from the listing`);
		}
		const [self] = await webdav.propfind(file, 0);
		if (self?.path !== file) {
			throw new Error(`Depth 0 returned ${JSON.stringify(self)}`);
		}
		log("listed the file with depth 0", { etag: self.etag });
		await checkTools(settings, webdav, folder, file);
	} finally {
		await webdav.request("DELETE", folder, { folder: true });
		log("deleted folder", folder);
	}
}

async function main() {
	await checkStart("without settings", {});
	await checkSkill();
	await smokeWebdav();
	console.log("\n✅ smoke test passed");
}

main().catch((err) => {
	console.error("\n❌ smoke test failed:", err);
	process.exit(1);
});
