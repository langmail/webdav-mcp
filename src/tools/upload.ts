// What save_file and replace_file share: the body of the PUT, from text the
// agent wrote or a file on this computer.

import { createReadStream } from "node:fs";
import { access, constants, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { localPath, refuseHiddenTarget } from "../local.js";

/** The refusal when a call passes both text and localFile, or neither. */
export const NOT_ONE_SOURCE =
	"Pass exactly one of text (content you wrote) or localFile (a file on this computer). Nothing was saved.";

/** What the PUT sends: a body (a fresh stream per redirect) and its headers. */
export async function sourceOf(args: {
	localFile?: string | undefined;
	text?: string | undefined;
}): Promise<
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
