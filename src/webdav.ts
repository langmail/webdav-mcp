// The WebDAV layer every tool uses: requests to WEBDAV_URL's server with the
// user's credentials, PROPFIND listings, ETags, and HTTP errors turned into
// messages that tell the agent what to do next.
//
// A small fetch-based layer rather than the `webdav` package: that package
// returns no ETag after PUT and offers only Depth 1 and infinity.

import { XMLParser } from "fast-xml-parser";
import type { ConfigResult, WebdavConfig } from "./config.js";
import { readConfig } from "./config.js";
import {
	accountPathToPath,
	capabilitiesUrl,
	hrefToPath,
	isDirectlyIn,
	isUnderRoot,
	ocsUrl,
	resolvePath,
	searchArbiterCandidates,
	trashUrl,
	versionsUrl,
} from "./paths.js";

/** At most this many same-origin redirects are followed per request. */
const MAX_REDIRECTS = 5;

/** One file or folder from a PROPFIND or SEARCH response. */
export interface Entry {
	contentType?: string | undefined;
	etag?: string | undefined;
	isFolder: boolean;
	/** ISO 8601, from getlastmodified. */
	modified?: string | undefined;
	/** The last path segment; "" for the root. */
	name: string;
	/** Root-relative, without a trailing slash: "/" is the root. */
	path: string;
	/** Bytes, from getcontentlength; folders usually have none. */
	size?: number | undefined;
}

/** An item in the server's trash. */
export interface DeletedEntry {
	contentType?: string | undefined;
	/** ISO 8601 (UTC), when it was deleted. */
	deleted?: string | undefined;
	isFolder: boolean;
	/** Its name before it was deleted. */
	name: string;
	/** Where it was, as an agent's path under the root. */
	path: string;
	/** Bytes; for a folder, everything in it. */
	size?: number | undefined;
	/** Its own name in the trash, which restoreFromTrash needs. */
	trashName: string;
}

/** An earlier version of a file. */
export interface FileVersion {
	/** Who saved it, as the server names them, where it says. */
	author?: string | undefined;
	/** Its URL in the file's versions folder, which getVersion reads. */
	href: string;
	/** ISO 8601 (UTC), when it was saved. */
	saved: string;
	/** Bytes. */
	size?: number | undefined;
}

/**
 * The earlier versions of a file, or why there are none to list.
 * `no_versions` is a server that keeps none; `unreachable` one that does, on
 * a WEBDAV_URL that does not name the account (`remote.php/webdav/`).
 */
type Versions =
	| { current: Entry; status: "ok"; versions: FileVersion[] }
	| { status: "no_versions" | "unreachable" };

/**
 * The server's trash: its items under the root, or why it cannot be listed.
 * `no_trash` is a server that keeps none; `unreachable` one that does, on a
 * WEBDAV_URL that does not name the account (`remote.php/webdav/`).
 */
type Trash =
	| { entries: DeletedEntry[]; status: "ok" }
	| { status: "no_trash" | "unreachable" };

/** A failed request, with a message written for the agent. */
export class WebdavError extends Error {
	override name = "WebdavError";
	readonly status: number | undefined;
	constructor(message: string, status?: number, options?: ErrorOptions) {
		super(message, options);
		this.status = status;
	}
}

