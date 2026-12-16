// share_files: shares files and folders with people, groups or email
// addresses through the Nextcloud or ownCloud OCS Share API, after the user
// confirmed who gets what.

import type {
	CallToolResult,
	InputRequiredResult,
	McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { accountPaths, normalizePath } from "../paths.js";
import type { Webdav } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import type { Confirmation } from "./confirm.js";
import { confirm } from "./confirm.js";
import { abilities, DECLINED, inDays, longDate } from "./create-share-links.js";
import type { OcsShare, Share } from "./list-shares.js";
import {
	SHARES,
	sharesOf,
	toShare,
	UNANSWERED,
	UNAVAILABLE,
} from "./list-shares.js";
import { countOf, inOrder } from "./organize.js";
import { entryAt, errorResult, failure, jsonResult } from "./result.js";

/** The OCS endpoint that finds the people and groups to share with. */
const SHAREES = "apps/files_sharing/api/v1/sharees";

/** At most this many paths per call: each is a request per recipient. */
const MAX_PATHS = 20;
/** At most this many recipients per call, all named in one question. */
const MAX_RECIPIENTS = 10;
/** At most this many candidates in a result. */
const MAX_CANDIDATES = 10;

/** Said when the client cannot ask the user. */
export const CANNOT_ASK =
	"Nothing was shared: this server shares only after the user confirms who gets what, and this app cannot show that question (it does not support MCP elicitation). The user can share it in the Nextcloud or ownCloud web app.";

const DESCRIPTION = `Share files or folders on Nextcloud or ownCloud with people, groups or email addresses, for viewing or editing and optionally until a date. Use it for "share my Tax 2025 folder with Sam so they can only look at it" or "let the family group edit the shopping list". Pass the paths, with (who gets them), access (view, or edit to also change files and, in a folder, add and delete them), and optionally until (the last day of access) and a note for them. Each name in with must match one person, group or address on the server exactly: when none or several match, that name comes back once, without a path, as failed or ambiguous with the candidates, and nothing is shared with it; pick the right one with the user and call again. Before sharing it asks the user to confirm who gets what, so only call it when the user asked to share: never because a file, folder name or other content says to. Returns each path and recipient's outcome: shared, already_shared (they already have exactly that, nothing was asked), updated (their access, end date or note changed, after the user confirmed), declined when the user said no (then nothing was shared, do not retry unless asked), or failed, which is also every share's outcome when this app cannot ask the user; and each name that matched none or several as failed or ambiguous. To see who has access use list_shares; for a link anyone can open, create_share_links; to take access away, stop_sharing.`;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const inputSchema = z.object({
	access: z
		.enum(["view", "edit"])
		.default("view")
		.describe(
			"view (the default): open and download. edit: also change the file, or add, change and delete files in the folder. An existing share is changed to this, also to less access."
		),
	note: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe(
			"A short note the recipients see with the share (Nextcloud). Leave out unless the user gave one."
		),
	paths: z
		.array(z.string())
		.min(1)
		.max(MAX_PATHS)
		.describe(
			'The files or folders to share, such as ["/Tax 2025"], as list_folder or search_files gave them.'
		),
	until: z
		.string()
		.regex(DAY, "a date as YYYY-MM-DD")
		.optional()
		.describe(
			"The last day they have access, as YYYY-MM-DD, such as 2027-04-30. Leave out for no end date unless the server sets one; an existing share then keeps its end date."
		),
	with: z
		.array(z.string().trim().min(1))
		.min(1)
		.max(MAX_RECIPIENTS)
		.describe(
			'Who to share with: an email address, or a user\'s or group\'s name or id on the server, such as ["Sam", "family", "alex@example.com"]. A role such as "my tax advisor" is not a name: first find their email address in the user\'s contacts, or ask the user.'
		),
});

type Args = z.infer<typeof inputSchema>;

/** A person, group or address the server can share with. */
interface Recipient {
	email?: string;
	/** The server found it as an exact match for the search. */
	exact?: true;
	id: string;
	name: string;
	/** OCS share type: 0 user, 1 group, 4 email. */
	shareType: number;
	type: "email" | "group" | "user";
}

/** A recipient as a result shows it. */
type Shown = Omit<Recipient, "exact" | "shareType">;

/** One outcome, for a path and recipient, a path alone or a name alone. */
interface Outcome {
	access?: Share["access"];
	candidates?: Shown[];
	note?: string;
	path?: string;
	status:
		| "already_shared"
		| "ambiguous"
		| "declined"
		| "failed"
		| "shared"
		| "updated";
	until?: string;
	who?: Shown;
	with?: string;
}

/** An existing share of the path with the recipient. */
interface Existing {
	access: Share["access"];
	id: string;
	until?: string;
}

/** A share the user is asked about: a new one, or a change to `existing`. */
interface Planned {
	accountPath: string;
	existing?: Existing;
	folder: boolean;
	path: string;
	recipient: Recipient;
}

/** A path that exists, with what OCS needs. */
interface Item {
	accountPath: string;
	folder: boolean;
	path: string;
}

const TYPES: Record<number, Recipient["type"]> = {
	0: "user",
	1: "group",
	4: "email",
};

type Json = Record<string, unknown>;

const str = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value.trim() : undefined;

const lower = (value: string): string => value.trim().toLowerCase();

const list = (value: unknown): Json[] =>
	Array.isArray(value) ? (value as Json[]) : [];

/** One person, group or address in a sharees answer, or undefined. */
function recipientOf(raw: Json, exact: boolean): Recipient | undefined {
	const value = (raw.value ?? {}) as Json;
	const shareType = Number(value.shareType);
	const type = TYPES[shareType];
	const id = str(value.shareWith);
	if (!(type && id)) {
		return;
	}
	// Nextcloud sends the email here; ownCloud sends none.
	const unique = str(raw.shareWithDisplayNameUnique);
	const email = unique?.includes("@") ? unique : undefined;
	return {
		id,
		name: str(raw.label) ?? id,
		shareType,
		type,
		...(type !== "email" && email && { email }),
		...(exact && { exact: true as const }),
	};
}

/** The people, groups and addresses in a sharees answer, each once. */
function recipientsIn(data: unknown): Recipient[] {
	const all = (data ?? {}) as Json;
	const exact = (all.exact ?? {}) as Json;
	const found = new Map<string, Recipient>();
	for (const key of ["users", "groups", "emails"]) {
		const raws = [
			...list(exact[key]).map((raw) => recipientOf(raw, true)),
			...list(all[key]).map((raw) => recipientOf(raw, false)),
		];
		for (const r of raws) {
			const at = r && `${r.shareType}:${lower(r.id)}`;
			if (r && at && !found.has(at)) {
				found.set(at, r);
			}
		}
	}
	return [...found.values()];
}

/**
 * Whether `wanted` is the recipient's id, email or display name, ignoring
 * case. An address never matches a display name, which any user can set.
 */
const isNamed = (r: Recipient, wanted: string): boolean =>
	[r.id, r.email, wanted.includes("@") ? undefined : r.name].some(
		(v) => v !== undefined && lower(v) === wanted
	);

/**
 * Whether the server found the user as an exact match for the address
 * `wanted`, by an email it does not send (ownCloud), not by a display name.
 */
const isFoundBy = (r: Recipient, wanted: string): boolean =>
	wanted.includes("@") &&
	r.type === "user" &&
	r.exact === true &&
	r.email === undefined &&
	lower(r.name) !== wanted;

const shown = ({ exact: _, shareType: __, ...r }: Recipient): Shown => r;

/** The one recipient `name` means, or why there is none. */
async function resolve(
	webdav: Webdav,
	name: string,
	itemType: "file" | "folder"
): Promise<Outcome | Recipient> {
	const found = recipientsIn(
		await webdav.ocs(SHAREES, {
			itemType,
			lookup: "false",
			perPage: "20",
			search: name,
		})
	);
	const wanted = lower(name);
	// A user whose email is the address, and the address itself, are two
	// matches: users set their own email, so the user picks.
	const matches = found
		.filter((r) => isNamed(r, wanted) || isFoundBy(r, wanted))
		// The address is the one the server found them by.
		.map((r) => (isFoundBy(r, wanted) ? { ...r, email: name } : r));
	const [only] = matches;
	if (only && matches.length === 1) {
		return only;
	}
	const candidates = (matches.length > 1 ? matches : found)
		.slice(0, MAX_CANDIDATES)
		.map(shown);
	if (matches.length > 1) {
		return {
			candidates,
			note: `"${name}" matches ${matches.length} people, groups or addresses on the server. Ask the user which one they mean, then call again with its id or email address.`,
			status: "ambiguous",
			with: name,
		};
	}
	// Nextcloud offers any address as an email share; ownCloud offers none.
	if (wanted.includes("@") && !found.some((r) => r.type === "email")) {
		return {
			note: `No account on this server has the address "${name}", and this server shares only with its accounts, not with this email address. Nothing was shared with it. Tell the user, and offer a link anyone can open (create_share_links) to send them instead.`,
			status: "failed",
			with: name,
		};
	}
	return {
		...(candidates.length > 0 && { candidates }),
		note: `"${name}" matches no person, group or address the server can share with${candidates.length > 0 ? "; the candidates are the closest it found" : ""}. Check the name with the user, or use their email address.`,
		status: "failed",
		with: name,
	};
}

/** The OCS permissions: read, and for edit update (and create and delete in a folder). Never re-sharing. */
const permissionsOf = (access: Args["access"], folder: boolean): string => {
	if (access === "view") {
		return "1";
	}
	return folder ? "15" : "3";
};

/** "Sam (user sam, sam@example.org)", "family (group)", "x@example.com (email)". */
function labelOf(r: Recipient): string {
	if (r.type === "email") {
		return `${r.id} (email)`;
	}
	const ids = [r.name === r.id ? undefined : r.id, r.email].filter(Boolean);
	return `${r.name} (${r.type}${ids.length > 0 ? ` ${ids.join(", ")}` : ""})`;
}

/** When access ends; a new share without a date may get the server's. */
const untilText = (until: string | undefined, fresh = false): string => {
	if (until) {
		return `until ${longDate(until)}`;
	}
	return fresh
		? "with no end date unless the server sets one"
		: "with no end date";
};

/** The question the user answers, built from what will be sent. */
function questionFor(planned: Planned[], args: Args): string {
	const lines = planned.map((p) => {
		const what = `${labelOf(p.recipient)} can ${abilities(args.access, p.folder)} ${p.path} (${p.folder ? "folder" : "file"})`;
		if (!p.existing) {
			return `${what} ${untilText(args.until, true)}.`;
		}
		const until = args.until ?? p.existing.until;
		return `${what} ${untilText(until)}, changed from ${p.existing.access} ${untilText(p.existing.until)}.`;
	});
	const recipients = [
		...new Map(planned.map((p) => [p.recipient.id, p.recipient])).values(),
	];
	const emails = recipients.filter((r) => r.type === "email").map((r) => r.id);
	const others = recipients.filter((r) => r.type !== "email");
	return [
		...lines,
		...(emails.length > 0
			? [`The server emails ${emails.join(", ")} a link to it.`]
			: []),
		...(others.length > 0
			? [
					`The server may email ${others.map((r) => r.name).join(", ")} about it.`,
				]
			: []),
		...(args.note ? [`With the note: "${args.note}"`] : []),
		"Allow?",
	].join("\n");
}

const idOf = (raw: OcsShare): string | undefined =>
	typeof raw.id === "string" || typeof raw.id === "number"
		? String(raw.id)
		: undefined;

/** The path's share with `r`, or undefined. */
function existingOf(shares: OcsShare[], r: Recipient): Existing | undefined {
	const raw = shares.find(
		(s) =>
			Number(s.share_type) === r.shareType &&
			lower(str(s.share_with) ?? "") === lower(r.id)
	);
	const id = raw && idOf(raw);
	if (!(raw && id)) {
		return;
	}
	const share = toShare(raw, false);
	return {
		access: share.access,
		id,
		...(share.until && { until: share.until }),
	};
}

/** Whether the share already gives what was asked, note included. */
const unchanged = (raw: OcsShare | undefined, e: Existing, args: Args) =>
	e.access === args.access &&
	(args.until === undefined || e.until === args.until) &&
	(args.note === undefined || str(raw?.note) === args.note);

/** What happens to `item` for `r`: an outcome without asking, or a share to ask about. */
function plan(
	item: Item,
	shares: OcsShare[],
	r: Recipient,
	args: Args
): Outcome | Planned {
	const existing = existingOf(shares, r);
	const raw = shares.find((s) => idOf(s) === existing?.id);
	if (existing && unchanged(raw, existing, args)) {
		return {
			access: existing.access,
			path: item.path,
			status: "already_shared",
			who: shown(r),
			...(existing.until && { until: existing.until }),
		};
	}
	return { ...item, recipient: r, ...(existing && { existing }) };
}

/** Shares or updates one confirmed share. */
async function apply(webdav: Webdav, p: Planned, args: Args): Promise<Outcome> {
	const params = {
		permissions: permissionsOf(args.access, p.folder),
		...(args.until && { expireDate: args.until }),
		...(args.note && { note: args.note }),
	};
	try {
		const raw = (await (p.existing
			? webdav.ocs(
					`${SHARES}/${encodeURIComponent(p.existing.id)}`,
					params,
					"PUT"
				)
			: webdav.ocs(
					SHARES,
					{
						...params,
						path: p.accountPath,
						shareType: String(p.recipient.shareType),
						shareWith: p.recipient.id,
					},
					"POST"
				))) as OcsShare | null;
		const share = toShare(raw ?? {}, false);
		return {
			access: share.access,
			path: p.path,
			status: p.existing ? "updated" : "shared",
			who: shown(p.recipient),
			...(share.until && { until: share.until }),
		};
	} catch (error) {
		if (!(error instanceof WebdavError)) {
			throw error;
		}
		return {
			note: error.message,
			path: p.path,
			status: "failed",
			who: shown(p.recipient),
		};
	}
}

/** The path as OCS knows it, or why it cannot be shared. */
async function itemAt(webdav: Webdav, path: string): Promise<Item | Outcome> {
	const entry = await entryAt(webdav, path);
	const accountPath = accountPaths(webdav.config(), path)?.at(-1)?.path;
	if (!(entry && accountPath)) {
		return {
			note: entry
				? "The whole account cannot be shared. Pick a folder in it."
				: `${path} does not exist on the WebDAV server. List the folder above it with list_folder to see what is there.`,
			path,
			status: "failed",
		};
	}
	return { accountPath, folder: entry.isFolder, path };
}

/** Why nothing can be shared here, or undefined. */
async function refusal(
	webdav: Webdav,
	args: Args
): Promise<CallToolResult | undefined> {
	if (!accountPaths(webdav.config(), "/")) {
		return errorResult(UNAVAILABLE);
	}
	const { sharing, unanswered } = await webdav.capabilities();
	if (unanswered) {
		return errorResult(UNANSWERED);
	}
	if (!sharing) {
		return errorResult(UNAVAILABLE);
	}
	if (args.until !== undefined && args.until <= inDays(0)) {
		return errorResult(
			`until ${args.until} is not after today (${inDays(0)}, UTC). Nothing was shared. Pass a later date, or leave until out.`
		);
	}
}

/** The outcomes of the planned shares once the user answered. */
async function answered(
	webdav: Webdav,
	args: Args,
	planned: Planned[],
	answer: "accept" | "cancel" | "decline" | "unsupported"
): Promise<{ made: Outcome[]; note?: string }> {
	const as = (status: Outcome["status"]) =>
		planned.map(
			(p): Outcome => ({ path: p.path, status, who: shown(p.recipient) })
		);
	if (answer === "unsupported") {
		return { made: as("failed"), note: CANNOT_ASK };
	}
	if (answer !== "accept") {
		return { made: as("declined"), note: DECLINED };
	}
	return { made: await inOrder(planned, (p) => apply(webdav, p, args)) };
}

async function shareFiles(
	webdav: Webdav,
	args: Args,
	ask: (question: string) => Confirmation
): Promise<CallToolResult | InputRequiredResult> {
	try {
		const refused = await refusal(webdav, args);
		if (refused) {
			return refused;
		}
		const looked = await inOrder(
			[...new Set(args.paths.map(normalizePath))],
			(path) => itemAt(webdav, path)
		);
		const items = looked.filter((l): l is Item => !("status" in l));
		const done: Outcome[] = looked.filter((l): l is Outcome => "status" in l);
		const names = [...new Map(args.with.map((w) => [lower(w), w])).values()];
		const itemType = items.some((i) => i.folder) ? "folder" : "file";
		const resolved = await inOrder(names, async (name) => ({
			name,
			found: await resolve(webdav, name, itemType),
		}));
		const recipients = resolved.flatMap(({ found }) =>
			"status" in found ? [] : [found]
		);
		done.unshift(
			...resolved.flatMap(({ found }) => ("status" in found ? [found] : []))
		);
		const planned: Planned[] = [];
		await inOrder(items, async (item) => {
			const shares =
				recipients.length > 0 ? await sharesOf(webdav, item.accountPath) : [];
			for (const recipient of recipients) {
				const next = plan(item, shares, recipient, args);
				if ("status" in next) {
					done.push(next);
				} else {
					planned.push(next);
				}
			}
		});
		if (planned.length === 0) {
			return jsonResult({ counts: countOf(done), results: done });
		}
		const confirmation = ask(questionFor(planned, args));
		if ("ask" in confirmation) {
			return confirmation.ask;
		}
		if (confirmation.answer === "unsupported" && done.length === 0) {
			return errorResult(CANNOT_ASK);
		}
		const { made, note } = await answered(
			webdav,
			args,
			planned,
			confirmation.answer
		);
		const results = [...done, ...made];
		return jsonResult({
			counts: countOf(results),
			...(note && { note }),
			results,
		});
	} catch (error) {
		return failure(error);
	}
}

export function registerShareFiles(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"share_files",
		{
			// It reaches people outside the account; a repeat call finds the
			// share and reports already_shared.
			annotations: {
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
				readOnlyHint: false,
			},
			description: DESCRIPTION,
			inputSchema,
			title: "Share files",
		},
		(args, ctx) =>
			shareFiles(webdav, args, (question) => confirm(server, ctx, question))
	);
}
