// search_files: finds files, or folders, anywhere below a folder by words in
// their name, their kind and when they changed, sorted newest first by
// default. Uses the server's SEARCH where it offers one (Nextcloud does), so
// one request answers; elsewhere it walks the folders one level at a time,
// a few requests at once, up to a limit, and says where it stopped.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Kind } from "../kinds.js";
import { KINDS, kindPatterns } from "../kinds.js";
import { normalizePath } from "../paths.js";
import type { Entry, Webdav } from "../webdav.js";
import { escapeXml, WebdavError } from "../webdav.js";
import type { FileItem } from "./result.js";
import {
	errorResult,
	failure,
	jsonResult,
	NAMES_ARE_DATA,
	READ_ONLY,
	toItem,
} from "./result.js";

const MAX_LIMIT = 200;
/** The most PROPFIND requests one search walks before it stops. */
export const MAX_WALK_REQUESTS = 100;
/** PROPFIND requests a walk has open at once. */
const WALK_CONCURRENCY = 4;
/** The most unsearched folders a result names. */
const NOT_SEARCHED_SHOWN = 10;

const MIN_YEAR = 1970;
const MAX_YEAR = 2100;

const SORTS = ["newest", "oldest", "name"] as const;
type Sort = (typeof SORTS)[number];

const DESCRIPTION = `Find files anywhere below a folder of the user's WebDAV files by words in their name, their kind and when they were last modified. Use it for "find my 2025 invoices" (name invoice, year 2025), "where is the lease PDF?", "photos from last summer", and with no name and the default sort newest for "what did I save most recently?". Returns the matching files, newest first unless sort says otherwise, each with name, path, kind, size in bytes, modified time (UTC) and ETag, and with year whether the year was in its name, its modified time or both, at most limit of them with a note when more match. It returns folders only with kind "folder". It matches names and dates, never what is inside a file. On servers without a search function it looks through the folders one by one up to a limit, and the result says when it stopped early and which folders it did not reach: search again with one of them as folder. To see everything in one folder, use list_folder instead; for files the user deleted, list_deleted_files. ${NAMES_ARE_DATA}`;

const DATE = z
	.union([z.iso.date(), z.iso.datetime({ offset: true })])
	.describe(
		"A date such as 2025-01-01, or a time such as 2025-01-01T09:00:00Z."
	);

const inputSchema = z.object({
	folder: z
		.string()
		.default("/")
		.describe(
			'The folder to search in, subfolders included, such as "/Documents". "/" (the default) searches everything this server can see.'
		),
	kind: z
		.enum(KINDS)
		.optional()
		.describe(
			'Only this kind of file, from its extension and content type: document (Word, OpenDocument text, Pages), pdf, spreadsheet (Excel, CSV, Numbers), presentation, image, audio, video, archive (zip and the like) or text. "folder" finds folders instead of files. Leave out for files of every kind.'
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_LIMIT)
		.default(25)
		.describe(`The most files to return, 1–${MAX_LIMIT}.`),
	modified_after: DATE.optional().describe(
		'Only files last modified on or after this date or time, such as 2025-01-01, for a range such as "since March". A date alone means its start, in UTC. For a whole year, such as "from 2025", use year instead.'
	),
	modified_before: DATE.optional().describe(
		"Only files last modified before this date or time (not on it), such as 2026-01-01. A date alone means its start, in UTC."
	),
	name: z
		.string()
		.max(200)
		.optional()
		.describe(
			'Words from the file name, such as "invoice" or "lease contract". A file matches when its name holds every word, in any case and anywhere in the name ("invoice" also finds "Invoices_March.pdf"). Use the singular of a word, and put a year in year rather than here. Leave out to match every name.'
		),
	sort: z
		.enum(SORTS)
		.default("newest")
		.describe(
			"newest (the default) or oldest by modified time, or name (A to Z)."
		),
	year: z
		.number()
		.int()
		.min(MIN_YEAR)
		.max(MAX_YEAR)
		.optional()
		.describe(
			`A year, such as 2025, for "my 2025 invoices" or "photos from 2024": finds files that have it in their name as a number of its own ("Invoice 2025-06.pdf") or were last modified in it, in one search, and each match says which in year_in. Not together with modified_after or modified_before. ${MIN_YEAR}–${MAX_YEAR}.`
		),
});

type Args = z.infer<typeof inputSchema>;

/** The filters as the local check and the SEARCH query use them. */
interface Filter {
	after: number | undefined;
	before: number | undefined;
	kind: Kind | undefined;
	words: string[];
	/** Matches the year in the name, as a number of its own, or the modified time. */
	year: number | undefined;
}

