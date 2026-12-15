// stop_sharing: stops sharing a file or folder with people, groups or email
// addresses, or turns off its links, through the Nextcloud or ownCloud OCS
// Share API.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { accountPaths, fromAccountPath, normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import type { OcsShare, Share } from "./list-shares.js";
import {
	ABOVE_ROOT,
	SHARES,
	sharesOf,
	toShare,
	UNANSWERED,
	UNAVAILABLE,
} from "./list-shares.js";
import { countOf, inOrder, MAX_BATCH } from "./organize.js";
import {
	DESTROYS,
	entryAt,
	errorResult,
	failure,
	jsonResult,
	NAMES_ARE_DATA,
} from "./result.js";

/** Said whenever a link was turned off. */
export const LINK_GONE =
	"A link that was turned off is gone for good: its address no longer opens anything, and sharing again makes a new address that has to be sent out again.";

const DESCRIPTION = `Stop sharing a file or folder on Nextcloud or ownCloud: take away access from people, groups or email addresses, or turn off its public links. Use it for "stop sharing Contracts with Sam", "turn off the link to the budget" or "unshare this". Pass the path and, in with, who to remove as list_shares names them (a name or id), a link's url, or "link" for every link on that path; leave with out to stop every share of that path. Returns each entry's outcome (stopped, not_shared or failed) with the shares it stopped, so calling it again is safe. It stops only shares of that path itself: when the access comes from a folder above it (list_shares' via), it changes nothing and names that folder, since stopping there cuts access to everything in it; ask the user first. It also says when someone keeps access through such a folder after a stop. ${LINK_GONE} To see who can open something, use list_shares; to make a link, create_share_links; to share with people, share_files. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	path: z
		.string()
		.describe(
			'The shared file or folder, such as "/Contracts" or "Contracts/2026.pdf", as list_shares or list_folder gave it.'
		),
	with: z
		.array(z.string().trim().min(1))
		.min(1)
		.max(MAX_BATCH)
		.optional()
		.describe(
			'Who to stop sharing with, as list_shares names them: a person\'s or group\'s name or id, an email address, a link\'s url or label, or "link" for every link. Such as ["Sam Example", "link"]. Leave out to stop every share of the path.'
		),
});

/** A share of the path or of a folder above it, with what OCS needs. */
interface Found {
	id: string | undefined;
	share: Share;
	/** The folder above that carries the share, for an inherited one. */
	via?: string;
}

/** One entry's outcome. */
interface Stop {
	note?: string;
	/** The shares it stopped, or that failed. */
	shares?: Share[];
	status: "failed" | "not_shared" | "stopped";
	via?: string;
	with?: string;
}

const lower = (value: string): string => value.trim().toLowerCase();

const TRAILING_SLASHES = /\/+$/u;

/** "https://x/s/abc" and "https://x/s/abc/" are the same link. */
const sameUrl = (a: string, b: string): boolean =>
	a.replace(TRAILING_SLASHES, "") === b.trim().replace(TRAILING_SLASHES, "");

/** Whether `value` (a `with` entry) names `share`. */
function names(share: Share, value: string): boolean {
	const wanted = lower(value);
	if (wanted === "link") {
		return share.who.type === "link";
	}
	if (share.url && sameUrl(share.url, value)) {
		return true;
	}
	return (
		lower(share.who.name) === wanted ||
		(share.who.id !== undefined && lower(share.who.id) === wanted)
	);
}

const idOf = (raw: OcsShare): string | undefined =>
	typeof raw.id === "string" || typeof raw.id === "number"
		? String(raw.id)
		: undefined;

/** Why one share was not stopped, and whether the server forbade it. */
interface Refusal {
	forbidden: boolean;
	text: string;
}

/**
 * Removes `found` one after the other; stopped when all went, failed with
 * the server's words otherwise. `removed` holds the ids this call already
 * removed, so a share two entries name is removed once.
 */
async function remove(
	webdav: Webdav,
	found: Found[],
	removed: Set<string>
): Promise<Stop> {
	const outcomes = await inOrder(
		found,
		async ({ id, share }): Promise<Refusal | undefined> => {
			if (id === undefined) {
				return {
					forbidden: false,
					text: `${share.who.name}: the server gave this share no id.`,
				};
			}
			if (removed.has(id)) {
				return;
			}
			try {
				await webdav.ocs(`${SHARES}/${encodeURIComponent(id)}`, {}, "DELETE");
				removed.add(id);
			} catch (error) {
				if (!(error instanceof WebdavError)) {
					throw error;
				}
				return {
					forbidden: error.status === 403,
					text: `${share.who.name}: ${error.message}`,
				};
			}
		}
	);
	const failed = outcomes.filter((o) => o !== undefined);
	const shares = found.map((f) => f.share);
	if (failed.length === 0) {
		return { shares, status: "stopped" };
	}
	const forbidden = failed.some((f) => f.forbidden)
		? " A share someone else made can be stopped only by them."
		: "";
	return {
		note: `The server did not stop ${failed.length === found.length ? "it" : "all of it"}. ${failed.map((f) => f.text).join(" ")}${forbidden}`,
		shares,
		status: "failed",
	};
}

/** Access to `path` that stays through the share of the folder `via`. */
function remainsNote(path: string, via: string): string {
	if (via === ABOVE_ROOT) {
		return `Access to ${path} through a share of a folder above the folder this server can see remains; the user can stop it in the server's web interface.`;
	}
	return `Access to ${path} through the share of the folder ${via} above it remains. Stopping that would take away access to everything in ${via}: ask the user first.`;
}

