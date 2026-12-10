// save_file: saves a new file, from text the agent wrote or from a file on
// this computer, without ever replacing one that is there. Over HTTP, where
// this computer is not the user's, it takes only text.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import {
	ADDS,
	entryAt,
	errorResult,
	failure,
	jsonResult,
	parentOf,
	toItem,
} from "./result.js";
import { NOT_ONE_SOURCE, sourceOf } from "./upload.js";

const DESCRIPTION = `Save a new file in the user's WebDAV files: text you wrote (a report, notes, a summary, CSV or Markdown) or a file from this computer. Use it for "save these notes as Notes/2026-12-07.md" or "put ~/Desktop/scan.pdf in my Receipts folder". Pass the path to save to and exactly one of text or localFile; a local file put in a folder keeps its name, and it is sent straight from disk, so its bytes never pass through the conversation. It never replaces anything: if a file or folder already has that path it refuses and nothing changes (to replace a file, use replace_file if it is in your tool list, or save under another name), and if the folder to save into is missing it refuses too, and you can create it with create_folder and save again. Returns the saved file's path, kind, size, modified time and ETag. To copy a file from the WebDAV server to this computer, use download_file instead.`;

/** The description over HTTP, which knows nothing of local files. */
const TEXT_DESCRIPTION = `Save a new file in the user's WebDAV files from text you wrote: a report, notes, a summary, CSV or Markdown. Use it for "save these notes as Notes/2026-12-07.md". Pass the path to save to and the text. It never replaces anything: if a file or folder already has that path it refuses and nothing changes (to replace a file, use replace_file if it is in your tool list, or save under another name), and if the folder to save into is missing it refuses too, and you can create it with create_folder and save again. Returns the saved file's path, kind, size, modified time and ETag.`;

const textSchema = z.object({
	path: z
		.string()
		.describe(
			'Where to save the file in the WebDAV files, with its name, such as "/Notes/2026-12-07.md". Call save_file straight away: if the folder is missing, it says so and saves nothing.'
		),
	text: z.string().describe("The file's content, saved as UTF-8 text."),
});

const inputSchema = z.object({
	localFile: z
		.string()
		.optional()
		.describe(
			'A file on the computer this server runs on to upload, as an absolute path or one starting with ~ for the home folder, such as "~/Desktop/scan.pdf". Leave out when passing text. Hidden files and folders (names starting with a dot) are refused.'
		),
	path: z
		.string()
		.describe(
			'Where to save the file in the WebDAV files, with its name, such as "/Notes/2026-12-07.md" or "Receipts/scan.pdf". With localFile it can also be a folder, such as "Receipts", and the file keeps its name. Call save_file straight away: if the folder is missing, it says so and saves nothing.'
		),
	text: z
		.string()
		.optional()
		.describe(
			"The file's content, saved as UTF-8 text. Leave out when passing localFile."
		),
});

const exists = (path: string): string =>
	`${path} already exists. Nothing was changed: save_file never replaces a file. To replace it, use replace_file if it is in your tool list; to keep both, save under another name.`;

export async function saveFile(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	if ((args.text === undefined) === (args.localFile === undefined)) {
		return errorResult(NOT_ONE_SOURCE);
	}
	try {
		const given = normalizePath(args.path);
		const source = await sourceOf(args);
		if ("error" in source) {
			return errorResult(source.error);
		}
		let path = given;
		let existing = given === "/" ? undefined : await entryAt(webdav, given);
		// A local file put in a folder keeps its name, as download_file does.
		if ((given === "/" || existing?.isFolder) && source.name) {
			path = given === "/" ? `/${source.name}` : `${given}/${source.name}`;
			existing = await entryAt(webdav, path);
		}
		if (path === "/" || existing?.isFolder) {
			return errorResult(
				`${path} is a folder. Nothing was saved. Pass a path for the new file inside it, with the file's name.`
			);
		}
		if (existing) {
			return errorResult(exists(path));
		}
		const folder = parentOf(path);
		// The file was looked up as well as sent with If-None-Match: some
		// servers, such as rclone's, ignore that header and would replace it.
		const parent = await entryAt(webdav, folder);
		if (!parent) {
			return errorResult(
				`The folder ${folder} does not exist. Nothing was saved. Create it with create_folder, then save the file again.`
			);
		}
		if (!parent.isFolder) {
			return errorResult(
				`${folder} is a file, not a folder, so nothing can be saved in it. Nothing was saved. Pick a path in a folder.`
			);
		}
		try {
			await webdav.request("PUT", path, {
				body: source.body,
				headers: { ...source.headers, "If-None-Match": "*" },
			});
		} catch (error) {
			if (error instanceof WebdavError && error.status === 412) {
				return errorResult(exists(path));
			}
			throw error;
		}
		const saved = await entryAt(webdav, path).catch(() => undefined);
		return jsonResult(saved ? toItem(saved) : { path, size: source.size });
	} catch (error) {
		return failure(error);
	}
}

/** Registers save_file; without `localFiles` (over HTTP) it takes only text. */
export function registerSaveFile(
	server: McpServer,
	webdav: Webdav,
	localFiles: boolean
): void {
	if (!localFiles) {
		server.registerTool(
			"save_file",
			{
				annotations: ADDS,
				description: TEXT_DESCRIPTION,
				inputSchema: textSchema,
				title: "Save file",
			},
			(args) => saveFile(webdav, args)
		);
		return;
	}
	server.registerTool(
		"save_file",
		{
			annotations: ADDS,
			description: DESCRIPTION,
			inputSchema,
			title: "Save file",
		},
		(args) => saveFile(webdav, args)
	);
}