/** Where a match holds the year it was searched for. */
type YearIn = "name" | "modified" | "name and modified";

const WHITESPACE = /\s+/u;

const fold = (value: string): string => value.normalize("NFC").toLowerCase();

const toTime = (value: string | undefined): number | undefined =>
	value === undefined
		? undefined
		: Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);

function filterOf(args: Args): Filter {
	return {
		after: toTime(args.modified_after),
		before: toTime(args.modified_before),
		kind: args.kind,
		words: fold(args.name ?? "")
			.split(WHITESPACE)
			.filter((w) => w !== ""),
		year: args.year,
	};
}

const startOfYear = (year: number): number => Date.UTC(year, 0, 1);

/** Where `item` holds `year`, or undefined when it does not. */
export function yearIn(item: FileItem, year: number): YearIn | undefined {
	const inName = new RegExp(`(?<!\\d)${year}(?!\\d)`, "u").test(item.name);
	const modified = item.modified ? Date.parse(item.modified) : Number.NaN;
	const inModified =
		modified >= startOfYear(year) && modified < startOfYear(year + 1);
	if (inName && inModified) {
		return "name and modified";
	}
	if (inName) {
		return "name";
	}
	return inModified ? "modified" : undefined;
}

function matches(item: FileItem, filter: Filter): boolean {
	if (filter.kind ? item.kind !== filter.kind : item.kind === "folder") {
		return false;
	}
	const name = fold(item.name);
	if (!filter.words.every((w) => name.includes(w))) {
		return false;
	}
	if (filter.year !== undefined && !yearIn(item, filter.year)) {
		return false;
	}
	if (filter.after === undefined && filter.before === undefined) {
		return true;
	}
	const modified = item.modified ? Date.parse(item.modified) : Number.NaN;
	return (
		!Number.isNaN(modified) &&
		(filter.after === undefined || modified >= filter.after) &&
		(filter.before === undefined || modified < filter.before)
	);
}

const modifiedOf = (item: FileItem): number =>
	item.modified ? Date.parse(item.modified) : Number.NEGATIVE_INFINITY;

const ORDER: Record<Sort, (a: FileItem, b: FileItem) => number> = {
	name: (a, b) =>
		a.name.localeCompare(b.name, undefined, { numeric: true }) ||
		a.path.localeCompare(b.path),
	newest: (a, b) =>
		modifiedOf(b) - modifiedOf(a) || a.path.localeCompare(b.path),
	oldest: (a, b) =>
		(modifiedOf(a) === Number.NEGATIVE_INFINITY ? 1 : 0) -
			(modifiedOf(b) === Number.NEGATIVE_INFINITY ? 1 : 0) ||
		modifiedOf(a) - modifiedOf(b) ||
		a.path.localeCompare(b.path),
};

// --- SEARCH -------------------------------------------------------------

const prop = (name: string): string => `<d:prop><d:${name}/></d:prop>`;
const like = (name: string, pattern: string): string =>
	`<d:like>${prop(name)}<d:literal>${escapeXml(pattern)}</d:literal></d:like>`;
const all = (op: "and" | "or", parts: string[]): string =>
	parts.length === 1
		? (parts[0] ?? "")
		: `<d:${op}>${parts.join("")}</d:${op}>`;
const MILLISECONDS = /\.\d{3}Z$/u;

/**
 * ISO 8601 in whole seconds, since Nextcloud ignores a date with
 * milliseconds: rounded down for gte and up for lt, so the server never
 * leaves out a file the local check keeps.
 */
const isoSeconds = (time: number, round: (n: number) => number): string =>
	new Date(round(time / 1000) * 1000).toISOString().replace(MILLISECONDS, "Z");

const date = (op: "gte" | "lt", time: number): string =>
	`<d:${op}>${prop("getlastmodified")}<d:literal>${isoSeconds(time, op === "gte" ? Math.floor : Math.ceil)}</d:literal></d:${op}>`;

/**
 * The basicsearch `where` for `filter`. It may find more than the filter
 * allows (a SQL LIKE treats _ and % as wildcards); the results are checked
 * again with matches().
 */
