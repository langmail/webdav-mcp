// A Webdav for tool tests: a tree of entries in memory, listed the way a
// server answers PROPFIND Depth 1, and an optional SEARCH.

import type { Entry, SearchQuery, Webdav } from "../webdav.js";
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
		failing?: string[];
		search?: (query: SearchQuery) => Promise<Entry[] | undefined>;
	} = {}
) {
	const all = [entry("/"), ...entries];
	const listed: string[] = [];
	const webdav: Webdav = {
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
		request: () => Promise.reject(new Error("not faked")),
		search: options.search ?? (() => Promise.resolve(undefined)),
	};
	return { listed, webdav };
}
