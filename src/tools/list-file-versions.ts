// list_file_versions: the earlier versions the server keeps of a file, newest
// first, with when each was saved. Nextcloud only; on any other server, or
// with versions turned off, it says the server keeps none.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { FileVersion, Webdav } from "../webdav.js";
import { PAGE_SIZE } from "./list-folder.js";
import { failure, jsonResult, NAMES_ARE_DATA, READ_ONLY } from "./result.js";

const DESCRIPTION = `List the earlier versions the server keeps of one file (Nextcloud keeps them each time a file is saved again). Use it for "how did this file change?", "when was the budget last edited before Friday?" or "which version did the notes have last Tuesday?". Returns the file as it is now (current: modified time in UTC, size in bytes and ETag) and its earlier versions newest first, each with when it was saved (UTC), its size and, where the server says, who saved it; at most ${PAGE_SIZE} at a time, and when more remain the result gives next_offset. The content a file had at a given moment is the newest version saved at or before that moment, or the current content when that moment is after current.modified. It only lists: the content of an earlier version cannot be read here (the user opens it from the file's versions in the server's web interface), and read_file reads only the content as it is now; for files that were deleted, list_deleted_files. On a server that keeps no versions it says so. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	offset: z
		.number()
		.int()
		.min(0)
		.default(0)
		.describe(
			"Skip this many versions: pass the next_offset a previous result gave to list older ones. Leave out to start at the newest."
		),
	path: z
		.string()
		.describe(
			'The file, such as "/Documents/Budget 2026.xlsx", as list_folder or search_files return it.'
		),
});

const NO_VERSIONS =
	"The server keeps no earlier versions of files, so there are none to list: only the current content exists, unless the user keeps a backup elsewhere. Nothing was changed.";
const UNREACHABLE =
	"The server keeps earlier versions, but they cannot be listed through this WEBDAV_URL, which does not name the account. Nothing was changed. The user can see them in the server's web interface, or set WEBDAV_URL to the remote.php/dav/files/<user>/ form.";

const toVersion = (version: FileVersion) => ({
	...(version.author && { author: version.author }),
	saved: version.saved,
	...(version.size !== undefined && { size: version.size }),
});

export async function listFileVersions(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
) {
	let path: string;
	let listed: Awaited<ReturnType<Webdav["listVersions"]>>;
	try {
		path = normalizePath(args.path);
		listed = await webdav.listVersions(path);
	} catch (error) {
		return failure(error);
	}
	if (listed.status !== "ok") {
		return jsonResult({
			note: listed.status === "no_versions" ? NO_VERSIONS : UNREACHABLE,
			path,
		});
	}
	const { current, versions } = listed;
	const page = versions.slice(args.offset, args.offset + PAGE_SIZE);
	const next = args.offset + page.length;
	const more = next < versions.length;
	return jsonResult({
		current: {
			...(current.etag && { etag: current.etag }),
			...(current.modified && { modified: current.modified }),
			...(current.size !== undefined && { size: current.size }),
		},
		path,
		total: versions.length,
		versions: page.map(toVersion),
		...(versions.length === 0 && {
			note: "The server keeps no earlier version of this file: it has not been changed since it was saved, or its versions have expired. Only the current content exists.",
		}),
		...(more && {
			next_offset: next,
			note: `Showing versions ${args.offset + 1}–${next} of ${versions.length}, newest first. To list older ones, call list_file_versions again with the same path and offset ${next}.`,
		}),
		...(page.length === 0 &&
			versions.length > 0 && {
				note: `offset ${args.offset} is past the last of ${versions.length} versions. Leave offset out to start at the newest.`,
			}),
	});
}

export function registerListFileVersions(
	server: McpServer,
	webdav: Webdav
): void {
	server.registerTool(
		"list_file_versions",
		{
			annotations: READ_ONLY,
			description: DESCRIPTION,
			inputSchema,
			title: "List file versions",
		},
		(args) => listFileVersions(webdav, args)
	);
}