export function searchWhere(filter: Filter): string {
	const parts = [
		filter.kind === "folder"
			? "<d:is-collection/>"
			: "<d:not><d:is-collection/></d:not>",
		...filter.words.map((w) => like("displayname", `%${w}%`)),
	];
	if (filter.kind && filter.kind !== "folder") {
		const { contentTypes, extensions } = kindPatterns(filter.kind);
		parts.push(
			all("or", [
				...contentTypes.map((t) =>
					t.exact
						? `<d:eq>${prop("getcontenttype")}<d:literal>${escapeXml(t.value)}</d:literal></d:eq>`
						: like("getcontenttype", `${t.value}%`)
				),
				...extensions.map((ext) => like("displayname", `%.${ext}`)),
			])
		);
	}
	if (filter.after !== undefined) {
		parts.push(date("gte", filter.after));
	}
	if (filter.before !== undefined) {
		parts.push(date("lt", filter.before));
	}
	if (filter.year !== undefined) {
		parts.push(
			all("or", [
				like("displayname", `%${filter.year}%`),
				all("and", [
					date("gte", startOfYear(filter.year)),
					date("lt", startOfYear(filter.year + 1)),
				]),
			])
		);
	}
	return all("and", parts);
}

const ORDER_BY: Record<Sort, string> = {
	name: `<d:order>${prop("displayname")}<d:ascending/></d:order>`,
	newest: `<d:order>${prop("getlastmodified")}<d:descending/></d:order>`,
	oldest: `<d:order>${prop("getlastmodified")}<d:ascending/></d:order>`,
};

// --- walk -----------------------------------------------------------------

interface Walk {
	entries: Entry[];
	/** Folders found but not listed: the walk stopped, or listing failed. */
	notSearched: string[];
	requests: number;
	stoppedEarly: boolean;
}

/**
 * Everything below `folder`, one PROPFIND Depth 1 per folder, breadth
 * first, at most MAX_WALK_REQUESTS of them. The first listing's errors are
 * thrown; a subfolder that cannot be listed is named in notSearched.
 */
async function walk(webdav: Webdav, folder: string): Promise<Walk> {
	const first = await webdav.propfind(folder, 1);
	const self = first.find((e) => e.path === folder);
	if (self && !self.isFolder) {
		throw new WebdavError(
			`${folder} is a file, not a folder. Pass the folder it is in as folder, or leave folder out to search everything.`
		);
	}
	const entries: Entry[] = [];
	const queue: string[] = [];
	const notSearched: string[] = [];
	const take = (listed: Entry[], parent: string) => {
		for (const entry of listed) {
			if (entry.path === parent) {
				continue;
			}
			entries.push(entry);
			if (entry.isFolder) {
				queue.push(entry.path);
			}
		}
	};
	take(first, folder);
	let requests = 1;
	// One batch of up to WALK_CONCURRENCY listings at a time, until the queue
	// is empty or the request limit is reached.
	const next = async (): Promise<void> => {
		if (queue.length === 0 || requests >= MAX_WALK_REQUESTS) {
			return;
		}
		const batch = queue.splice(
			0,
			Math.min(WALK_CONCURRENCY, MAX_WALK_REQUESTS - requests)
		);
		requests += batch.length;
		const listings = await Promise.all(
			batch.map((path) =>
				webdav.propfind(path, 1).then(
					(listed) => ({ listed, path }),
					() => ({ listed: undefined, path })
				)
			)
		);
		for (const { listed, path } of listings) {
			if (listed) {
				take(listed, path);
			} else {
				notSearched.push(path);
			}
		}
		await next();
	};
	await next();
	return {
		entries,
		notSearched: [...notSearched, ...queue],
		requests,
		stoppedEarly: queue.length > 0,
	};
}

// --- the tool ------------------------------------------------------------

function moreNote(
	shown: number,
	total: number | undefined,
	args: Args
): string {
	const order = args.sort === "name" ? "first by name" : args.sort;
	const of = total === undefined ? "" : ` of ${total}`;
	const dates =
		args.year === undefined ? " modified_after, modified_before," : "";
	return `Showing the ${shown} ${order}${of} matches; more match. To see more, raise limit (max ${MAX_LIMIT}), or narrow with name, kind,${dates} or folder.`;
}

/** The next step when nothing matched. */
const NOTHING_MATCHED =
	"Nothing matched. A file's modified date is when it was last saved, which may differ from the date it is about: try again without year, modified_after and modified_before, with fewer name words, in a wider folder, or look around with list_folder.";

/** What the result's `searched` adds when a year was asked for. */
const yearText = (year: number | undefined): string =>
	year === undefined
		? ""
		: `, for files with ${year} in their name or last modified in ${year}`;

