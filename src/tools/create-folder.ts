// create_folder: makes a folder, with any folders above it on its path that
// are missing. Safe to repeat.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { ADDS, entryAt, errorResult, failure, jsonResult } from "./result.js";

const DESCRIPTION = `Create a folder in the user's WebDAV files. Use it for "make a folder Projects/2027" or before save_file when the folder to save into does not exist yet. Missing folders on the way are created too: for "/Projects/2027/Plans" it creates Projects and 2027 if they are not there. Returns the folder's path and the list of folders it created; when the folder already exists it says so and creates nothing, so calling it again is safe. It never changes or removes anything. To see what is in a folder, use list_folder.`;

const inputSchema = z.object({
	path: z
		.string()
		.describe(
			'The folder to create, such as "/Projects/2027" or "Invoices/2026".'
		),
});

const notAFolder = (path: string): CallToolResult =>
	errorResult(
		`${path} is a file, not a folder, so no folder can be created there. Nothing more was created. Pick another name.`
	);

/** MKCOL `path`: "created", "exists" (a folder is there) or "missing-parent". */
async function makeFolder(
	webdav: Webdav,
	path: string
): Promise<"created" | "exists" | "file" | "missing-parent"> {
	try {
		await webdav.request("MKCOL", path, { folder: true });
		return "created";
	} catch (error) {
		if (!(error instanceof WebdavError)) {
			throw error;
		}
		if (error.status === 409) {
			return "missing-parent";
		}
		// 405: something is there already. Some servers answer a conflict on an
		// existing name with another status, so look.
		const there = await entryAt(webdav, path);
		if (!there) {
			throw error;
		}
		return there.isFolder ? "exists" : "file";
	}
}

/**
 * Makes the folders on `path` from its `depth`th segment down, one after the
 * other, adding each one made to `created`.
 */
async function createDown(
	webdav: Webdav,
	path: string,
	depth: number,
	created: string[]
): Promise<CallToolResult> {
	const segments = path.split("/").filter(Boolean);
	if (depth > segments.length) {
		return jsonResult({ created, path });
	}
	const step = `/${segments.slice(0, depth).join("/")}`;
	// Looked up first: some servers, such as rclone's, answer MKCOL on an
	// existing folder with success, which would list it as created.
	const there = await entryAt(webdav, step);
	let outcome: Awaited<ReturnType<typeof makeFolder>>;
	if (there) {
		outcome = there.isFolder ? "exists" : "file";
	} else {
		outcome = await makeFolder(webdav, step);
	}
	if (outcome === "file") {
		return created.length
			? errorResult(
					`${step} is a file, not a folder, so ${path} cannot be created. Created before that: ${created.join(", ")}.`
				)
			: notAFolder(step);
	}
	if (outcome === "missing-parent") {
		throw new WebdavError(
			`The WebDAV server would not create ${step} (409) although the folder above it exists.${created.length ? ` Created before that: ${created.join(", ")}.` : ""}`,
			409
		);
	}
	return await createDown(
		webdav,
		path,
		depth + 1,
		outcome === "created" ? [...created, step] : created
	);
}

export async function createFolder(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const path = normalizePath(args.path);
		const existing = await entryAt(webdav, path);
		if (existing) {
			return existing.isFolder
				? jsonResult({
						created: [],
						note: `${path} already exists. Nothing was created.`,
						path,
					})
				: notAFolder(path);
		}
		const first = await makeFolder(webdav, path);
		if (first === "created") {
			return jsonResult({ created: [path], path });
		}
		if (first === "file") {
			return notAFolder(path);
		}
		// "exists" here means another client made it just now.
		if (first === "exists") {
			return jsonResult({
				created: [],
				note: `${path} already exists. Nothing was created.`,
				path,
			});
		}
		// A folder above it is missing: make each one on the way down.
		return await createDown(webdav, path, 1, []);
	} catch (error) {
		return failure(error);
	}
}

export function registerCreateFolder(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"create_folder",
		{
			annotations: { ...ADDS, idempotentHint: true },
			description: DESCRIPTION,
			inputSchema,
			title: "Create folder",
		},
		(args) => createFolder(webdav, args)
	);
}
