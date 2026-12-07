// copy_files: copies files and folders into a folder, many in one call, each
// under its own name or a new one, never replacing anything that is there.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath, PathError } from "../paths.js";
import type { Entry, Webdav } from "../webdav.js";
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
	nameSchema,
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

const DESCRIPTION = `Copy files and folders into a folder in the user's WebDAV files, up to ${MAX_BATCH} in one call, keeping the originals. Use it for "copy the 2025 contracts to Shared" or "make a copy of budget.xlsx called budget-draft.xlsx": pass every file at once, each with an optional new name, and the folder to copy into (the same folder works with a new name); a folder is copied with everything in it. It never replaces anything: when the folder already holds a file or folder with that name, the entry is reported as a conflict with what is there (a note says when it is probably an earlier copy), and nothing is copied for it, so calling it again is safe. Returns each entry's outcome (copied, conflict, not_found or failed) and where the copy is. The folder must exist: if it does not, nothing is copied and you can create it with create_folder. To move files without keeping the originals, use move_files; to rename one, use rename_file. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	files: z
		.array(
			z.object({
				name: nameSchema
					.optional()
					.describe(
						'A new name for the copy, such as "budget-draft.xlsx", without any folder. Leave out to keep the name.'
					),
				path: z
					.string()
					.describe(
						'The file or folder to copy, such as "/Contracts/2025 Lease.pdf" or "Contracts/budget.xlsx".'
					),
			})
		)
		.min(1)
		.max(MAX_BATCH)
		.describe(`The files and folders to copy, up to ${MAX_BATCH}.`),
	folder: z
		.string()
		.describe(
			'The folder to copy them into, such as "/Shared" or "Contracts". It must exist: create it first with create_folder if needed.'
		),
});

/** Why `there` is in the way of copying `source` to it. */
function conflictNote(source: Entry, there: Entry): string | undefined {
	if (there.path === source.path) {
		return "That is the original itself: pass a new name to copy it into its own folder.";
	}
	if (source.isFolder !== there.isFolder) {
		return;
	}
	if (!source.isFolder && source.size === there.size) {
		return "It has the same size as the original, so it is probably an earlier copy.";
	}
	return "It may be an earlier copy: look at it before copying again under a new name.";
}

async function copyOne(
	webdav: Webdav,
	file: { name?: string | undefined; path: string },
	folder: string
): Promise<Outcome> {
	let { path } = file;
	try {
		path = normalizePath(path);
		const name = file.name ?? path.split("/").at(-1) ?? "";
		if (!name) {
			return {
				note: "The root folder cannot be copied.",
				path,
				status: "failed",
			};
		}
		const to = inFolder(folder, name);
		if (isInside(folder, path)) {
			return {
				note: "A folder cannot be copied into itself.",
				path,
				status: "failed",
			};
		}
		const [source, there] = await Promise.all([
			entryAt(webdav, path),
			entryAt(webdav, to),
		]);
		if (!source) {
			return { note: NOT_FOUND, path, status: "not_found" };
		}
		// Looked up as well as sent with Overwrite: F, in case a server ignores
		// that header.
		let blocking = there;
		if (!blocking) {
			const done = await transfer(webdav, "COPY", source, to);
			if (done === "done") {
				return { path, status: "copied", to };
			}
			if (done === "partial") {
				return { note: partly(path, to, "copied"), path, status: "failed", to };
			}
		}
		blocking ??= await entryAt(webdav, to);
		const note = blocking && conflictNote(source, blocking);
		return {
			...(blocking && { existing: existingOf(blocking) }),
			...(note && { note }),
			path,
			status: "conflict",
			to,
		};
	} catch (error) {
		if (error instanceof WebdavError || error instanceof PathError) {
			return { note: error.message, path, status: "failed" };
		}
		throw error;
	}
}

export async function copyFiles(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const folder = normalizePath(args.folder);
		const refusal = await targetFolder(webdav, folder, "copied");
		if (refusal) {
			return refusal;
		}
		const results = await inOrder(args.files, (file) =>
			copyOne(webdav, file, folder)
		);
		return jsonResult({ counts: countOf(results), folder, results });
	} catch (error) {
		return failure(error);
	}
}

export function registerCopyFiles(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"copy_files",
		{
			annotations: MOVES,
			description: DESCRIPTION,
			inputSchema,
			title: "Copy files",
		},
		(args) => copyFiles(webdav, args)
	);
}