/** What the agent can do next after `status` on `path`. */
function statusMessage(status: number, method: string, path: string): string {
	switch (status) {
		case 401:
			return "The WebDAV server refused the username or password (401). Nothing was read or changed. The user needs to check WEBDAV_USERNAME and WEBDAV_PASSWORD; servers with two-factor login, such as Nextcloud, need an app password.";
		case 403:
			return `The WebDAV server does not allow ${method} on ${path} for this user (403). Nothing was changed. Try another folder, or ask the user to check the sharing permissions.`;
		case 404:
			return `${path} does not exist on the WebDAV server (404). List the folder above it with list_folder to see what is there.`;
		case 405:
			return `The WebDAV server does not allow ${method} on ${path} (405): it may be a file where a folder is expected, or the other way round, or it may already exist.`;
		case 409:
			if (method === "MOVE" || method === "COPY") {
				return `The WebDAV server would not ${method === "MOVE" ? "move" : "copy"} ${path} (409): the folder it goes into may be missing. Nothing was changed. Check the folder with list_folder.`;
			}
			return `The folder that ${path} goes into does not exist (409). Nothing was changed. Create the folder first with create_folder, or check the path with list_folder.`;
		case 412:
			return `${path} changed on the server since it was read (412). Nothing was changed. Read it again and retry.`;
		case 413:
			return `${path} is too large for the WebDAV server (413). Nothing was saved. The server's upload limit is set by its administrator; try a smaller file.`;
		case 423:
			return `${path} is locked on the WebDAV server (423), probably because someone has it open. Nothing was changed. Try again later.`;
		case 507:
			return `The storage on the WebDAV server is full: there is no space left for ${path} (507). Nothing was saved. The user needs to free up space or raise their quota.`;
		default:
			return `The WebDAV server answered ${method} on ${path} with HTTP ${status}.`;
	}
}

/** The response's ETag, or undefined when the server sent none. */
export function etagOf(response: Response): string | undefined {
	return response.headers.get("etag") ?? undefined;
}

const parser = new XMLParser({
	ignoreAttributes: true,
	isArray: (name) => name === "response" || name === "propstat",
	parseTagValue: false,
	htmlEntities: true,
	removeNSPrefix: true,
});

type Xml = Record<string, unknown>;

/** A propstat status line such as "HTTP/1.1 200 OK". */
const OK_STATUS = / 2\d\d(?: |$)/u;

const text = (value: unknown): string | undefined => {
	if (typeof value === "string") {
		return value.trim() || undefined;
	}
	if (typeof value === "number") {
		return String(value);
	}
};

/** The props of the response's propstat with a 2xx status, merged. */
function okProps(response: Xml): Xml {
	const props: Xml = {};
	for (const propstat of (response.propstat as Xml[] | undefined) ?? []) {
		const status = text(propstat.status) ?? "";
		if (OK_STATUS.test(status) && typeof propstat.prop === "object") {
			Object.assign(props, propstat.prop);
		}
	}
	return props;
}

function toEntry(path: string, props: Xml): Entry {
	const size = Number(text(props.getcontentlength));
	const modified = text(props.getlastmodified);
	const modifiedDate = modified ? new Date(modified) : undefined;
	const { resourcetype } = props;
	return {
		contentType: text(props.getcontenttype),
		etag: text(props.getetag),
		isFolder:
			typeof resourcetype === "object" &&
			resourcetype !== null &&
			"collection" in resourcetype,
		modified:
			modifiedDate && !Number.isNaN(modifiedDate.getTime())
				? modifiedDate.toISOString()
				: undefined,
		name: path.split("/").at(-1) ?? "",
		path,
		size:
			Number.isFinite(size) && text(props.getcontentlength) ? size : undefined,
	};
}

/**
 * The entries of a multistatus body. Hrefs on another origin or outside the
 * root are left out, as are duplicates.
 */
function parseMultistatus(config: WebdavConfig, xml: string): Entry[] {
	const doc = parser.parse(xml) as Xml;
	const multistatus = doc.multistatus as Xml | undefined;
	const responses = (multistatus?.response as Xml[] | undefined) ?? [];
	const seen = new Set<string>();
	const entries: Entry[] = [];
	for (const response of responses) {
		const href = text(response.href);
		const path = href && hrefToPath(config, href);
		if (!path || seen.has(path)) {
			continue;
		}
		seen.add(path);
		entries.push(toEntry(path, okProps(response)));
	}
	return entries;
}

const PROPS =
	"<d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/><d:getetag/></d:prop>";

