// The one place that turns a path an agent gives into a request URL, and an
// href the server returns back into such a path. Every request goes to
// WEBDAV_URL's origin, under the root folder (WEBDAV_ROOT), because the
// password goes with it.
//
// An agent's path is relative to the root: "/" is the root itself and
// "/Reports/2026.pdf" a file in its Reports folder. A leading slash is
// optional. Each segment is a literal name: it is percent-encoded, so "%2F",
// "?", "#" and "\" in a name never change where the request goes.

import type { WebdavConfig } from "./config.js";

const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/** A path an agent gave that cannot be turned into a URL under the root. */
export class PathError extends Error {
	override name = "PathError";
}

/** The path's segments after `.` and `..` are resolved, or a PathError. */
function segmentsOf(path: string): string[] {
	if (SCHEME.test(path) || path.startsWith("//")) {
		throw new PathError(
			`${path} is a URL, not a path. Pass a path inside the WebDAV folder, such as /Documents/notes.txt.`
		);
	}
	const segments: string[] = [];
	for (const segment of path.split("/")) {
		if (segment === "" || segment === ".") {
			continue;
		}
		if (segment === "..") {
			if (segments.length === 0) {
				throw new PathError(
					`${path} leads out of the WebDAV folder this server is limited to. Pass a path inside it, such as /Documents/notes.txt.`
				);
			}
			segments.pop();
			continue;
		}
		segments.push(segment);
	}
	return segments;
}

/** "/a/b" for an agent's path: normalized, with a leading slash. */
export function normalizePath(path: string): string {
	return `/${segmentsOf(path).join("/")}`;
}

/**
 * The request URL for an agent's path. `folder` adds a trailing slash, which
 * some servers need for a collection.
 */
export function resolvePath(
	config: WebdavConfig,
	path: string,
	{ folder = false }: { folder?: boolean } = {}
): URL {
	const segments = segmentsOf(path).map((s) => encodeURIComponent(s));
	const tail =
		segments.length === 0 ? "" : `${segments.join("/")}${folder ? "/" : ""}`;
	const url = new URL(config.baseUrl.origin);
	url.pathname = `${config.rootPath}${tail}`;
	if (!isUnderRoot(config, url)) {
		// Unreachable by construction; kept so a future change that breaks the
		// encoding fails closed instead of sending the password elsewhere.
		throw new PathError(`${path} is outside the WebDAV folder.`);
	}
	return url;
}

/**
 * Decoded path segments, or null when one is not valid percent-encoding, or
 * decodes to "/", "." or "..": passed back as a path, such a name would
 * address another file than the one the server meant.
 */
function decodedSegments(pathname: string): string[] | null {
	let segments: string[];
	try {
		segments = pathname
			.split("/")
			.filter((s) => s !== "")
			.map((s) => decodeURIComponent(s));
	} catch {
		return null;
	}
	return segments.some((s) => s.includes("/") || s === "." || s === "..")
		? null
		: segments;
}

/**
 * The root-relative segments of `url`, or undefined when it is on another
 * origin or outside the root. Segments are compared decoded, since servers
 * percent-encode names differently.
 */
function relativeSegments(
	config: WebdavConfig,
	url: URL
): string[] | undefined {
	if (url.origin !== config.baseUrl.origin) {
		return;
	}
	const root = decodedSegments(config.rootPath);
	const own = decodedSegments(url.pathname);
	if (!(root && own) || own.length < root.length) {
		return;
	}
	if (root.some((segment, i) => own[i] !== segment)) {
		return;
	}
	return own.slice(root.length);
}

/** Whether `url` is the root folder or inside it, on WEBDAV_URL's origin. */
export function isUnderRoot(config: WebdavConfig, url: URL): boolean {
	return relativeSegments(config, url) !== undefined;
}

/**
 * A Nextcloud or ownCloud files URL: its DAV root, then `files/<user>/`, then
 * any folder in the account. The first `remote.php/dav/files/<user>/` wins
 * (lazy, no end anchor), so a folder of that name cannot move the DAV root.
 */
const NEXTCLOUD_FILES =
	/^(?<davRoot>.*?\/remote\.php\/dav\/)files\/(?<user>[^/]+)\//u;

