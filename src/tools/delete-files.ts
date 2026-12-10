// delete_files: deletes files and folders, many in one call, and says whether
// the server keeps them in a trash.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath, PathError } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { countOf, inOrder, MAX_BATCH, NOT_FOUND } from "./organize.js";
import {
	DESTROYS,
	entryAt,
	failure,
	jsonResult,
	NAMES_ARE_DATA,
} from "./result.js";

const DESCRIPTION = `Delete files and folders from the user's WebDAV files, up to ${MAX_BATCH} in one call. Use it for "delete these", "throw away the drafts in Old" or "remove the folder Temp": pass every path at once, such as the ones list_folder or search_files returned; a folder is deleted with everything in it. Delete only what the user asked for. Returns each path's outcome (deleted, not_found or failed), so calling it again is safe, and whether the server keeps deleted files in a trash (Nextcloud and ownCloud do) or deleted them permanently: tell the user which. To put files somewhere else instead, use move_files. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	paths: z
		.array(z.string())
		.min(1)
		.max(MAX_BATCH)
		.describe(
			`The files and folders to delete, up to ${MAX_BATCH}, such as ["/Old/draft 1.md", "Old/draft 2.md"]. The root folder cannot be deleted.`
		),
});

/** One path's outcome. */
interface Deletion {
	kind?: "file" | "folder";
	note?: string;
	path: string;
	status: "deleted" | "failed" | "not_found";
}

async function deleteOne(webdav: Webdav, raw: string): Promise<Deletion> {
	let path = raw;
	try {
		path = normalizePath(raw);
		if (path === "/") {
			return {
				note: "The root folder cannot be deleted. Pass the files or folders inside it, which list_folder shows.",
				path,
				status: "failed",
			};
		}
		const entry = await entryAt(webdav, path);
		if (!entry) {
			return { note: NOT_FOUND, path, status: "not_found" };
		}
		const kind = entry.isFolder ? "folder" : "file";
		const response = await webdav.request("DELETE", path, {
			folder: entry.isFolder,
		});
		// 207 Multi-Status: only part of a folder went (RFC 4918).
		if (response.status === 207) {
			return {
				kind,
				note: `The server deleted only part of this folder, probably because a file in it is locked or not allowed. List ${path} with list_folder to see what is left.`,
				path,
				status: "failed",
			};
		}
		return { kind, path, status: "deleted" };
	} catch (error) {
		if (error instanceof WebdavError && error.status === 404) {
			return { note: NOT_FOUND, path, status: "not_found" };
		}
		if (error instanceof WebdavError || error instanceof PathError) {
			return { note: error.message, path, status: "failed" };
		}
		throw error;
	}
}

const TRASH =
	"The server keeps deleted files in its trash: list_deleted_files finds them there, and the user can restore them from the trash in the server's web interface until it is emptied.";
const PERMANENT =
	"The server does not report a trash, so the deleted files are gone for good: they can be restored only from a backup the user keeps elsewhere.";

export async function deleteFiles(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const results = await inOrder(args.paths, (path) =>
			deleteOne(webdav, path)
		);
		const counts = countOf(results);
		if (!counts.deleted) {
			return jsonResult({ counts, results });
		}
		const trash = (await webdav.capabilities()).undelete;
		return jsonResult({
			counts,
			deleted_to: trash ? "trash" : "permanently_deleted",
			note: trash ? TRASH : PERMANENT,
			results,
		});
	} catch (error) {
		return failure(error);
	}
}

export function registerDeleteFiles(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"delete_files",
		{
			// A repeat call finds nothing left and reports not_found.
			annotations: { ...DESTROYS, idempotentHint: true },
			description: DESCRIPTION,
			inputSchema,
			title: "Delete files",
		},
		(args) => deleteFiles(webdav, args)
	);
}
