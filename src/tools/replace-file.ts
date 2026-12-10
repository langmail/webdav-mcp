// replace_file: replaces a file's content, only when nobody changed the file
// since the agent read it. Over HTTP, where this computer is not the user's,
// it takes only text.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import {
	DESTROYS,
	entryAt,
	errorResult,
	failure,
	jsonResult,
	toItem,
} from "./result.js";
import { NOT_ONE_SOURCE, sourceOf } from "./upload.js";

const DESCRIPTION = `Replace the content of an existing file in the user's WebDAV files with text you wrote or a file from this computer. Use it for "update the notes file", "add today's meeting to Notes.md" or "replace the report with ~/Desktop/report.pdf". Pass the file's path, exactly one of text or localFile, and the ETag that read_file, list_folder, search_files or save_file returned for it: to change part of a file, read it with read_file first and send the whole new content. It never overwrites a newer version: if someone changed the file since you got that ETag, it refuses and writes nothing, and you read the file again and redo your change on what it says now. Returns the file's path, kind, size, modified time and new ETag. To save a new file, use save_file; to delete one, use delete_files.`;

/** The description over HTTP, which knows nothing of local files. */
const TEXT_DESCRIPTION = `Replace the content of an existing file in the user's WebDAV files with text you wrote. Use it for "update the notes file" or "add today's meeting to Notes.md". Pass the file's path, its whole new text, and the ETag that read_file, list_folder, search_files or save_file returned for it: to change part of a file, read it with read_file first and send the whole new content. It never overwrites a newer version: if someone changed the file since you got that ETag, it refuses and writes nothing, and you read the file again and redo your change on what it says now. Returns the file's path, kind, size, modified time and new ETag. To save a new file, use save_file; to delete one, use delete_files.`;

const etagInput = z
	.string()
	.min(1)
	.describe(
		'The file\'s ETag as read_file, list_folder, search_files or save_file returned it, such as "\\"5f2a9c\\"". It proves the file has not changed since.'
	);

const pathInput = z
	.string()
	.describe(
		'The file to replace, such as "/Notes/meeting.md". It must exist; to save a new file, use save_file.'
	);

const textSchema = z.object({
	etag: etagInput,
	path: pathInput,
	text: z
		.string()
		.describe("The file's whole new content, saved as UTF-8 text."),
});

const inputSchema = z.object({
	etag: etagInput,
	localFile: z
		.string()
		.optional()
		.describe(
			'A file on the computer this server runs on whose bytes become the file\'s content, as an absolute path or one starting with ~ for the home folder, such as "~/Desktop/report.pdf". Leave out when passing text. Hidden files and folders (names starting with a dot) are refused.'
		),
	path: pathInput,
	text: z
		.string()
		.optional()
		.describe(
			"The file's whole new content, saved as UTF-8 text. Leave out when passing localFile."
		),
});

const WEAK = /^W\//u;
const QUOTES = /^"|"$/gu;

/** An ETag without W/ and quotes, so "abc" and abc compare equal. */
const bare = (etag: string): string =>
	etag.trim().replace(WEAK, "").replaceAll(QUOTES, "");

const changed = (path: string): string =>
	`${path} changed since you got that ETag: someone else saved a newer version. Nothing was written. Read it again with read_file, redo your change on what it says now, and call replace_file with the new ETag.`;

export async function replaceFile(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	if ((args.text === undefined) === (args.localFile === undefined)) {
		return errorResult(NOT_ONE_SOURCE);
	}
	try {
		const path = normalizePath(args.path);
		const existing = path === "/" ? undefined : await entryAt(webdav, path);
		if (path === "/" || existing?.isFolder) {
			return errorResult(
				`${path} is a folder, not a file. Nothing was written. Pass the path of a file.`
			);
		}
		if (!existing) {
			return errorResult(
				`${path} does not exist. Nothing was written. To save a new file, use save_file; to find the file, use list_folder or search_files.`
			);
		}
		// Compared here as well as sent with If-Match: some servers, such as
		// rclone's, ignore conditional headers on PUT.
		if (existing.etag && bare(existing.etag) !== bare(args.etag)) {
			return errorResult(changed(path));
		}
		const source = await sourceOf(args);
		if ("error" in source) {
			return errorResult(source.error);
		}
		try {
			await webdav.request("PUT", path, {
				body: source.body,
				headers: {
					...source.headers,
					// If-Match compares strongly, so a weak ETag never matches it
					// (Apache's for a file changed in the last second): then the
					// check above is the only one.
					...(!WEAK.test(existing.etag ?? "") && {
						"If-Match": `"${bare(existing.etag ?? args.etag)}"`,
					}),
				},
			});
		} catch (error) {
			if (error instanceof WebdavError && error.status === 412) {
				return errorResult(changed(path));
			}
			throw error;
		}
		const saved = await entryAt(webdav, path).catch(() => undefined);
		return jsonResult(saved ? toItem(saved) : { path, size: source.size });
	} catch (error) {
		return failure(error);
	}
}

/** Registers replace_file; without `localFiles` (over HTTP) it takes only text. */
export function registerReplaceFile(
	server: McpServer,
	webdav: Webdav,
	localFiles: boolean
): void {
	if (!localFiles) {
		server.registerTool(
			"replace_file",
			{
				annotations: DESTROYS,
				description: TEXT_DESCRIPTION,
				inputSchema: textSchema,
				title: "Replace file",
			},
			(args) => replaceFile(webdav, args)
		);
		return;
	}
	server.registerTool(
		"replace_file",
		{
			annotations: DESTROYS,
			description: DESCRIPTION,
			inputSchema,
			title: "Replace file",
		},
		(args) => replaceFile(webdav, args)
	);
}
