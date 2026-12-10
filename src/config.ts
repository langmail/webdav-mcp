// The WebDAV account, read from the environment. Directories such as Glama and
// the MCP Registry start the server with nothing configured to list its tools,
// so a missing setting does not stop the server: every tool call then fails
// with an error that names the settings to set, without reaching any server.

import { createSecureContext } from "node:tls";

/** The settings without which no tool call can reach the server. */
const REQUIRED_SETTINGS = [
	"WEBDAV_URL",
	"WEBDAV_USERNAME",
	"WEBDAV_PASSWORD",
] as const;

type Env = Record<string, string | undefined>;

export interface WebdavConfig {
	/** The server URL with a trailing slash, no credentials, query or hash. */
	baseUrl: URL;
	password: string;
	/** The folder every tool is confined to, as a path with a trailing slash. */
	rootPath: string;
	username: string;
}

export type ConfigResult =
	| { ok: true; config: WebdavConfig }
	| { ok: false; error: string; problems: string[] };

/** "A", "A and B", "A, B and C". */
const listNames = (names: string[]): string =>
	names.length < 2
		? names.join("")
		: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** An IPv4 address in 127.0.0.0/8. */
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/u;

/**
 * Whether only this computer is at `host`: a hostname, an address, or a
 * URL's hostname with an IPv6 address in brackets.
 */
export function isLoopbackHost(host: string): boolean {
	return (
		host === "localhost" ||
		host === "::1" ||
		host === "[::1]" ||
		IPV4_LOOPBACK.test(host)
	);
}

/** Whether the password would cross the network unencrypted. */
const isRemoteHttp = (url: URL): boolean =>
	url.protocol === "http:" && !isLoopbackHost(url.hostname);

const allowsHttp = (env: Env): boolean =>
	["true", "1"].includes(env.WEBDAV_ALLOW_HTTP?.trim().toLowerCase() ?? "");

function urlProblem(raw: string, allowHttp: boolean): string | undefined {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "WEBDAV_URL is not a URL";
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return "WEBDAV_URL is not an http or https URL";
	}
	if (url.username || url.password) {
		return "WEBDAV_URL contains a username or password (set WEBDAV_USERNAME and WEBDAV_PASSWORD instead)";
	}
	if (isRemoteHttp(url) && !allowHttp) {
		return "WEBDAV_URL uses http:// to another computer, which would send the password and files unencrypted (use https://, or set WEBDAV_ALLOW_HTTP=true to allow it on purpose)";
	}
}

/** Reads the settings, or the problems that keep every tool call from working. */
export function readConfig(env: Env): ConfigResult {
	const missing = REQUIRED_SETTINGS.filter((name) => !env[name]?.trim());
	const problems = missing.length
		? [`${listNames(missing)} ${missing.length === 1 ? "is" : "are"} not set`]
		: [];
	const rawUrl = env.WEBDAV_URL?.trim();
	const badUrl = rawUrl ? urlProblem(rawUrl, allowsHttp(env)) : undefined;
	if (badUrl) {
		problems.push(badUrl);
	}
	if ((env.WEBDAV_ROOT ?? "").split("/").includes("..")) {
		problems.push("WEBDAV_ROOT contains ..");
	}
	if (problems.length || !rawUrl) {
		return { error: setupErrorText(problems), ok: false, problems };
	}
	const baseUrl = new URL(rawUrl);
	baseUrl.search = "";
	baseUrl.hash = "";
	if (!baseUrl.pathname.endsWith("/")) {
		baseUrl.pathname += "/";
	}
	return {
		config: {
			baseUrl,
			password: env.WEBDAV_PASSWORD ?? "",
			rootPath: rootPath(baseUrl, env.WEBDAV_ROOT),
			username: env.WEBDAV_USERNAME?.trim() ?? "",
		},
		ok: true,
	};
}

/**
 * The root folder's path on the server: WEBDAV_ROOT under WEBDAV_URL's path,
 * each segment percent-encoded, or WEBDAV_URL's path when unset.
 */
function rootPath(baseUrl: URL, root: string | undefined): string {
	const segments = (root ?? "")
		.split("/")
		.filter((s) => s !== "" && s !== ".")
		.map((s) => encodeURIComponent(s));
	return segments.length
		? `${baseUrl.pathname}${segments.join("/")}/`
		: baseUrl.pathname;
}

/** The error every tool call returns while the settings have `problems`. */
const setupErrorText = (problems: string[]): string =>
	`webdav-mcp is not set up: ${problems.join("; ")}, so it cannot reach the WebDAV server. Nothing was read or changed. Set WEBDAV_URL, WEBDAV_USERNAME and WEBDAV_PASSWORD in this server's environment in the MCP client's config, then restart the server. WEBDAV_ROOT is optional and confines every tool to one folder.`;

/**
 * Whether this runtime's TLS library can offer the post-quantum key exchange
 * group X25519MLKEM768. Probes the library rather than the Node version,
 * because a Node built against the system's OpenSSL follows that library.
 */
export function offersPostQuantum(
	createContext: (options: {
		ecdhCurve: string;
	}) => unknown = createSecureContext
): boolean {
	try {
		createContext({ ecdhCurve: "X25519MLKEM768" });
		return true;
	} catch {
		return false;
	}
}

/** The line logged on stderr once the server is up. */
export function startLine(
	level: string,
	result: ConfigResult,
	postQuantum: boolean
): string {
	const line = `webdav-mcp started with access level ${level}`;
	if (!result.ok) {
		return `${line}; ${result.problems.join("; ")}, so every tool call fails until that is fixed`;
	}
	const { baseUrl } = result.config;
	if (isRemoteHttp(baseUrl)) {
		return `${line}; warning: WEBDAV_ALLOW_HTTP is set, so the password and files go to ${baseUrl.host} unencrypted over http://`;
	}
	if (baseUrl.protocol === "https:" && !postQuantum) {
		return `${line}; warning: this runtime's TLS cannot offer post-quantum key exchange (X25519MLKEM768), so recorded traffic to the WebDAV server could be decrypted later; run Node 22.20+ or 24.5+ with its bundled OpenSSL`;
	}
	return line;
}
