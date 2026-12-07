// list_folder: what is directly in one folder, a page at a time.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import {
	byFolderThenName,
	errorResult,
	failure,
	jsonResult,
	NAMES_ARE_DATA,
	READ_ONLY,
	toItem,
} from "./result.js";

/** Entries per page. */
export const PAGE_SIZE = 200;

const DESCRIPTION = `List what is directly in one folder of the user's WebDAV files: its files and subfolders, not their contents. Use it for "what's in Documents?" or to look around before reading or saving a file. Returns the folder's path, how many entries it holds, and each entry's name, path, kind (folder, document, pdf, spreadsheet, presentation, image, audio, video, archive, text or other), size in bytes, modified time (UTC) and, for a file, its ETag, folders first, then by name, at most ${PAGE_SIZE} at a time; when more remain, the result gives next_offset to list the next ones. To find files by name, kind or date anywhere below a folder, or the most recent ones, use search_files instead. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	offset: z
		.number()
		.int()
		.min(0)
		.default(0)
		.describe(
			"Skip this many entries: pass the next_offset a previous result gave to list the next ones. Leave out to start at the first."
		),
	folder: z
		.string()
		.default("/")
		.describe(
			'The folder to list, such as "/Documents" or "Documents/2026". "/" (the default) is the top folder this server can see.'
		),
});

export async function listFolder(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
) {
	let folder: string;
	try {
		folder = normalizePath(args.folder);
	} catch (error) {
		return failure(error);
	}
	let entries: Awaited<ReturnType<Webdav["propfind"]>>;
	try {
		entries = await webdav.propfind(folder, 1);
	} catch (error) {
		return failure(error);
	}
	const self = entries.find((e) => e.path === folder);
	if (self && !self.isFolder) {
		const parent = folder.slice(0, folder.lastIndexOf("/")) || "/";
		return errorResult(
			`${folder} is a file, not a folder. List its folder ${parent} instead, or use search_files to find files by name.`
		);
	}
	const items = entries
		.filter((e) => e.path !== folder)
		.map(toItem)
		.sort(byFolderThenName);
	const page = items.slice(args.offset, args.offset + PAGE_SIZE);
	const next = args.offset + page.length;
	const more = next < items.length;
	return jsonResult({
		entries: page,
		folder,
		total: items.length,
		...(more && {
			next_offset: next,
			note: `Showing entries ${args.offset + 1}–${next} of ${items.length}. To list the next ones, call list_folder again with folder "${folder}" and offset ${next}.`,
		}),
		...(page.length === 0 &&
			items.length > 0 && {
				note: `offset ${args.offset} is past the last of ${items.length} entries. Leave offset out to start at the first.`,
			}),
	});
}

export function registerListFolder(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"list_folder",
		{
			annotations: READ_ONLY,
			description: DESCRIPTION,
			inputSchema,
			title: "List folder",
		},
		(args) => listFolder(webdav, args)
	);
}
