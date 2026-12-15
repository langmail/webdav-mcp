// list_shares: who can open a file or folder through the server's sharing,
// read from the Nextcloud or ownCloud OCS Share API.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WebdavConfig } from "../config.js";
import { accountPaths, fromAccountPath, normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import {
	entryAt,
	errorResult,
	failure,
	jsonResult,
	NAMES_ARE_DATA,
	READ_ONLY,
} from "./result.js";

/** The OCS Share API endpoint. */
export const SHARES = "apps/files_sharing/api/v1/shares";

/** Shown for access through a folder outside this server's folder. */
export const ABOVE_ROOT = "through a folder above this server's folder";

const LIMIT =
	"It lists the shares the user made and those others made of the user's files; when someone else shared a file or folder with the user, that person's other shares of it are not visible.";

/** Shares per page in a listing without a path. */
export const PAGE_SIZE = 200;

const DESCRIPTION = `List who can open the user's files through the server's sharing (Nextcloud and ownCloud): the people, groups, email addresses and public links. Use it for "who can see my Contracts folder?" or "what have I shared?". With a path, it returns that file's or folder's shares and those of every folder above it, whose access reaches it too: each share's who (type user, group, email or link, a name and, except for links, an id), access (view, edit, or upload for a link that can add files but not open them), until (the date it expires, when set), a link's url and has_password, and via (the folder above that gives the access, or "${ABOVE_ROOT}"). Without a path, it lists everything shared in the folder this server can see, each share with the path it is on, or with via when it comes from above this server's folder, at most ${PAGE_SIZE} at a time; when more remain, the result gives next_offset. ${LIMIT} When the server is not Nextcloud or ownCloud, or its sharing is turned off, it says sharing is not available. To make a link, use create_share_links; to share with people, share_files; to stop a share, stop_sharing. ${NAMES_ARE_DATA}`;

const inputSchema = z.object({
	offset: z
		.number()
		.int()
		.min(0)
		.default(0)
		.describe(
			"Without a path only: skip this many shares, the next_offset a previous result gave. Leave out to start at the first."
		),
	path: z
		.string()
		.optional()
		.describe(
			'The file or folder to check, such as "/Contracts" or "Contracts/2026.pdf". Leave out to list everything shared in the folder this server can see.'
		),
});

/** A share as the OCS Share API returns it (the fields used here). */
export interface OcsShare {
	expiration?: unknown;
	id?: unknown;
	label?: unknown;
	/** ownCloud's name for a link's label. */
	name?: unknown;
	note?: unknown;
	password?: unknown;
	path?: unknown;
	permissions?: unknown;
	share_type?: unknown;
	share_with?: unknown;
	share_with_displayname?: unknown;
	url?: unknown;
}

/** A share as list_shares returns it. */
export interface Share {
	access: "edit" | "upload" | "view";
	has_password?: boolean;
	/** The shared item, in a listing without a path. */
	path?: string;
	until?: string;
	url?: string;
	via?: string;
	who: {
		id?: string;
		name: string;
		type: "email" | "group" | "link" | "user";
	};
}

const str = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value.trim() : undefined;

const LINK = 3;
const EMAIL = 4;
/** The OCS share types of a person: a user, or one on another server. */
const USERS = new Set([0, 6]);
const DATE = /^\d{4}-\d{2}-\d{2}/u;

/**
 * What OCS permissions (a bit field: 1 read, 2 update, 4 create, 8 delete,
 * 16 share) let the share do: view with read alone, edit with read and any
 * of 2, 4 and 8, and upload without read (a link that only takes files).
 */
function accessOf(permissions: unknown): Share["access"] {
	const bits = Number(permissions);
	if (bits % 2 === 0) {
		return "upload";
	}
	return Math.floor(bits / 2) % 8 > 0 ? "edit" : "view";
}

/**
 * The share as list_shares returns it. `aboveRoot` leaves out a link's url
 * and label, which belong to a folder outside this server's folder. Never
 * returns a password or its hash, which Nextcloud and ownCloud put in a
 * link's `password` and `share_with`.
 */
export function toShare(raw: OcsShare, aboveRoot: boolean): Share {
	const type = Number(raw.share_type);
	const expiration = str(raw.expiration)?.match(DATE)?.[0];
	const share: Share = {
		access: accessOf(raw.permissions),
		who: { name: "", type: "group" },
		...(expiration && { until: expiration }),
	};
	if (type === LINK) {
		share.who = {
			name:
				(!aboveRoot && (str(raw.label) ?? str(raw.name))) ||
				"Anyone with the link",
			type: "link",
		};
		share.has_password = Boolean(str(raw.password) ?? str(raw.share_with));
		const url = str(raw.url);
		if (url && !aboveRoot) {
			share.url = url;
		}
		return share;
	}
	const id = str(raw.share_with) ?? "";
	const name = str(raw.share_with_displayname) ?? id;
	if (type === EMAIL) {
		share.who = { id, name, type: "email" };
		share.has_password = Boolean(str(raw.password));
	} else {
		// Groups, and the shares with several people that are not a group:
		// Nextcloud's teams and Talk conversations.
		share.who = { id, name, type: USERS.has(type) ? "user" : "group" };
	}
	return share;
}

const sharesIn = (data: unknown): OcsShare[] =>
	Array.isArray(data) ? (data as OcsShare[]) : [];

/** The shares of one account path. */
export const sharesOf = async (webdav: Webdav, accountPath: string) =>
	sharesIn(await webdav.ocs(SHARES, { path: accountPath, reshares: "true" }));

export const UNAVAILABLE =
	"Sharing is not available here: this WebDAV server is not Nextcloud or ownCloud, or its sharing is turned off, so this server cannot tell who the user's files are shared with. Nothing was changed.";

export const UNANSWERED =
	"Could not ask the server whether it shares files: its capabilities did not answer. Nothing was changed. Try again; if it keeps failing, list_folder shows whether the server is reachable and the login works.";

/**
 * The shares of every account path in `paths` (from accountPaths, top
 * first), each with the `via` of its folder, except the last one's when it
 * is the item asked about (`own`).
 */
async function inherited(
	webdav: Webdav,
	config: WebdavConfig,
	paths: { aboveRoot: boolean; path: string }[],
	own: boolean
): Promise<Share[]> {
	const lists = await Promise.all(
		paths.map(async (item, i) => {
			const isItem = own && i === paths.length - 1;
			const via = item.aboveRoot
				? ABOVE_ROOT
				: fromAccountPath(config, item.path);
			return (await sharesOf(webdav, item.path)).map((raw) => {
				const share = toShare(raw, item.aboveRoot);
				return isItem || !via ? share : { ...share, via };
			});
		})
	);
	return lists.flat();
}

export async function listShares(
	webdav: Webdav,
	args: z.infer<typeof inputSchema>
): Promise<CallToolResult> {
	try {
		const config = webdav.config();
		const path = args.path === undefined ? undefined : normalizePath(args.path);
		const chain = accountPaths(config, path ?? "/");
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
		if (path !== undefined) {
			// One request per folder above it follows, so only for what exists.
			if (!(await entryAt(webdav, path))) {
				return errorResult(
					`${path} does not exist on the WebDAV server. List the folder above it with list_folder to see what is there.`
				);
			}
			const shares = await inherited(webdav, config, chain, true);
			return jsonResult({
				path,
				shares,
				...(shares.length === 0 && {
					note: `Nobody else can open ${path} through a share. ${LIMIT}`,
				}),
			});
		}
		// Everything the account shares, kept when it is inside the root, and
		// the shares of the folders above the root, which reach all of it.
		const [all, above] = await Promise.all([
			webdav.ocs(SHARES, { reshares: "true" }).then(sharesIn),
			inherited(
				webdav,
				config,
				chain.filter((item) => item.aboveRoot),
				false
			),
		]);
		const inside = all.flatMap((raw) => {
			const accountPath = str(raw.path);
			const itemPath = accountPath && fromAccountPath(config, accountPath);
			return itemPath ? [{ path: itemPath, ...toShare(raw, false) }] : [];
		});
		const shares = [...above, ...inside];
		const page = shares.slice(args.offset, args.offset + PAGE_SIZE);
		const next = args.offset + page.length;
		return jsonResult({
			shares: page,
			total: shares.length,
			...(shares.length === 0 && {
				note: `Nothing in the folder this server can see is shared. ${LIMIT}`,
			}),
			...(next < shares.length && {
				next_offset: next,
				note: `Showing shares ${args.offset + 1}–${next} of ${shares.length}. To list the next ones, call list_shares again with offset ${next}.`,
			}),
			...(page.length === 0 &&
				shares.length > 0 && {
					note: `offset ${args.offset} is past the last of ${shares.length} shares. Leave offset out to start at the first.`,
				}),
		});
	} catch (error) {
		return failure(error);
	}
}

export function registerListShares(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"list_shares",
		{
			annotations: READ_ONLY,
			description: DESCRIPTION,
			inputSchema,
			title: "List shares",
		},
		(args) => listShares(webdav, args)
	);
}