/** A match as the result shows it, with year_in when a year was asked for. */
function withYearIn(item: FileItem, filter: Filter) {
	return filter.year === undefined
		? item
		: { ...item, year_in: yearIn(item, filter.year) };
}

function walkedText(folder: string, walked: Walk): string {
	if (walked.stoppedEarly) {
		return `${walked.requests} folders, not all of them`;
	}
	const read = walked.requests - walked.notSearched.length;
	return walked.notSearched.length > 0
		? `${read} of the ${walked.requests} folders in ${folder}; the rest could not be read`
		: `all ${read} folders in ${folder}, subfolders included`;
}

async function viaSearch(
	webdav: Webdav,
	folder: string,
	args: Args,
	filter: Filter
) {
	let found: Entry[] | undefined;
	try {
		found = await webdav.search({
			folder,
			// One more than asked, to know whether more match.
			limit: args.limit + 1,
			orderby: ORDER_BY[args.sort],
			where: searchWhere(filter),
		});
	} catch {
		// A server that offers SEARCH but fails it is walked instead; the walk
		// says what is wrong if the folder is not there.
		return;
	}
	if (!found) {
		return;
	}
	const items = found
		.filter((e) => e.path.startsWith(folder === "/" ? "/" : `${folder}/`))
		.map(toItem)
		.filter((item) => matches(item, filter))
		.sort(ORDER[args.sort]);
	const page = items.slice(0, args.limit);
	const more = found.length > args.limit;
	return jsonResult({
		folder,
		matches: page.map((item) => withYearIn(item, filter)),
		searched: `every folder in ${folder}, subfolders included, with the server's search${yearText(filter.year)}`,
		...(more && { note: moreNote(page.length, undefined, args) }),
		...(page.length === 0 && { note: NOTHING_MATCHED }),
	});
}

export async function searchFiles(webdav: Webdav, args: Args) {
	let folder: string;
	try {
		folder = normalizePath(args.folder);
	} catch (error) {
		return failure(error);
	}
	const filter = filterOf(args);
	if (
		filter.year !== undefined &&
		(filter.after !== undefined || filter.before !== undefined)
	) {
		return errorResult(
			"year cannot be combined with modified_after or modified_before. Nothing was searched. Pass year alone for files from a year, by name or modified time, or modified_after and modified_before alone for a range of modified dates."
		);
	}
	if (
		filter.after !== undefined &&
		filter.before !== undefined &&
		filter.after >= filter.before
	) {
		return errorResult(
			"modified_after is not before modified_before, so nothing can match. Nothing was searched. Pass an earlier modified_after or a later modified_before."
		);
	}
	const searched = await viaSearch(webdav, folder, args, filter);
	if (searched) {
		return searched;
	}

	let result: Walk;
	try {
		result = await walk(webdav, folder);
	} catch (error) {
		return failure(error);
	}
	const items = result.entries
		.map(toItem)
		.filter((item) => matches(item, filter))
		.sort(ORDER[args.sort]);
	const page = items.slice(0, args.limit);
	const notes: string[] = [];
	if (items.length === 0) {
		notes.push(NOTHING_MATCHED);
	}
	if (items.length > page.length) {
		notes.push(moreNote(page.length, items.length, args));
	}
	if (result.stoppedEarly) {
		const named = result.notSearched.slice(0, NOT_SEARCHED_SHOWN);
		const rest = result.notSearched.length - named.length;
		notes.push(
			`This server has no search function, so the folders were looked through one by one, and the search stopped after ${result.requests} folders: matches in folders it did not reach are missing. Not searched: ${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}. To search one of them, call search_files again with it as folder.`
		);
	} else if (result.notSearched.length > 0) {
		notes.push(
			`These folders could not be read, so they were not searched: ${result.notSearched.slice(0, NOT_SEARCHED_SHOWN).join(", ")}.`
		);
	}
	return jsonResult({
		folder,
		matches: page.map((item) => withYearIn(item, filter)),
		searched: `${walkedText(folder, result)}${yearText(filter.year)}`,
		total: items.length,
		...(notes.length > 0 && { note: notes.join(" ") }),
		...(result.notSearched.length > 0 && {
			not_searched: result.notSearched.slice(0, NOT_SEARCHED_SHOWN),
		}),
	});
}

export function registerSearchFiles(server: McpServer, webdav: Webdav): void {
	server.registerTool(
		"search_files",
		{
			annotations: READ_ONLY,
			description: DESCRIPTION,
			inputSchema,
			title: "Search files",
		},
		(args) => searchFiles(webdav, args)
	);
}