const TRASH_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:prop><d:resourcetype/><d:getcontentlength/><d:getcontenttype/><oc:size/><nc:trashbin-filename/><nc:trashbin-original-location/><nc:trashbin-deletion-time/></d:prop></d:propfind>`;

/** The deleted items in a trash PROPFIND body that were under the root. */
function parseTrash(config: WebdavConfig, trash: URL, xml: string) {
	const doc = parser.parse(xml) as Xml;
	const responses =
		((doc.multistatus as Xml | undefined)?.response as Xml[] | undefined) ?? [];
	const entries: DeletedEntry[] = [];
	for (const response of responses) {
		const href = text(response.href);
		if (!(href && isDirectlyIn(trash, href))) {
			continue;
		}
		// A folder's href ends in a slash.
		const trashName = decodeURIComponent(
			new URL(href, trash).pathname
				.split("/")
				.filter((s) => s !== "")
				.at(-1) ?? ""
		);
		const props = okProps(response);
		const location = text(props["trashbin-original-location"]);
		const path = location && accountPathToPath(config, location);
		if (!path || path === "/") {
			continue;
		}
		const entry = toEntry(path, props);
		const size = Number(text(props.getcontentlength) ?? text(props.size));
		const seconds = Number(text(props["trashbin-deletion-time"]));
		entries.push({
			contentType: entry.contentType,
			deleted: Number.isFinite(seconds)
				? new Date(seconds * 1000).toISOString()
				: undefined,
			isFolder: entry.isFolder,
			name: text(props["trashbin-filename"]) ?? entry.name,
			path,
			size: Number.isFinite(size) ? size : undefined,
			trashName,
		});
	}
	return entries;
}

const FILE_ID_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/><d:getetag/><oc:fileid/></d:prop></d:propfind>`;

const VERSIONS_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns"><d:prop><d:getcontentlength/><d:getlastmodified/><nc:version-author/></d:prop></d:propfind>`;

/**
 * The versions in a PROPFIND body of the versions folder at `folder`, newest
 * first. Nextcloud lists the current content too, as the version saved at
 * the file's modified time: the newest one saved then is left out.
 */
