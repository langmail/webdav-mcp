// What move_files, copy_files and rename_file share: the target folder check
// and one MOVE or COPY that never replaces what is there.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Entry, Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { entryAt, errorResult } from "./result.js";

/** At most this many paths per call. */
export const MAX_BATCH = 100;

/** A new name for a file or folder: one path segment. */
export const nameSchema = z
	.string()
	.trim()
	.min(1)
	.refine((name) => !(name.includes("/") || name === "." || name === ".."), {
		message:
			"A name has no slashes and is not . or ..; to put it in another folder, use move_files.",
	});

/** "/a/b" for the file `name` in `folder`. */
export const inFolder = (folder: string, name: string): string =>
	folder === "/" ? `/${name}` : `${folder}/${name}`;

/**
 * The target folder's entry, or the refusal when it is missing or a file, so
 * a typo never becomes a new folder.
 */
export async function targetFolder(
	webdav: Webdav,
	folder: string,
	verb: string
): Promise<CallToolResult | undefined> {
	const target = await entryAt(webdav, folder);
	if (!target) {
		return errorResult(
			`The folder ${folder} does not exist. Nothing was ${verb}. Create it with create_folder, then call this again.`
		);
	}
	if (!target.isFolder) {
		return errorResult(
			`${folder} is a file, not a folder. Nothing was ${verb}. Pass a folder.`
		);
	}
}

/**
 * MOVE or COPY `source` to `to` with `Overwrite: F`: "done", "conflict" when
 * the server says something is there already, or "partial" when it moved or
 * copied only part of a folder (207 Multi-Status, RFC 4918).
 */
export async function transfer(
	webdav: Webdav,
	method: "COPY" | "MOVE",
	source: Entry,
	to: string
): Promise<"conflict" | "done" | "partial"> {
	try {
		const response = await webdav.request(method, source.path, {
			destination: to,
			folder: source.isFolder,
			headers: { Overwrite: "F" },
		});
		return response.status === 207 ? "partial" : "done";
	} catch (error) {
		if (error instanceof WebdavError && error.status === 412) {
			return "conflict";
		}
		throw error;
	}
}

/** The note for a folder the server moved or copied only part of. */
export const partly = (path: string, to: string, verb: string): string =>
	`The server ${verb} only part of this folder, probably because a file in it is locked or not allowed. List ${path} and ${to} with list_folder to see what is where.`;

/** Whether `folder` is `path` itself or inside it. */
export const isInside = (folder: string, path: string): boolean =>
	folder === path || folder.startsWith(`${path}/`);

/** The note for a path the server does not have. */
export const NOT_FOUND =
	"Nothing is at this path. Look it up with list_folder or search_files.";

/** What is in the way of a move or copy. */
export interface Existing {
	kind: "file" | "folder";
	path: string;
	size?: number;
}

/** One path's outcome in a batch. */
export interface Outcome {
	/** What is at `to` already, for a conflict. */
	existing?: Existing;
	note?: string;
	path: string;
	status:
		| "already_there"
		| "conflict"
		| "copied"
		| "failed"
		| "moved"
		| "not_found";
	to?: string;
}

export const existingOf = (entry: Entry): Existing => ({
	kind: entry.isFolder ? "folder" : "file",
	path: entry.path,
	...(!entry.isFolder && entry.size !== undefined && { size: entry.size }),
});

/** The counts of each status, for the line above the per-path results. */
export function countOf(
	outcomes: readonly { status: string }[]
): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const { status } of outcomes) {
		counts[status] = (counts[status] ?? 0) + 1;
	}
	return counts;
}

/**
 * `run` for each item, one after the other, so two items with the same name
 * in one batch end as one done and one conflict rather than racing.
 */
export const inOrder = <T, R = Outcome>(
	items: readonly T[],
	run: (item: T) => Promise<R>
): Promise<R[]> =>
	items.reduce<Promise<R[]>>(
		async (done, item) => [...(await done), await run(item)],
		Promise.resolve([])
	);
