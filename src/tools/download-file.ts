// download_file: copies a file from the WebDAV server to the computer this
// server runs on, streamed to disk, never into the conversation, and never
// over a file that is already there.

import { createWriteStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { localPath } from "../local.js";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { entryAt, errorResult, failure, jsonResult } from "./result.js";

const DESCRIPTION = `Download a file from the user's WebDAV files to this computer. Use it for "put Invoices/2025-03.pdf in my Downloads folder" or "save a copy of the lease on my desktop": pass the file's path and a local folder (the file keeps its name) or a local file path. The file goes straight to disk, so its content never passes through the conversation; to read what a file says, use read_file instead. It never replaces a local file: if one with that name is there it refuses and nothing changes, so pick another name. Returns the local path and the size in bytes. To upload a local file to the WebDAV server, use save_file where the user's access level offers it.`;

const inputSchema = z.object({
	localPath: z
		.string()
		.describe(
			'Where to put the file on this computer: a folder, such as "~/Downloads" (~ is the user\'s home folder), or a full file path, such as "~/Desktop/lease.pdf". The folder must exist. Hidden files and folders (names starting with a dot) are refused.'
		),
	path: z
		.string()
		.describe(
			'The file to download, such as "/Invoices/2025-03.pdf", as list_folder or search_files return it.'
		),
});

/** The local file to write, or the error to return. */
async function targetOf(
	raw: string,
	name: string
): Promise<{ file: string } | { error: string }> {
	const given = localPath(raw);
	const there = await stat(given).catch(() => undefined);
	if (there?.isDirectory()) {
		return { file: join(given, name) };
	}
	if (there) {
		return { error: alreadyThere(given) };
	}
	const folder = await stat(dirname(given)).catch(() => undefined);
	if (!folder?.isDirectory()) {
		return {
			error: `The folder ${dirname(given)} does not exist on this computer. Nothing was downloaded. Pass an existing folder, such as ~/Downloads.`,
		};
	}
	return { file: given };
}

const alreadyThere = (file: string): string =>
	`${file} already exists on this computer. Nothing was downloaded or changed: download_file never replaces a local file. Pass another file name, such as "${dirname(file)}/copy of ${basename(file)}".`;

export async function downloadFile(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const path = normalizePath(args.path);
		const entry = await entryAt(webdav, path);
		if (!entry) {
			return errorResult(
				`${path} does not exist on the WebDAV server. List its folder with list_folder to see what is there.`
			);
		}
		if (entry.isFolder) {
			return errorResult(
				`${path} is a folder; download_file downloads one file at a time. List it with list_folder to see its files.`
			);
		}
		const target = await targetOf(args.localPath, entry.name);
		if ("error" in target) {
			return errorResult(target.error);
		}
		const response = await webdav.request("GET", path);
		// "wx" fails when the file exists, also when it appeared just now.
		const out = createWriteStream(target.file, { flags: "wx" });
		const opened = await new Promise<boolean>((resolve, reject) => {
			out.once("open", () => resolve(true));
			out.once("error", (error: NodeJS.ErrnoException) =>
				error.code === "EEXIST" ? resolve(false) : reject(error)
			);
		});
		if (!opened) {
			await response.body?.cancel();
			return errorResult(alreadyThere(target.file));
		}
		try {
			await pipeline(
				response.body
					? Readable.fromWeb(response.body as WebReadableStream)
					: Readable.from([]),
				out
			);
		} catch (error) {
			await rm(target.file, { force: true });
			return errorResult(
				`The download of ${path} broke off: ${(error as Error).message}. Nothing was kept on this computer. Try again.`
			);
		}
		return jsonResult({ localPath: target.file, path, size: out.bytesWritten });
	} catch (error) {
		return failure(error);
	}
}

export function registerDownloadFile(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"download_file",
		{
			// It writes a new file on this computer, but changes nothing on the
			// WebDAV server and never replaces a local file.
			annotations: {
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
				readOnlyHint: false,
			},
			description: DESCRIPTION,
			inputSchema,
			title: "Download file",
		},
		(args) => downloadFile(webdav, args)
	);
}