/**
 * Where the server may answer SEARCH (RFC 5323) for the root folder: the
 * root itself, and on Nextcloud its DAV root (`/remote.php/dav/`), the only
 * place Nextcloud answers SEARCH. That one sits above WEBDAV_URL, on the same
 * server the account belongs to; only OPTIONS and SEARCH ever go there, and
 * a search's scope is still the root folder or a folder in it.
 */
export function searchArbiterCandidates(config: WebdavConfig): URL[] {
	const root = new URL(config.baseUrl.origin);
	root.pathname = config.rootPath;
	const nextcloud = NEXTCLOUD_FILES.exec(config.baseUrl.pathname)?.groups
		?.davRoot;
	if (!nextcloud) {
		return [root];
	}
	const davRoot = new URL(config.baseUrl.origin);
	davRoot.pathname = nextcloud;
	return [root, davRoot];
}

/** Everything before `remote.php/` in a Nextcloud or ownCloud WebDAV URL. */
// The first remote.php/ (lazy), like NEXTCLOUD_FILES, so a folder of that
// name in the account cannot move where OCS requests go.
const REMOTE_PHP = /^(?<base>.*?\/)remote\.php\//u;

/**
 * An OCS endpoint of a Nextcloud or ownCloud server, such as
 * `cloud/capabilities`, with `params` and `format=json`, or undefined for
 * another server. Like the search arbiter, it sits above WEBDAV_URL on the
 * same origin, so the password goes nowhere else.
 */
export function ocsUrl(
	config: WebdavConfig,
	endpoint: string,
	params: Record<string, string> = {}
): URL | undefined {
	const base = REMOTE_PHP.exec(config.baseUrl.pathname)?.groups?.base;
	if (base === undefined) {
		return;
	}
	const url = new URL(config.baseUrl.origin);
	url.pathname = `${base}ocs/v2.php/${endpoint}`;
	for (const [name, value] of Object.entries(params)) {
		url.searchParams.set(name, value);
	}
	url.searchParams.set("format", "json");
	return url;
}

/**
 * Where a Nextcloud or ownCloud server says what it offers (its OCS
 * capabilities: a trash, sharing), or undefined for another server.
 */
export const capabilitiesUrl = (config: WebdavConfig): URL | undefined =>
	ocsUrl(config, "cloud/capabilities");

/**
 * The start of a Nextcloud or ownCloud files URL, after which the path is
 * one in the user's account: `remote.php/dav/files/<user>/` or the older
 * `remote.php/webdav/`.
 */
const ACCOUNT_FILES = /^.*?\/remote\.php\/(?:dav\/files\/[^/]+|webdav)(?=\/)/u;

/**
 * The segments, in the user's Nextcloud or ownCloud account, of the root
 * folder (WEBDAV_URL's folder and WEBDAV_ROOT), or undefined for another
 * server. The OCS Share API names files by such account paths.
 */
function accountRootSegments(config: WebdavConfig): string[] | undefined {
	const start = ACCOUNT_FILES.exec(config.rootPath)?.[0];
	if (start === undefined) {
		return;
	}
	return decodedSegments(config.rootPath.slice(start.length)) ?? undefined;
}

/** "/Work/Docs" for segments ["Work", "Docs"]. */
const joined = (segments: string[]): string => `/${segments.join("/")}`;

/**
 * The account path (as the OCS Share API names it) of an agent's path, and
 * of every folder above it in the account, top first, without the account
 * itself; `aboveRoot` says which of them sit above the root folder. Undefined
 * when the server is not Nextcloud or ownCloud.
 */
export function accountPaths(
	config: WebdavConfig,
	path: string
): { aboveRoot: boolean; path: string }[] | undefined {
	const root = accountRootSegments(config);
	if (!root) {
		return;
	}
	const all = [...root, ...segmentsOf(path)];
	return all.map((_, i) => ({
		aboveRoot: i + 1 < root.length,
		path: joined(all.slice(0, i + 1)),
	}));
}

/**
 * The agent's path for an account path from the OCS Share API, or undefined
 * when it is outside the root folder. Whole segments are compared, so
 * "/Work/Doc" is not inside "/Work/Docs".
 */
