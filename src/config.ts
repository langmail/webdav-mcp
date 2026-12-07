// The WebDAV account, read from the environment. Directories such as Glama and
// the MCP Registry start the server with nothing configured to list its tools,
// so a missing setting does not stop the server: every tool call then fails
// with an error that names the settings to set, without reaching any server.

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

function urlProblem(raw: string): string | undefined {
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
}

/** Reads the settings, or the problems that keep every tool call from working. */
export function readConfig(env: Env): ConfigResult {
	const missing = REQUIRED_SETTINGS.filter((name) => !env[name]?.trim());
	const problems = missing.length
		? [`${listNames(missing)} ${missing.length === 1 ? "is" : "are"} not set`]
		: [];
	const rawUrl = env.WEBDAV_URL?.trim();
	const badUrl = rawUrl ? urlProblem(rawUrl) : undefined;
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
	`webdav-mcp is not set up: ${problems.join("; ")}, so it cannot reach the WebDAV server. Nothing was read or changed. Set WEBDAV_URL, WEBDAV_USERNAME and WEBDAV_PASSWORD in this server's environment in the MCP client's config, or in a .env file, then restart the server. WEBDAV_ROOT is optional and confines every tool to one folder.`;

/** The line logged on stderr once the server is up. */
export function startLine(level: string, result: ConfigResult): string {
	const line = `webdav-mcp started with access level ${level}`;
	return result.ok
		? line
		: `${line}; ${result.problems.join("; ")}, so every tool call fails until that is fixed`;
}
