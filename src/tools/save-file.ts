// save_file: saves a new file, from text the agent wrote or from a file on
// this computer, without ever replacing one that is there.

import { createReadStream } from "node:fs";
import { access, constants, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { localPath, refuseHiddenTarget } from "../local.js";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import {
	ADDS,
	entryAt,
	errorResult,
	failure,
	itemWithEtag,
	jsonResult,
	parentOf,
} from "./result.js";

const DESCRIPTION = `Save a new file in the user's WebDAV files: text you wrote (a report, notes, a summary, CSV or Markdown) or a file from this computer. Use it for "save these notes as Notes/2026-12-07.md" or "put ~/Desktop/scan.pdf in my Receipts folder". Pass the path to save to and exactly one of text or localFile; a local file put in a folder keeps its name, and it is sent straight from disk, so its bytes never pass through the conversation. It never replaces anything: if a file or folder already has that path it refuses and nothing changes (to replace a file, use replace_file if it is in your tool list, or save under another name), and if the folder to save into is missing it refuses too, and you can create it with create_folder and save again. Returns the saved file's path, kind, size, modified time and ETag. To copy a file from the WebDAV server to this computer, use download_file instead.`;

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

/** What the PUT sends: a body (a fresh stream per redirect) and its headers. */
async function sourceOf(args: z.infer<typeof inputSchema>): Promise<
	| {
			body: () => BodyInit;
			headers: Record<string, string>;
			name?: string;
			size: number;
	  }
	| { error: string }
> {
	if (args.localFile === undefined) {
		const text = args.text ?? "";
		return {
			body: () => text,
			headers: { "Content-Type": "text/plain; charset=utf-8" },
			size: Buffer.byteLength(text),
		};
	}
	const file = localPath(args.localFile);
	const stats = await stat(file).catch(() => undefined);
	if (!stats?.isFile()) {
		return {
			error: `${file} is not a file on this computer${stats?.isDirectory() ? " but a folder" : ""}. Nothing was saved. Check the path.`,
		};
	}
	await refuseHiddenTarget(file);
	const readable = await access(file, constants.R_OK).then(
		() => true,
		() => false
	);
	if (!readable) {
		return {
			error: `${file} cannot be read by the user this server runs as. Nothing was saved.`,
		};
	}
	return {
		body: () => Readable.toWeb(createReadStream(file)) as ReadableStream,
		// Without a length the body goes out chunked, which some servers and
		// proxies refuse for PUT.
		headers: { "Content-Length": String(stats.size) },
		name: basename(file),
		size: stats.size,
	};
}

const exists = (path: string): string =>
	`${path} already exists. Nothing was changed: save_file never replaces a file. To replace it, use replace_file if it is in your tool list; to keep both, save under another name.`;

export async function saveFile(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	if ((args.text === undefined) === (args.localFile === undefined)) {
		return errorResult(
			"Pass exactly one of text (content you wrote) or localFile (a file on this computer). Nothing was saved."
		);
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
		return jsonResult(
			saved ? itemWithEtag(saved) : { path, size: source.size }
		);
	} catch (error) {
		return failure(error);
	}
}

export function registerSaveFile(server: McpServer, webdav: Webdav): void {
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
