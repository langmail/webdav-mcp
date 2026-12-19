// restore_deleted_files: puts files and folders from the server's trash back
// where they were, many in one call, never replacing anything that is there.
// Nextcloud only, like list_deleted_files.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { kindOf } from "../kinds.js";
import { normalizePath, PathError } from "../paths.js";
import type { DeletedEntry, Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import type { Existing } from "./organize.js";
import { countOf, existingOf, inOrder, MAX_BATCH } from "./organize.js";
import {
	entryAt,
	failure,
	jsonResult,
	MOVES,
	NAMES_ARE_DATA,
	parentOf,
} from "./result.js";

const DESCRIPTION = `Put files and folders the user deleted back where they were, from the server's trash (Nextcloud keeps one), up to ${MAX_BATCH} in one call. Use it for "I deleted the lease PDF, get it back" or "restore the Old folder": pass the paths list_deleted_files returned, or a deleted item's bare name when only one deleted item has it; a folder comes back with everything in it. It never replaces anything: when something is at the path already, that path is reported as a conflict, with what is there, and stays in the trash; ask the user whether to rename what is there with rename_file first. Returns each path's outcome (restored, already_there, conflict, not_found or failed); not_found lists the deleted items with the same name, and a path restored by an earlier call is reported already_there, so calling it again is safe. When the folder an item was in is gone, nothing is restored for it: create the folder with create_folder, then call again. On a server that keeps no trash it says so. To find what was deleted, use list_deleted_files; to move files that still exist, move_files. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	paths: z
		.array(z.string())
		.min(1)
		.max(MAX_BATCH)
		.describe(
			`Where the deleted items were, up to ${MAX_BATCH}, as list_deleted_files returns them, such as ["/Documents/Lease 2024.pdf", "/Work/Old"]. A bare name such as "Lease 2024.pdf" also works when only one deleted item has it.`
		),
});

const NO_TRASH =
	"This server keeps no trash, so a deleted file is gone for good and nothing can be restored: tell the user that now. Only a backup they keep elsewhere can bring it back, and searching this server will not find a deleted file. Search with search_files only if the user is unsure they deleted it. Nothing was changed.";
const UNREACHABLE =
	"The server keeps a trash, but it cannot be reached through this WEBDAV_URL, which does not name the account. Nothing was changed. The user can restore the files from the trash in the server's web interface, or set WEBDAV_URL to the remote.php/dav/files/<user>/ form.";

/** A deleted item as an option to pick from. */
const optionOf = (item: DeletedEntry) => ({
	...(item.deleted && { deleted: item.deleted }),
	kind: kindOf(item),
	path: item.path,
});

/** One path's outcome. */
interface Restoration {
	/** What is at the path already, for a conflict. */
	existing?: Existing;
	kind?: string;
	note?: string;
	/** Deleted items with the same name, for not_found. */
	options?: ReturnType<typeof optionOf>[];
	path: string;
	status: "already_there" | "conflict" | "failed" | "not_found" | "restored";
}

const fold = (value: string): string => value.normalize("NFC").toLowerCase();

const nameOf = (path: string): string => path.split("/").at(-1) ?? "";

/** The newest deletion first, so a path deleted twice restores its last version. */
const newestFirst = (a: DeletedEntry, b: DeletedEntry): number =>
	(b.deleted ?? "").localeCompare(a.deleted ?? "");

/**
 * The trash item `raw` names: the newest one deleted from that path, or
 * from a bare name the only path deleted under it. Otherwise the path the
 * outcome reports and the items with that name, as options.
 */
function resolve(
	trash: readonly DeletedEntry[],
	raw: string
):
	| { item: DeletedEntry; path: string }
	| { options: DeletedEntry[]; path: string } {
	const path = normalizePath(raw);
	const atPath = trash.filter((t) => t.path === path).sort(newestFirst);
	if (atPath[0]) {
		return { item: atPath[0], path };
	}
	const name = fold(nameOf(path));
	const named = trash.filter((t) => fold(t.name) === name).sort(newestFirst);
	const paths = new Set(named.map((t) => t.path));
	// A bare name has no slash; "/a.pdf" is a path in the top folder.
	const [only] = named;
	if (only && paths.size === 1 && !raw.includes("/")) {
		return { item: only, path: only.path };
	}
	return { options: named, path };
}

/** The deleted folder nearest above `path`, which restoring brings its folder back. */
function deletedFolderAbove(
	trash: readonly DeletedEntry[],
	path: string
): string | undefined {
	for (let at = parentOf(path); at !== "/"; at = parentOf(at)) {
		if (trash.some((t) => t.isFolder && t.path === at)) {
			return at;
		}
	}
}

/** Segments in a path, so folders restore before what was in them. */
function depthOf(raw: string): number {
	try {
		return normalizePath(raw).split("/").length;
	} catch {
		return 0;
	}
}

async function restoreOne(
	webdav: Webdav,
	trash: DeletedEntry[],
	raw: string
): Promise<Restoration> {
	let path = raw;
	try {
		const found = resolve(trash, raw);
		({ path } = found);
		if ("options" in found) {
			const options = found.options.length
				? { options: found.options.map(optionOf) }
				: {};
			if (found.options.length === 0 && (await entryAt(webdav, path))) {
				return {
					note: "Nothing deleted from this path is in the trash, and something is at it: probably restored by an earlier call.",
					...options,
					path,
					status: "already_there",
				};
			}
			return {
				note: found.options.length
					? "Nothing deleted from this path is in the trash, or several deleted items have this name. The deleted items with this name are in options: pass the path of the one to restore."
					: "Nothing deleted from this path is in the trash. Look it up with list_deleted_files.",
				...options,
				path,
				status: "not_found",
			};
		}
		const { item } = found;
		const kind = kindOf(item);
		// Checked first: Nextcloud would restore under a renamed copy, or
		// into the account's top folder.
		const [there, parent] = await Promise.all([
			entryAt(webdav, path),
			entryAt(webdav, parentOf(path)),
		]);
		if (there) {
			return {
				existing: existingOf(there),
				kind,
				note: "Something is at this path already, so it stays in the trash. Ask the user whether to rename what is there with rename_file, then call again.",
				path,
				status: "conflict",
			};
		}
		if (!parent?.isFolder) {
			const folder = deletedFolderAbove(trash, path);
			return {
				kind,
				note: folder
					? `The folder it was in is gone, and ${folder} is in the trash, so it stays there. Restore ${folder} first, then call again if it is still missing.`
					: `The folder it was in, ${parentOf(path)}, is gone, so it stays in the trash. Create the folder with create_folder, then call again.`,
				path,
				status: "failed",
			};
		}
		await webdav.restoreFromTrash(item);
		trash.splice(trash.indexOf(item), 1);
		return { kind, path, status: "restored" };
	} catch (error) {
		if (error instanceof WebdavError || error instanceof PathError) {
			return { note: error.message, path, status: "failed" };
		}
		throw error;
	}
}

export async function restoreDeletedFiles(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const trash = await webdav.listTrash();
		if (trash.status !== "ok") {
			return jsonResult({
				note: trash.status === "no_trash" ? NO_TRASH : UNREACHABLE,
			});
		}
		const entries = [...trash.entries];
		// Shallower paths first, so a deleted folder is back before what was
		// deleted from it; the results keep the order the paths came in.
		const order = args.paths
			.map((path, index) => ({ index, path }))
			.sort((a, b) => depthOf(a.path) - depthOf(b.path));
		const done = await inOrder(order, async ({ index, path }) => ({
			index,
			result: await restoreOne(webdav, entries, path),
		}));
		const results = done.sort((a, b) => a.index - b.index).map((d) => d.result);
		return jsonResult({ counts: countOf(results), results });
	} catch (error) {
		return failure(error);
	}
}

export function registerRestoreDeletedFiles(
	server: McpServer,
	webdav: Webdav
): void {
	server.registerTool(
		"restore_deleted_files",
		{
			annotations: MOVES,
			description: DESCRIPTION,
			inputSchema,
			title: "Restore deleted files",
		},
		(args) => restoreDeletedFiles(webdav, args)
	);
}
