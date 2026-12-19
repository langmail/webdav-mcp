// list_deleted_files: what is in the server's trash, newest deletion first,
// with where each item was. Nextcloud only; on any other server, or with the
// trash turned off, it says the server keeps none.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { kindOf } from "../kinds.js";
import { normalizePath } from "../paths.js";
import type { DeletedEntry, Webdav } from "../webdav.js";
import { PAGE_SIZE } from "./list-folder.js";
import { failure, jsonResult, NAMES_ARE_DATA, READ_ONLY } from "./result.js";

const DESCRIPTION = `List the files and folders the user deleted that are still in the server's trash (Nextcloud keeps one). Use it for "I deleted the budget spreadsheet, can I get it back?" or "what did I delete last week?". Returns each deleted item's path (where it was), name, kind, size in bytes and when it was deleted (UTC), newest deletion first, at most ${PAGE_SIZE} at a time; when more remain, the result gives next_offset. A deleted folder is one item, with everything that was in it. It only lists: restore_deleted_files puts items back where they were, where the user's access level offers it; otherwise the user restores them from the trash in the server's web interface. On a server that keeps no trash it says so, and that is the answer to give the user: a deleted file is gone for good and comes back only from a backup the user keeps elsewhere. For a file the user thinks still exists, use search_files or list_folder, and list_file_versions for what such a file held before it was changed. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	folder: z
		.string()
		.default("/")
		.describe(
			'Only items that were in this folder or below it, such as "/Documents". "/" (the default) is everything deleted from the top folder this server can see.'
		),
	name: z
		.string()
		.max(200)
		.optional()
		.describe(
			'Words from the deleted item\'s name, such as "budget". An item matches when its name holds every word, in any case and anywhere in the name. Leave out to list every deleted item.'
		),
	offset: z
		.number()
		.int()
		.min(0)
		.default(0)
		.describe(
			"Skip this many items: pass the next_offset a previous result gave to list the next ones. Leave out to start at the first."
		),
});

const NO_TRASH =
	"This server keeps no trash, so a deleted file is gone for good: tell the user that now. Only a backup they keep elsewhere can bring it back, and searching this server will not find a deleted file. Search with search_files only if the user is unsure they deleted it. Nothing was changed.";
const UNREACHABLE =
	"The server keeps a trash, but it cannot be listed through this WEBDAV_URL, which does not name the account. Nothing was changed. The user can look in the trash in the server's web interface, or set WEBDAV_URL to the remote.php/dav/files/<user>/ form.";

const WHITESPACE = /\s+/u;
const fold = (value: string): string => value.normalize("NFC").toLowerCase();

const isIn = (folder: string, path: string): boolean =>
	folder === "/" || path === folder || path.startsWith(`${folder}/`);

const toItem = (entry: DeletedEntry) => ({
	...(entry.deleted && { deleted: entry.deleted }),
	kind: kindOf(entry),
	name: entry.name,
	path: entry.path,
	...(entry.size !== undefined && { size: entry.size }),
});

export async function listDeletedFiles(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
) {
	let folder: string;
	let trash: Awaited<ReturnType<Webdav["listTrash"]>>;
	try {
		folder = normalizePath(args.folder);
		trash = await webdav.listTrash();
	} catch (error) {
		return failure(error);
	}
	if (trash.status !== "ok") {
		return jsonResult({
			note: trash.status === "no_trash" ? NO_TRASH : UNREACHABLE,
		});
	}
	const words = fold(args.name ?? "")
		.split(WHITESPACE)
		.filter((w) => w !== "");
	const items = trash.entries
		.filter(
			(e) =>
				isIn(folder, e.path) && words.every((w) => fold(e.name).includes(w))
		)
		.sort((a, b) => (b.deleted ?? "").localeCompare(a.deleted ?? ""))
		.map(toItem);
	const page = items.slice(args.offset, args.offset + PAGE_SIZE);
	const next = args.offset + page.length;
	const more = next < items.length;
	return jsonResult({
		entries: page,
		folder,
		total: items.length,
		...(items.length === 0 && {
			note:
				trash.entries.length === 0
					? "The trash is empty: an item removed from it comes back only from a backup the user keeps elsewhere."
					: "Nothing in the trash matches. Try fewer name words or a wider folder; an item may also have been removed from the trash already, and then comes back only from a backup.",
		}),
		...(more && {
			next_offset: next,
			note: `Showing items ${args.offset + 1}–${next} of ${items.length}. To list the next ones, call list_deleted_files again with the same folder and name and offset ${next}.`,
		}),
		...(page.length === 0 &&
			items.length > 0 && {
				note: `offset ${args.offset} is past the last of ${items.length} items. Leave offset out to start at the first.`,
			}),
	});
}

export function registerListDeletedFiles(
	server: McpServer,
	webdav: Webdav
): void {
	server.registerTool(
		"list_deleted_files",
		{
			annotations: READ_ONLY,
			description: DESCRIPTION,
			inputSchema,
			title: "List deleted files",
		},
		(args) => listDeletedFiles(webdav, args)
	);
}
