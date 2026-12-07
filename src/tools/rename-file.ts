// rename_file: gives a file or folder a new name in the same folder, never
// replacing anything that has that name.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { inFolder, nameSchema, partly, transfer } from "./organize.js";
import {
	entryAt,
	errorResult,
	failure,
	itemWithEtag,
	jsonResult,
	MOVES,
	NAMES_ARE_DATA,
	parentOf,
} from "./result.js";

const DESCRIPTION = `Rename a file or folder in the user's WebDAV files, keeping it in the same folder. Use it for "rename scan001.pdf to 2025 Lease.pdf" or "call the Misc folder Old stuff". Pass its path and the new name, without any folder. It never replaces anything: if something in that folder already has the new name, it refuses and nothing changes. Returns the file or folder at its new path; when it already has the new name, or an earlier call renamed it, it says so, so calling it again is safe. To put files in another folder, use move_files; to keep the original under its old name, use copy_files. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	name: nameSchema.describe(
		'The new name, such as "2025 Lease.pdf", without any folder.'
	),
	path: z
		.string()
		.describe(
			'The file or folder to rename, such as "/Contracts/scan001.pdf".'
		),
});

export async function renameFile(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const path = normalizePath(args.path);
		if (path === "/") {
			return errorResult(
				"The root folder cannot be renamed. Nothing was changed."
			);
		}
		const to = inFolder(parentOf(path), args.name);
		const [source, there] = await Promise.all([
			entryAt(webdav, path),
			to === path ? undefined : entryAt(webdav, to),
		]);
		if (to === path && source) {
			return jsonResult({
				...itemWithEtag(source),
				note: `${path} already has that name. Nothing was changed.`,
			});
		}
		if (!source) {
			return there
				? jsonResult({
						...itemWithEtag(there),
						note: `${path} is not there, but ${to} is, so it was probably renamed by an earlier call. Nothing was changed.`,
					})
				: errorResult(
						`${path} does not exist. Nothing was renamed. List its folder with list_folder to see what is there.`
					);
		}
		const taken = `${to} already exists. Nothing was renamed: rename_file never replaces anything. Pick another name.`;
		// Looked up as well as sent with Overwrite: F, in case a server ignores
		// that header.
		const done = there
			? "conflict"
			: await transfer(webdav, "MOVE", source, to);
		if (done === "conflict") {
			return errorResult(taken);
		}
		if (done === "partial") {
			return errorResult(partly(path, to, "renamed"));
		}
		const renamed = await entryAt(webdav, to).catch(() => undefined);
		return jsonResult(
			renamed ? itemWithEtag(renamed) : { name: args.name, path: to }
		);
	} catch (error) {
		return failure(error);
	}
}

export function registerRenameFile(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"rename_file",
		{
			annotations: MOVES,
			description: DESCRIPTION,
			inputSchema,
			title: "Rename file",
		},
		(args) => renameFile(webdav, args)
	);
}