function parseVersions(
	folder: URL,
	xml: string,
	current: Entry
): FileVersion[] {
	const doc = parser.parse(xml) as Xml;
	const responses =
		((doc.multistatus as Xml | undefined)?.response as Xml[] | undefined) ?? [];
	const versions: FileVersion[] = [];
	for (const response of responses) {
		const href = text(response.href);
		if (!(href && isDirectlyIn(folder, href))) {
			continue;
		}
		const props = okProps(response);
		const url = new URL(href, folder);
		// Nextcloud names each version by when it was saved, in seconds.
		const name = url.pathname
			.split("/")
			.filter((s) => s !== "")
			.at(-1);
		const seconds = Number(name);
		const modified = text(props.getlastmodified);
		const date = Number.isInteger(seconds)
			? new Date(seconds * 1000)
			: new Date(modified ?? "");
		if (Number.isNaN(date.getTime())) {
			continue;
		}
		const size = Number(text(props.getcontentlength));
		versions.push({
			...(text(props["version-author"]) && {
				author: text(props["version-author"]),
			}),
			href: url.href,
			saved: date.toISOString(),
			size:
				Number.isFinite(size) && text(props.getcontentlength)
					? size
					: undefined,
		});
	}
	versions.sort((a, b) => b.saved.localeCompare(a.saved));
	const now = versions.findIndex((v) => v.saved === current.modified);
	if (now >= 0) {
		versions.splice(now, 1);
	}
	return versions;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">${PROPS}</d:propfind>`;

/** The OPTIONS header that names the query grammars a server searches with. */
const BASICSEARCH = /<DAV:basicsearch>/iu;

/**
 * What to search for with SEARCH: `where` and `orderby` are the inner XML of
 * those basicsearch elements, in the `d` (DAV:) namespace.
 */
export interface SearchQuery {
	/** The folder searched, an agent's path under the root. */
	folder: string;
	/** At most this many results. */
	limit: number;
	orderby: string;
	where: string;
}

const searchBody = (scope: string, query: SearchQuery): string =>
	`<?xml version="1.0" encoding="utf-8"?>
<d:searchrequest xmlns:d="DAV:"><d:basicsearch><d:select>${PROPS}</d:select><d:from><d:scope><d:href>${escapeXml(scope)}</d:href><d:depth>infinity</d:depth></d:scope></d:from><d:where>${query.where}</d:where><d:orderby>${query.orderby}</d:orderby><d:limit><d:nresults>${query.limit}</d:nresults></d:limit></d:basicsearch></d:searchrequest>`;

/** `value` as XML text content. */
export const escapeXml = (value: string): string =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

/** What a Nextcloud or ownCloud server says it offers. */
export interface Capabilities {
	/** Set when the server lets the user share files through its OCS Share API. */
	sharing?: {
		/**
		 * The days a new link lasts when no date is given (the server's
		 * default expiry), and with linkExpiryEnforced the most it may last.
		 */
		linkDays?: number;
		/** Every new link must expire. */
		linkExpiryEnforced: boolean;
		/** Every new link must have a password. */
		linkPasswordEnforced: boolean;
		/** The user may make public links. */
		links: boolean;
		/** A link to a folder may let anyone add files (an edit link). */
		linkUpload: boolean;
	};
	/**
	 * Set when a Nextcloud or ownCloud server could not be asked (unreachable,
	 * refused, not JSON): the other fields then say nothing about it.
	 */
	unanswered?: true;
	/** Deleted files go to a trash the user can restore them from. */
	undelete: boolean;
	/** Earlier versions of a file are kept. */
	versioning: boolean;
}

export interface Webdav {
	/**
	 * What the server offers: asked once from a Nextcloud or ownCloud server;
	 * all false for any other server or when it cannot be asked.
	 */
	capabilities: () => Promise<Capabilities>;
	/** The settings, or a WebdavError that says what is missing. */
	config: () => WebdavConfig;
	/**
	 * A GET of an earlier version of `path` that listVersions returned, with
	 * `headers` such as Range. Throws a WebdavError when it cannot be read.
	 */
	getVersion: (
		path: string,
		version: FileVersion,
		headers?: Record<string, string>
	) => Promise<Response>;
	/**
	 * The items in Nextcloud's trash that were under the root, or why there
	 * are none to list. Throws a WebdavError when the trash cannot be read.
	 */
	listTrash: () => Promise<Trash>;
	/**
	 * The file at `path` as it is now and its earlier versions in Nextcloud,
	 * newest first, or why there are none to list. Throws a WebdavError when
	 * the file or its versions cannot be read, or `path` is a folder.
	 */
	listVersions: (path: string) => Promise<Versions>;
	/**
	 * The `data` of a GET (or `method`) to the OCS `endpoint` (such as
	 * `apps/files_sharing/api/v1/shares`) on a Nextcloud or ownCloud server,
	 * with the user's credentials and `OCS-APIRequest: true`, never following
	 * a redirect. `params` go in the query, or for a POST or PUT in a form
	 * body, so a password in them stays out of the URL. Throws a WebdavError that says
	 * what went wrong.
	 */
	ocs: (
		endpoint: string,
		params?: Record<string, string>,
		method?: "DELETE" | "GET" | "POST" | "PUT"
	) => Promise<unknown>;
	/**
	 * The entries at `path`: the item itself with depth 0, the folder and what
	 * is directly in it with depth 1. Never deeper.
	 */
	propfind: (path: string, depth: 0 | 1) => Promise<Entry[]>;
	/**
	 * Sends `method` to `path` under the root with the user's credentials and
	 * returns the 2xx response, or throws a WebdavError that says what to do.
	 */
	request: (
		method: string,
		path: string,
		init?: {
			/**
			 * A function for a stream body: it is called again for each redirect
			 * followed, since a stream can be sent only once.
			 */
			body?: BodyInit | (() => BodyInit);
			/**
			 * An agent's path, sent as the absolute `Destination` header that
			 * MOVE and COPY need.
			 */
			destination?: string;
			folder?: boolean;
			headers?: HeadersInit;
		}
	) => Promise<Response>;
	/**
	 * Moves `item`, from listTrash, back to where it was. Nextcloud puts it
	 * under a renamed copy when that path is taken, and in the account's top
	 * folder when the folder it was in is gone, so check both first. Throws
	 * a WebdavError when the server refuses.
	 */
	restoreFromTrash: (item: DeletedEntry) => Promise<void>;
	/**
	 * The files and folders `query` finds with SEARCH, or undefined when the
	 * server offers no SEARCH (asked once, with OPTIONS). Throws a WebdavError
	 * when the server offers SEARCH but the search fails.
	 */
	search: (query: SearchQuery) => Promise<Entry[] | undefined>;
}

/** The layer for `env`'s settings, or one whose every call throws the setup error. */
export function createWebdav(
	env: Record<string, string | undefined>,
	fetchImpl: typeof fetch = fetch
): Webdav {
	return webdavFor(readConfig(env), fetchImpl);
}

type Json = Record<string, unknown>;

const objectAt = (value: unknown, key: string): Json | undefined => {
	const inner = (value as Json | undefined)?.[key];
	return typeof inner === "object" && inner !== null
		? (inner as Json)
		: undefined;
};

/** The capabilities in an OCS capabilities answer. */
function parseCapabilities(body: unknown): Capabilities {
	const all = objectAt(objectAt(objectAt(body, "ocs"), "data"), "capabilities");
	const files = objectAt(all, "files");
	const sharing = objectAt(all, "files_sharing");
	const links = objectAt(sharing, "public");
	const expiry = objectAt(links, "expire_date");
	const password = objectAt(links, "password");
	const maxDays = Number(expiry?.days);
	const linkExpiryEnforced = expiry?.enforced === true;
	const hasDays =
		(linkExpiryEnforced || expiry?.enabled === true) &&
		Number.isInteger(maxDays) &&
		maxDays > 0;
	return {
		undelete: files?.undelete === true,
		versioning: files?.versioning === true,
		// A server without the files_sharing block, or with its API off, does
		// not share.
		...(sharing?.api_enabled === true && {
			sharing: {
				...(hasDays && { linkDays: maxDays }),
				linkExpiryEnforced,
				// ownCloud enforces it per access in enforced_for.
				linkPasswordEnforced:
					password?.enforced === true ||
					Object.values(objectAt(password, "enforced_for") ?? {}).includes(
						true
					),
				links: links?.enabled === true,
				linkUpload: links?.upload === true,
			},
		}),
	};
}

const basicAuth = (config: WebdavConfig): string =>
	`Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;

function webdavFor(result: ConfigResult, fetchImpl: typeof fetch): Webdav {
	const configOrThrow = (): WebdavConfig => {
		if (!result.ok) {
			throw new WebdavError(result.error);
		}
		return result.config;
	};

	const request: Webdav["request"] = async (method, path, init = {}) => {
		const config = configOrThrow();
		const headers = new Headers(init.headers);
		// Depth infinity, or no Depth (which means infinity), can walk a whole
		// server; propfind() is the way to list.
		if (
			method.toUpperCase() === "PROPFIND" &&
			!["0", "1"].includes(headers.get("depth") ?? "")
		) {
			throw new WebdavError(
				"PROPFIND needs a Depth header of 0 or 1. Use propfind()."
			);
		}
		headers.set("Authorization", basicAuth(config));
		if (init.destination !== undefined) {
			headers.set(
				"Destination",
				resolvePath(config, init.destination, { folder: init.folder ?? false })
					.href
			);
		}

		const send = async (url: URL, redirectsLeft: number): Promise<Response> => {
			const body =
				typeof init.body === "function" ? init.body() : (init.body ?? null);
			// Node's fetch needs duplex for a stream body; the DOM's RequestInit
			// type does not know it yet.
			const requestInit: RequestInit & { duplex: "half" } = {
				body,
				duplex: "half",
				headers,
				method,
				// Followed by hand below, so the password only goes to WEBDAV_URL's
				// origin, under the root.
				redirect: "manual",
			};
			let response: Response;
			try {
				response = await fetchImpl(url, requestInit);
			} catch (error) {
				throw new WebdavError(
					`Could not reach the WebDAV server at ${config.baseUrl.origin}: ${(error as Error).message}. Nothing was read or changed. Check WEBDAV_URL and that the server is running.`,
					undefined,
					{ cause: error }
				);
			}
			if (response.ok) {
				return response;
			}
			const location = response.headers.get("location");
			if (!(response.status >= 300 && response.status < 400 && location)) {
				throw new WebdavError(
					statusMessage(response.status, method, path),
					response.status
				);
			}
			const next = new URL(location, url);
			if (!isUnderRoot(config, next)) {
				throw new WebdavError(
					`The WebDAV server redirected ${path} to ${next.origin}${next.pathname}, outside WEBDAV_URL's folder. The request was not followed, so the password was not sent there. Nothing was changed. The user may need to set WEBDAV_URL to that address.`,
					response.status
				);
			}
			if (redirectsLeft === 0) {
				throw new WebdavError(
					`The WebDAV server redirected ${path} more than ${MAX_REDIRECTS} times. Nothing was changed.`,
					response.status
				);
			}
			return send(next, redirectsLeft - 1);
		};

		return await send(
			resolvePath(config, path, { folder: init.folder ?? false }),
			MAX_REDIRECTS
		);
	};

	/**
	 * One request to a search arbiter, which may sit above the root
	 * (searchArbiterCandidates), so a redirect is never followed.
	 */
	const toArbiter = async (
		url: URL,
		method: "OPTIONS" | "SEARCH",
		body?: string
	): Promise<Response> => {
		const config = configOrThrow();
		const headers = new Headers({ Authorization: basicAuth(config) });
		if (body) {
			headers.set("Content-Type", "application/xml; charset=utf-8");
		}
		let response: Response;
		try {
			response = await fetchImpl(url, {
				body: body ?? null,
				headers,
				method,
				redirect: "manual",
			});
		} catch (error) {
			throw new WebdavError(
				`Could not reach the WebDAV server at ${config.baseUrl.origin}: ${(error as Error).message}. Nothing was read or changed. Check WEBDAV_URL and that the server is running.`,
				undefined,
				{ cause: error }
			);
		}
		if (!response.ok) {
			throw new WebdavError(
				`The WebDAV server answered ${method} with HTTP ${response.status}.`,
				response.status
			);
		}
		return response;
	};

	// Asked once per process; a server does not start or stop offering SEARCH
	// while it runs.
	let arbiter: Promise<URL | undefined> | undefined;
	const findArbiter = async (): Promise<URL | undefined> => {
		const candidates = searchArbiterCandidates(configOrThrow());
		const offers = await Promise.all(
			candidates.map((url) =>
				toArbiter(url, "OPTIONS").then(
					(response) => BASICSEARCH.test(response.headers.get("dasl") ?? ""),
					() => false
				)
			)
		);
		return candidates[offers.indexOf(true)];
	};

	const ocsHeaders = (config: WebdavConfig): HeadersInit => ({
		Accept: "application/json",
		Authorization: basicAuth(config),
		"OCS-APIRequest": "true",
	});

	/**
	 * One request to Nextcloud's trash or a file's versions, which sit above
	 * the root (trashUrl, versionsUrl), so a redirect is never followed.
	 * `refused` is the message for a status other than 2xx.
	 */
	const aboveRoot = async (
		url: URL,
		init: { body?: string; headers: Record<string, string>; method: string },
		refused: (status: number) => string
	): Promise<Response> => {
		const config = configOrThrow();
		let response: Response;
		try {
			response = await fetchImpl(url, {
				body: init.body ?? null,
				headers: { Authorization: basicAuth(config), ...init.headers },
				method: init.method,
				redirect: "manual",
			});
		} catch (error) {
			throw new WebdavError(
				`Could not reach the WebDAV server at ${config.baseUrl.origin}: ${(error as Error).message}. Nothing was read or changed. Check WEBDAV_URL and that the server is running.`,
				undefined,
				{ cause: error }
			);
		}
		if (!response.ok) {
			throw new WebdavError(refused(response.status), response.status);
		}
		return response;
	};

	// Asked once per process, like the arbiter; asked again after a failed
	// request (undefined), so a passing network error is not kept.
	let capabilities: Promise<Capabilities> | undefined;
	const NONE: Capabilities = { undelete: false, versioning: false };
	const askCapabilities = async (): Promise<Capabilities | undefined> => {
		const config = configOrThrow();
		const url = capabilitiesUrl(config);
		if (!url) {
			return NONE;
		}
		try {
			const response = await fetchImpl(url, {
				headers: ocsHeaders(config),
				// Never followed: the password goes nowhere else.
				redirect: "manual",
			});
			if (!response.ok) {
				return response.status >= 300 && response.status < 400
					? NONE
					: undefined;
			}
			return parseCapabilities(await response.json());
		} catch {
			// Unreachable or not JSON: undefined, so the next call asks again.
		}
	};

	const getCapabilities = (): Promise<Capabilities> => {
		capabilities ??= askCapabilities().then((answer) => {
			if (answer === undefined) {
				capabilities = undefined;
			}
			return answer ?? { ...NONE, unanswered: true };
		});
		return capabilities;
	};

	return {
		capabilities: getCapabilities,
		config: configOrThrow,
		async listTrash() {
			const config = configOrThrow();
			const { undelete } = await getCapabilities();
			if (!undelete) {
				return { status: "no_trash" };
			}
			const url = trashUrl(config);
			if (!url) {
				return { status: "unreachable" };
			}
			const response = await aboveRoot(
				url,
				{
					body: TRASH_BODY,
					headers: {
						"Content-Type": "application/xml; charset=utf-8",
						Depth: "1",
					},
					method: "PROPFIND",
				},
				(status) =>
					`The WebDAV server answered the request for its trash with HTTP ${status}, so it cannot be listed here. Nothing was changed. The user can look in the trash in the server's web interface.`
			);
			return {
				entries: parseTrash(config, url, await response.text()),
				status: "ok",
			};
		},
		async getVersion(path, version, headers = {}) {
			const url = new URL(version.href);
			// listVersions keeps only versions on WEBDAV_URL's origin; checked
			// again so the password never goes anywhere else.
			if (url.origin !== configOrThrow().baseUrl.origin) {
				throw new WebdavError(
					`The version of ${path} saved at ${version.saved} is not on the WebDAV server, so it was not read. Nothing was changed.`
				);
			}
			return await aboveRoot(
				url,
				{ headers, method: "GET" },
				(status) =>
					`The WebDAV server answered the request for the version of ${path} saved at ${version.saved} with HTTP ${status}, so it cannot be read here. Nothing was changed. The user can open it from the file's versions in the server's web interface.`
			);
		},
		async listVersions(path) {
			const config = configOrThrow();
			const { unanswered, versioning } = await getCapabilities();
			if (unanswered) {
				throw new WebdavError(
					"The WebDAV server did not say whether it keeps earlier versions of files, so they cannot be listed now. Nothing was changed. Try again in a moment."
				);
			}
			if (!versioning) {
				return { status: "no_versions" };
			}
			if (!versionsUrl(config, "0")) {
				return { status: "unreachable" };
			}
			const response = await request("PROPFIND", path, {
				body: FILE_ID_BODY,
				headers: {
					"Content-Type": "application/xml; charset=utf-8",
					Depth: "0",
				},
			});
			const xml = await response.text();
			const [current] = parseMultistatus(config, xml);
			if (!current) {
				throw new WebdavError(
					`The WebDAV server did not describe ${path}. Nothing was changed.`
				);
			}
			if (current.isFolder) {
				throw new WebdavError(
					`${path} is a folder: the server keeps earlier versions of files only. Nothing was changed. Use list_folder to see the files in it.`
				);
			}
			const responses = (
				(parser.parse(xml) as Xml).multistatus as Xml | undefined
			)?.response as Xml[] | undefined;
			const fileId = text(okProps(responses?.[0] ?? {}).fileid) ?? "";
			const url = versionsUrl(config, fileId);
			if (!url) {
				throw new WebdavError(
					`The WebDAV server did not give the id of ${path}, so its versions cannot be listed here. Nothing was changed. The user can see them in the server's web interface.`
				);
			}
			const listed = await aboveRoot(
				url,
				{
					body: VERSIONS_BODY,
					headers: {
						"Content-Type": "application/xml; charset=utf-8",
						Depth: "1",
					},
					method: "PROPFIND",
				},
				(status) =>
					`The WebDAV server answered the request for the versions of ${path} with HTTP ${status}, so they cannot be listed here. Nothing was changed. The user can see them in the server's web interface.`
			);
			return {
				current,
				status: "ok",
				versions: parseVersions(url, await listed.text(), current),
			};
		},
		async restoreFromTrash(item) {
			const trash = trashUrl(configOrThrow());
			if (!trash) {
				throw new WebdavError(
					"The trash cannot be reached through this WEBDAV_URL. Nothing was changed."
				);
			}
			const name = encodeURIComponent(item.trashName);
			// Nextcloud restores an item when it is moved to its restore folder,
			// next to the trash.
			await aboveRoot(
				new URL(name, trash),
				{
					// No Overwrite: F, which Nextcloud refuses here with 412; the
					// caller checks the path is free.
					headers: { Destination: new URL(`../restore/${name}`, trash).href },
					method: "MOVE",
				},
				(status) =>
					`The WebDAV server answered the request to restore ${item.path} from its trash with HTTP ${status}. Nothing was restored. The user can restore it from the trash in the server's web interface.`
			);
		},
		async ocs(endpoint, params, method = "GET") {
			const config = configOrThrow();
			const form = method === "POST" || method === "PUT";
			const url = ocsUrl(config, endpoint, form ? {} : params);
			if (!url) {
				throw new WebdavError(
					"This WebDAV server is not Nextcloud or ownCloud, so it has no OCS API."
				);
			}
			let response: Response;
			try {
				response = await fetchImpl(url, {
					...(form && { body: new URLSearchParams(params) }),
					headers: ocsHeaders(config),
					method,
					// Never followed: the password goes nowhere else.
					redirect: "manual",
				});
			} catch (error) {
				throw new WebdavError(
					`Could not reach the server at ${config.baseUrl.origin}: ${(error as Error).message}. Nothing was read or changed.`,
					undefined,
					{ cause: error }
				);
			}
			const body = (await response.json().catch(() => undefined)) as
				| { ocs?: { data?: unknown; meta?: { message?: unknown } } }
				| undefined;
			if (!response.ok) {
				const message = body?.ocs?.meta?.message;
				const detail =
					typeof message === "string" && message.trim()
						? `: ${message.trim()}`
						: "";
				throw new WebdavError(
					response.status >= 300 && response.status < 400
						? `The server redirected its sharing API (HTTP ${response.status}). The request was not followed, so the password was not sent there. Nothing was read or changed.`
						: `The server's sharing API answered HTTP ${response.status}${detail}. Nothing was changed.`,
					response.status
				);
			}
			if (!body?.ocs) {
				throw new WebdavError(
					"The server's sharing API did not answer with OCS JSON. Nothing was changed."
				);
			}
			return body.ocs.data;
		},
		async search(query) {
			const config = configOrThrow();
			arbiter ??= findArbiter();
			const url = await arbiter;
			if (!url) {
				return;
			}
			const scope = resolvePath(config, query.folder, { folder: true });
			const response = await toArbiter(
				url,
				"SEARCH",
				// Nextcloud takes an absolute URL, or a path under its arbiter, but
				// not a path from the origin.
				searchBody(scope.href, query)
			);
			return parseMultistatus(config, await response.text());
		},
		async propfind(path, depth) {
			const config = configOrThrow();
			const response = await request("PROPFIND", path, {
				body: PROPFIND_BODY,
				headers: {
					"Content-Type": "application/xml; charset=utf-8",
					Depth: String(depth),
				},
			});
			return parseMultistatus(config, await response.text());
		},
		request,
	};
}
