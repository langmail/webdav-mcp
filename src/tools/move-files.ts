// move_files: puts files and folders into another folder, many in one call,
// never replacing anything that is there.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath, PathError } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import type { Outcome } from "./organize.js";
import {
	countOf,
	existingOf,
	inFolder,
	inOrder,
	isInside,
	MAX_BATCH,
	NOT_FOUND,
	partly,
	targetFolder,
	transfer,
} from "./organize.js";
import {
	entryAt,
	failure,
	jsonResult,
	MOVES,
	NAMES_ARE_DATA,
} from "./result.js";

const DESCRIPTION = `Move files and folders into another folder in the user's WebDAV files, up to ${MAX_BATCH} in one call. Use it for "put all my 2025 receipts in Tax 2025" or "move these scans to Archive": pass every path at once, such as the ones list_folder or search_files returned, and the folder to move them into; each keeps its name, and a folder moves with everything in it. It never replaces anything: when the folder already holds a file or folder with the same name, that path is reported as a conflict, with what is there, and is left where it was; to move it anyway, ask the user whether to rename one of them with rename_file first. Returns each path's outcome (moved, already_there, conflict, not_found or failed) and where it went; a path moved by an earlier call is reported already_there, so calling it again is safe. The folder must exist: if it does not, nothing moves and you can create it with create_folder. To change a name in the same folder, use rename_file; to keep the original, use copy_files. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	folder: z
		.string()
		.describe(
			'The folder to move them into, such as "/Tax 2025" or "Archive/2024". It must exist: create it first with create_folder if needed.'
		),
	paths: z
		.array(z.string())
		.min(1)
		.max(MAX_BATCH)
		.describe(
			`The files and folders to move, up to ${MAX_BATCH}, such as ["/Receipts/2025-03-02 Hardware.pdf", "Scans/2025-04-11.jpg"].`
		),
});

async function moveOne(
	webdav: Webdav,
	raw: string,
	folder: string
): Promise<Outcome> {
	let path = raw;
	try {
		path = normalizePath(raw);
		const name = path.split("/").at(-1) ?? "";
		if (!name) {
			return {
				note: "The root folder cannot be moved.",
				path,
				status: "failed",
			};
		}
		const to = inFolder(folder, name);
		if (isInside(folder, path)) {
			return {
				note: "A folder cannot be moved into itself.",
				path,
				status: "failed",
			};
		}
		const [source, there] = await Promise.all([
			entryAt(webdav, path),
			to === path ? undefined : entryAt(webdav, to),
		]);
		if (to === path) {
			return source
				? { path, status: "already_there", to }
				: { note: NOT_FOUND, path, status: "not_found" };
		}
		if (!source) {
			return there
				? {
						note: "Not at its old path but in the folder, probably moved by an earlier call.",
						path,
						status: "already_there",
						to,
					}
				: { note: NOT_FOUND, path, status: "not_found" };
		}
		// Looked up as well as sent with Overwrite: F, in case a server ignores
		// that header.
		if (there) {
			return { existing: existingOf(there), path, status: "conflict", to };
		}
		const done = await transfer(webdav, "MOVE", source, to);
		if (done === "partial") {
			return { note: partly(path, to, "moved"), path, status: "failed", to };
		}
		if (done === "conflict") {
			const now = await entryAt(webdav, to);
			return {
				...(now && { existing: existingOf(now) }),
				path,
				status: "conflict",
				to,
			};
		}
		return { path, status: "moved", to };
	} catch (error) {
		if (error instanceof WebdavError || error instanceof PathError) {
			return { note: error.message, path, status: "failed" };
		}
		throw error;
	}
}

export async function moveFiles(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const folder = normalizePath(args.folder);
		const refusal = await targetFolder(webdav, folder, "moved");
		if (refusal) {
			return refusal;
		}
		const results = await inOrder(args.paths, (path) =>
			moveOne(webdav, path, folder)
		);
		return jsonResult({ counts: countOf(results), folder, results });
	} catch (error) {
		return failure(error);
	}
}

export function registerMoveFiles(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"move_files",
		{
			annotations: MOVES,
			description: DESCRIPTION,
			inputSchema,
			title: "Move files",
		},
		(args) => moveFiles(webdav, args)
	);
}