/** The refusal for access that comes from the folder `via` above the path. */
function inheritedNote(path: string, via: string): string {
	if (via === ABOVE_ROOT) {
		return `This access to ${path} comes from a share of a folder above the folder this server can see, so it cannot be stopped here. Nothing was changed. The user can stop it in the server's web interface.`;
	}
	return `This access to ${path} comes from the share of the folder ${via} above it, not from ${path} itself. Nothing was changed. Stopping it would take away access to everything in ${via}: ask the user, then call stop_sharing with path ${via}.`;
}

/** The outcome of one `with` entry. */
async function stopOne(
	webdav: Webdav,
	path: string,
	value: string,
	own: Found[],
	inherited: Found[],
	removed: Set<string>
): Promise<Stop> {
	const mine = own.filter((f) => names(f.share, value));
	const above = inherited.find((f) => names(f.share, value));
	if (mine.length > 0) {
		const stop = await remove(webdav, mine, removed);
		if (stop.status !== "stopped" || !above?.via) {
			return { with: value, ...stop };
		}
		return {
			with: value,
			...stop,
			note: remainsNote(path, above.via),
			via: above.via,
		};
	}
	if (above?.via) {
		return {
			note: inheritedNote(path, above.via),
			shares: [above.share],
			status: "failed",
			via: above.via,
			with: value,
		};
	}
	return {
		note: `${path} is not shared with ${value}. list_shares names who it is shared with.`,
		status: "not_shared",
		with: value,
	};
}

export async function stopSharing(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const config = webdav.config();
		const path = normalizePath(args.path);
		const chain = accountPaths(config, path);
		if (!chain) {
			return errorResult(UNAVAILABLE);
		}
		const { sharing, unanswered } = await webdav.capabilities();
		if (unanswered) {
			return errorResult(UNANSWERED);
		}
		if (!sharing) {
			return errorResult(UNAVAILABLE);
		}
		if (!(await entryAt(webdav, path))) {
			return errorResult(
				`${path} does not exist on the WebDAV server. Nothing was changed. List the folder above it with list_folder to see what is there.`
			);
		}
		const lists = await Promise.all(
			chain.map(async (item, i) => {
				const isItem = i === chain.length - 1;
				const via = item.aboveRoot
					? ABOVE_ROOT
					: fromAccountPath(config, item.path);
				return (await sharesOf(webdav, item.path)).map(
					(raw): Found => ({
						id: idOf(raw),
						share: toShare(raw, item.aboveRoot),
						...(!isItem && via && { via }),
					})
				);
			})
		);
		const own = lists.at(-1) ?? [];
		const inherited = lists.slice(0, -1).flat();
		const removed = new Set<string>();
		const vias = [...new Set(inherited.flatMap((f) => f.via ?? []))];
		let results: Stop[];
		if (args.with) {
			results = await inOrder(args.with, (value) =>
				stopOne(webdav, path, value, own, inherited, removed)
			);
		} else if (own.length > 0) {
			results = await inOrder(own, (found) => remove(webdav, [found], removed));
		} else {
			return jsonResult({
				counts: {},
				note: vias.length
					? `${path} itself is not shared, so nothing was changed. Its access comes from folders above it: ${vias.map((via) => inheritedNote(path, via)).join(" ")}`
					: `${path} is not shared with anyone. Nothing was changed.`,
				path,
				results: [],
			});
		}
		const linkGone = results.some(
			(r) =>
				r.status === "stopped" && r.shares?.some((s) => s.who.type === "link")
		);
		// Without `with`, every share of the path went, and what comes from
		// folders above stays.
		const notes = [
			...(linkGone ? [LINK_GONE] : []),
			...(args.with ? [] : vias.map((via) => remainsNote(path, via))),
		];
		return jsonResult({
			counts: countOf(results),
			...(notes.length > 0 && { note: notes.join(" ") }),
			path,
			results,
		});
	} catch (error) {
		return failure(error);
	}
}

export function registerStopSharing(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"stop_sharing",
		{
			// A repeat call finds the share gone and reports not_shared.
			annotations: { ...DESTROYS, idempotentHint: true },
			description: DESCRIPTION,
			inputSchema,
			title: "Stop sharing",
		},
		(args) => stopSharing(webdav, args)
	);
}