export function fromAccountPath(
	config: WebdavConfig,
	accountPath: string
): string | undefined {
	const root = accountRootSegments(config);
	const own = accountPath.split("/").filter((s) => s !== "");
	if (!root || own.length < root.length) {
		return;
	}
	if (root.some((segment, i) => own[i] !== segment)) {
		return;
	}
	return joined(own.slice(root.length));
}

/**
 * The agent's path for an href from a server response (absolute or a path),
 * decoded and without a trailing slash, or undefined when the href is on
 * another origin or outside the root, such as the root's parent.
 */
export function hrefToPath(
	config: WebdavConfig,
	href: string
): string | undefined {
	let url: URL;
	try {
		url = new URL(href, config.baseUrl);
	} catch {
		return;
	}
	const segments = relativeSegments(config, url);
	return segments && `/${segments.join("/")}`;
}

/**
 * Nextcloud's trash for the account WEBDAV_URL belongs to
 * (`<DAV root>trashbin/<user>/trash/`), or undefined when WEBDAV_URL is not
 * a `remote.php/dav/files/<user>/` URL. Like the search arbiter, it sits
 * above WEBDAV_URL on the same origin; only a PROPFIND ever goes there.
 */
export function trashUrl(config: WebdavConfig): URL | undefined {
	const match = NEXTCLOUD_FILES.exec(config.baseUrl.pathname)?.groups;
	if (!(match?.davRoot && match.user)) {
		return;
	}
	const url = new URL(config.baseUrl.origin);
	url.pathname = `${match.davRoot}trashbin/${match.user}/trash/`;
	return url;
}

/** A Nextcloud file id: digits only, so it cannot move the URL it goes in. */
const FILE_ID = /^\d+$/u;

/**
 * Where Nextcloud lists the earlier versions of the file with `fileId`, in
 * the account WEBDAV_URL belongs to (`<DAV root>versions/<user>/versions/<fileId>/`),
 * or undefined when WEBDAV_URL is not a `remote.php/dav/files/<user>/` URL
 * or `fileId` is not a file id. Like the trash, it sits above WEBDAV_URL on
 * the same origin; only a PROPFIND ever goes there.
 */
export function versionsUrl(
	config: WebdavConfig,
	fileId: string
): URL | undefined {
	const match = NEXTCLOUD_FILES.exec(config.baseUrl.pathname)?.groups;
	if (!(match?.davRoot && match.user && FILE_ID.test(fileId))) {
		return;
	}
	const url = new URL(config.baseUrl.origin);
	url.pathname = `${match.davRoot}versions/${match.user}/versions/${fileId}/`;
	return url;
}

/**
 * Whether `href` is an item directly in the folder at `folder` (not the
 * folder itself), on the same origin: an item in the trash, or a version.
 */
export function isDirectlyIn(folder: URL, href: string): boolean {
	let url: URL;
	try {
		url = new URL(href, folder);
	} catch {
		return false;
	}
	const own = decodedSegments(url.pathname);
	const base = decodedSegments(folder.pathname);
	return (
		url.origin === folder.origin &&
		own !== null &&
		base !== null &&
		own.length === base.length + 1 &&
		base.every((segment, i) => own[i] === segment)
	);
}

/**
 * The agent's path for a path in the Nextcloud account, such as
 * "Documents/a.pdf" (as the trash gives where an item was), or undefined
 * when it lies outside the root (WEBDAV_URL's folder and WEBDAV_ROOT) or
 * WEBDAV_URL is not a `remote.php/dav/files/<user>/` URL.
 */
export function accountPathToPath(
	config: WebdavConfig,
	location: string
): string | undefined {
	const account = NEXTCLOUD_FILES.exec(config.rootPath)?.[0];
	const root =
		account && decodedSegments(config.rootPath.slice(account.length));
	const own = location.split("/").filter((s) => s !== "");
	if (
		!root ||
		own.some((s) => s === "." || s === "..") ||
		own.length < root.length ||
		root.some((segment, i) => own[i] !== segment)
	) {
		return;
	}
	return `/${own.slice(root.length).join("/")}`;
}
