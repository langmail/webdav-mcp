// A Webdav for tool tests: a tree of entries in memory, listed the way a
// server answers PROPFIND Depth 1, an optional SEARCH, GET of the files
// given content, OCS GETs answered by a function, PUT and MKCOL, which add
// to the tree (PUT honours If-Match and If-None-Match), DELETE, and MOVE and
// COPY, which refuse to replace anything when sent Overwrite: F, an
// optional trash, restored the way Nextcloud does, and optional versions.

import { readConfig } from "../config.js";
import type {
	Capabilities,
	DeletedEntry,
	Entry,
	FileVersion,
	SearchQuery,
	Webdav,
} from "../webdav.js";
import { WebdavError } from "../webdav.js";

/** A file (with a modified time) or a folder (path ending in /). */
export function entry(path: string, modified?: string, size = 100): Entry {
	const isFolder = path.endsWith("/");
	const clean = isFolder ? path.slice(0, -1) || "/" : path;
	return {
		isFolder,
		modified,
		name: clean.split("/").at(-1) ?? "",
		path: clean,
		size: isFolder ? undefined : size,
	};
}

const parentOf = (path: string): string =>
	path.slice(0, path.lastIndexOf("/")) || "/";

export function fakeWebdav(
	entries: Entry[],
	options: {
		/** Path, or a version's href, → the bytes GET returns. */
		content?: Record<string, Uint8Array | string>;
		failing?: string[];
		/** Path → the status MOVE, COPY or DELETE of it answers, such as 207 or 423. */
		transferStatus?: Record<string, number>;
		search?: (query: SearchQuery) => Promise<Entry[] | undefined>;
		/** WEBDAV_URL, a Nextcloud account's files unless given. */
		url?: string;
		/** WEBDAV_ROOT. */
		root?: string;
		/** What OCS requests answer, by endpoint, parameters and method. */
		ocs?: (
			endpoint: string,
			params: Partial<Record<string, string>>,
			method: "DELETE" | "GET" | "POST" | "PUT"
		) => unknown;
		/** The server's sharing settings, when it shares. */
		sharing?: Capabilities["sharing"];
		/** Whether the server reports a trash, or the items in a fake one. */
		trash?: boolean | DeletedEntry[];
		/**
		 * Path → its earlier versions, newest first, when the server keeps
		 * versions (any given, even none).
		 */
		versions?: Record<string, FileVersion[]>;
		/** The capabilities lookup failed. */
		unanswered?: boolean;
	} = {}
) {
	const all = [entry("/"), ...entries];
	const trash = Array.isArray(options.trash) ? [...options.trash] : [];
	const listed: string[] = [];
	/** Each OCS request. */
	const ocsCalls: {
		endpoint: string;
		method: "DELETE" | "GET" | "POST" | "PUT";
		params: Record<string, string>;
	}[] = [];
	/** Each GET's path and Range header. */
	const gets: { path: string; range: string | null }[] = [];
	/** Each PUT, MKCOL, DELETE, MOVE and COPY, with its headers and destination. */
	const writes: {
		destination?: string;
		headers: Headers;
		method: string;
		path: string;
	}[] = [];
	const content: Record<string, Uint8Array | string> = {
		...options.content,
	};
	const fail = (status: number, text: string) =>
		Promise.reject(new WebdavError(`${text} (${status})`, status));
	const write = async (
		method: string,
		path: string,
		init: Parameters<Webdav["request"]>[2]
	): Promise<Response> => {
		const headers = new Headers(init?.headers);
		writes.push({ headers, method, path });
		const self = all.find((e) => e.path === path);
		const parent = all.find((e) => e.path === parentOf(path));
		if (method === "MKCOL" && self) {
			return fail(405, `${path} exists`);
		}
		if (!parent?.isFolder) {
			return fail(409, `parent of ${path} missing`);
		}
		if (method === "MKCOL") {
			all.push(entry(`${path}/`));
			return new Response(null, { status: 201 });
		}
		if (self && headers.get("if-none-match") === "*") {
			return fail(412, `${path} exists`);
		}
		const ifMatch = headers.get("if-match");
		if (ifMatch && ifMatch !== self?.etag) {
			return fail(412, `${path} changed`);
		}
		const body = typeof init?.body === "function" ? init.body() : init?.body;
		const bytes = new Uint8Array(await new Response(body).arrayBuffer());
		content[path] = bytes;
		const saved = { ...entry(path, undefined, bytes.length), etag: '"saved"' };
		if (self) {
			Object.assign(self, saved);
			return new Response(null, { status: 204 });
		}
		all.push(saved);
		return new Response(null, { status: 201 });
	};
	/** Moves (or copies) `path` and everything under it to `to`. */
	const relocate = (move: boolean, path: string, to: string): void => {
		const under = all.filter(
			(e) => e.path === path || e.path.startsWith(`${path}/`)
		);
		for (const e of under) {
			const newPath = `${to}${e.path.slice(path.length)}`;
			const body = content[e.path];
			if (body !== undefined) {
				content[newPath] = body;
			}
			const copy = {
				...e,
				name: newPath.split("/").at(-1) ?? "",
				path: newPath,
			};
			if (move) {
				delete content[e.path];
				Object.assign(e, copy);
			} else {
				all.push(copy);
			}
		}
	};
	/** MOVE or COPY `path` to `init.destination`, as a server answers. */
	const transfer = (
		method: string,
		path: string,
		init: Parameters<Webdav["request"]>[2]
	): Promise<Response> => {
		const headers = new Headers(init?.headers);
		const to = init?.destination ?? "";
		writes.push({ destination: to, headers, method, path });
		const status = options.transferStatus?.[path];
		if (status && status >= 400) {
			return fail(status, `${method} ${path} refused`);
		}
		if (status) {
			return Promise.resolve(new Response(null, { status }));
		}
		if (!all.some((e) => e.path === path)) {
			return fail(404, `${path} missing`);
		}
		if (all.some((e) => e.path === to) && headers.get("overwrite") === "F") {
			return fail(412, `${to} exists`);
		}
		if (!all.find((e) => e.path === parentOf(to))?.isFolder) {
			// As rclone answers a destination whose folder is missing.
			return fail(403, `parent of ${to} missing`);
		}
		relocate(method === "MOVE", path, to);
		return Promise.resolve(new Response(null, { status: 201 }));
	};
	/** DELETE `path` and everything under it. */
	const remove = (path: string): Promise<Response> => {
		writes.push({ headers: new Headers(), method: "DELETE", path });
		const status = options.transferStatus?.[path];
		if (status && status >= 400) {
			return fail(status, `DELETE ${path} refused`);
		}
		if (status) {
			return Promise.resolve(new Response(null, { status }));
		}
		if (!all.some((e) => e.path === path)) {
			return fail(404, `${path} missing`);
		}
		const gone = all.filter(
			(e) => e.path === path || e.path.startsWith(`${path}/`)
		);
		for (const e of gone) {
			delete content[e.path];
			all.splice(all.indexOf(e), 1);
		}
		return Promise.resolve(new Response(null, { status: 204 }));
	};
	/** A GET's response, like a server that ignores Range. */
	const got = (path: string, init?: { headers?: HeadersInit | undefined }) => {
		const body = content[path];
		if (body === undefined) {
			return Promise.reject(new Error(`GET ${path} not faked`));
		}
		gets.push({ path, range: new Headers(init?.headers).get("range") });
		return Promise.resolve(
			new Response(typeof body === "string" ? body : Buffer.from(body), {
				headers: { ETag: '"get-etag"' },
			})
		);
	};
	const webdav: Webdav = {
		capabilities: () =>
			Promise.resolve({
				undelete: Boolean(options.trash),
				versioning: Boolean(options.versions),
				...(options.sharing && { sharing: options.sharing }),
				...(options.unanswered && { unanswered: true as const }),
			}),
		config() {
			const result = readConfig({
				WEBDAV_PASSWORD: "secret",
				WEBDAV_ROOT: options.root,
				WEBDAV_URL:
					options.url ?? "https://cloud.example.com/remote.php/dav/files/alex/",
				WEBDAV_USERNAME: "alex",
			});
			if (!result.ok) {
				throw new WebdavError(result.error);
			}
			return result.config;
		},
		getVersion: (_path, version, headers) => got(version.href, { headers }),
		listTrash: () =>
			Promise.resolve(
				options.trash
					? {
							entries: [...trash],
							status: "ok" as const,
						}
					: { status: "no_trash" as const }
			),
		async listVersions(path) {
			if (!options.versions) {
				return { status: "no_versions" as const };
			}
			const [current] = await webdav.propfind(path, 0);
			if (!current || current.isFolder) {
				return fail(400, `${path} is a folder`);
			}
			return {
				current,
				status: "ok" as const,
				versions: [...(options.versions[path] ?? [])],
			};
		},
		restoreFromTrash(item) {
			writes.push({
				headers: new Headers(),
				method: "RESTORE",
				path: item.path,
			});
			const index = trash.findIndex((t) => t.trashName === item.trashName);
			if (index < 0) {
				return fail(404, `${item.trashName} not in the trash`);
			}
			trash.splice(index, 1);
			// As Nextcloud does: the top folder when its folder is gone, a
			// renamed copy when its path is taken.
			let path = all.some((e) => e.path === parentOf(item.path) && e.isFolder)
				? item.path
				: `/${item.name}`;
			if (all.some((e) => e.path === path)) {
				path = `${path} (restored)`;
			}
			all.push(entry(item.isFolder ? `${path}/` : path));
			return Promise.resolve();
		},
		ocs(endpoint, params = {}, method = "GET") {
			ocsCalls.push({ endpoint, method, params });
			if (!options.ocs) {
				return Promise.reject(new Error(`OCS ${endpoint} not faked`));
			}
			try {
				return Promise.resolve(options.ocs(endpoint, params, method));
			} catch (error) {
				return Promise.reject(error);
			}
		},
		propfind(path, depth) {
			listed.push(path);
			const self = all.find((e) => e.path === path);
			if (!self || options.failing?.includes(path)) {
				return Promise.reject(
					new WebdavError(
						`${path} does not exist on the WebDAV server (404).`,
						404
					)
				);
			}
			const children =
				depth === 1 && self.isFolder
					? all.filter((e) => e.path !== "/" && parentOf(e.path) === path)
					: [];
			return Promise.resolve([self, ...children]);
		},
		request(method, path, init) {
			if (method === "PUT" || method === "MKCOL") {
				return write(method, path, init);
			}
			if (method === "MOVE" || method === "COPY") {
				return transfer(method, path, init);
			}
			if (method === "DELETE") {
				return remove(path);
			}
			if (method !== "GET") {
				return Promise.reject(new Error(`${method} ${path} not faked`));
			}
			return got(path, init);
		},
		search: options.search ?? (() => Promise.resolve(undefined)),
	};
	return { content, gets, listed, ocsCalls, webdav, writes };
}
