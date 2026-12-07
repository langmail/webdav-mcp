// download_file: copies a file from the WebDAV server to the computer this
// server runs on, streamed to disk, never into the conversation, and never
// over a file that is already there.

import type { FileHandle } from "node:fs/promises";
import { open, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LocalPathError, localPath, refuseHiddenTarget } from "../local.js";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { entryAt, errorResult, failure, jsonResult } from "./result.js";

const SEPARATORS = /[/\\]/u;

const DESCRIPTION = `Download a file from the user's WebDAV files to this computer. Use it for "put Invoices/2025-03.pdf in my Downloads folder" or "save a copy of the lease on my desktop": pass the file's path and a local folder (the file keeps its name) or a local file path. The file goes straight to disk, so its content never passes through the conversation; to read what a file says, use read_file instead. It never replaces a local file: if one with that name is there it refuses and nothing changes, so pick another name. Returns the local path and the size in bytes. To upload a local file to the WebDAV server, use save_file where the user's access level offers it.`;

const inputSchema = z.object({
	localPath: z
		.string()
		.describe(
			'Where to put the file on this computer, as an absolute path or one starting with ~ for the user\'s home folder: a folder, such as "~/Downloads", or a full file path, such as "~/Desktop/lease.pdf". The folder must exist. Hidden files and folders (names starting with a dot) are refused.'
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
	if (there && !there.isDirectory()) {
		return { error: alreadyThere(given) };
	}
	if (there) {
		// The name comes from the server, so it is checked like the agent's path.
		if (SEPARATORS.test(name)) {
			throw new LocalPathError(
				`The file's name ${JSON.stringify(name)} cannot be used on this computer. Nothing was downloaded. Pass a full file path instead.`
			);
		}
		await refuseHiddenTarget(given);
		return { file: localPath(join(given, name)) };
	}
	const folder = dirname(given);
	const folderThere = await stat(folder).catch(() => undefined);
	if (!folderThere?.isDirectory()) {
		return {
			error: `The folder ${folder} does not exist on this computer. Nothing was downloaded. Pass an existing folder, such as ~/Downloads.`,
		};
	}
	await refuseHiddenTarget(folder);
	return { file: given };
}

/** The new local file, opened so that nothing else can take its name. */
async function create(
	file: string
): Promise<{ handle: FileHandle } | { error: string }> {
	try {
		// "wx" fails when the file exists, also when it appeared just now.
		return { handle: await open(file, "wx") };
	} catch (error) {
		const { code, message } = error as NodeJS.ErrnoException;
		return {
			error:
				code === "EEXIST"
					? alreadyThere(file)
					: `${file} could not be created on this computer: ${message}. Nothing was downloaded. Pick another folder, such as ~/Downloads.`,
		};
	}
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
		const created = await create(target.file);
		if ("error" in created) {
			return errorResult(created.error);
		}
		const out = created.handle.createWriteStream();
		try {
			const response = await webdav.request("GET", path);
			await pipeline(
				response.body
					? Readable.fromWeb(response.body as WebReadableStream)
					: Readable.from([]),
				out
			);
		} catch (error) {
			await created.handle.close().catch(() => undefined);
			await rm(target.file, { force: true });
			if (error instanceof WebdavError) {
				return failure(error);
			}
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
