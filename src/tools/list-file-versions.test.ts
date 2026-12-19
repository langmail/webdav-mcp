import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { listFileVersions } from "./list-file-versions.js";
import { PAGE_SIZE } from "./list-folder.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);

const budget = {
	...entry("/Budget.xlsx", "2026-12-10T09:00:00.000Z", 300),
	etag: '"now"',
};
const tree = [budget, entry("/Work/")];

const versions = {
	"/Budget.xlsx": [
		{
			author: "alex",
			href: "https://cloud.example.com/v/1",
			saved: "2026-12-09T17:30:00.000Z",
			size: 280,
		},
		{
			href: "https://cloud.example.com/v/0",
			saved: "2026-12-01T08:00:00.000Z",
			size: 100,
		},
	],
};

describe("list_file_versions", () => {
	it("lists the file as it is now and its earlier versions, newest first", async () => {
		const { webdav, writes } = fakeWebdav(tree, { versions });
		const result = await listFileVersions(webdav, {
			offset: 0,
			path: "Budget.xlsx",
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toEqual({
			current: {
				etag: '"now"',
				modified: "2026-12-10T09:00:00.000Z",
				size: 300,
			},
			path: "/Budget.xlsx",
			total: 2,
			versions: [
				{ author: "alex", saved: "2026-12-09T17:30:00.000Z", size: 280 },
				{ saved: "2026-12-01T08:00:00.000Z", size: 100 },
			],
		});
		expect(writes).toEqual([]);
	});

	it("says when a file has no earlier version", async () => {
		const { webdav } = fakeWebdav(tree, { versions: {} });
		const result = parse(
			await listFileVersions(webdav, { offset: 0, path: "/Budget.xlsx" })
		);
		expect(result).toMatchObject({ total: 0, versions: [] });
		expect(result.note).toContain("no earlier version");
	});

	it("pages through a long history", async () => {
		const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => ({
			href: `https://cloud.example.com/v/${i}`,
			saved: new Date(Date.UTC(2026, 0, 1, 0, PAGE_SIZE + 3 - i)).toISOString(),
		}));
		const { webdav } = fakeWebdav(tree, {
			versions: { "/Budget.xlsx": many },
		});
		const first = parse(
			await listFileVersions(webdav, { offset: 0, path: "/Budget.xlsx" })
		);
		expect(first.versions).toHaveLength(PAGE_SIZE);
		expect(first.next_offset).toBe(PAGE_SIZE);
		const second = parse(
			await listFileVersions(webdav, {
				offset: PAGE_SIZE,
				path: "/Budget.xlsx",
			})
		);
		expect(second.versions).toHaveLength(3);
		expect(second.next_offset).toBeUndefined();
	});

	it("says the server keeps no versions, changing nothing", async () => {
		const { webdav, writes } = fakeWebdav(tree);
		const result = await listFileVersions(webdav, {
			offset: 0,
			path: "/Budget.xlsx",
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result).note).toContain("keeps no earlier versions");
		expect(writes).toEqual([]);
	});

	it("says when versions cannot be listed through this WEBDAV_URL", async () => {
		const { webdav } = fakeWebdav(tree, { versions });
		webdav.listVersions = () => Promise.resolve({ status: "unreachable" });
		const result = await listFileVersions(webdav, {
			offset: 0,
			path: "/Budget.xlsx",
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result).note).toContain("web interface");
	});

	it("fails in-band for a folder, a missing file or a path outside the root", async () => {
		const { webdav } = fakeWebdav(tree, { versions });
		webdav.listVersions = () =>
			Promise.reject(new WebdavError("/Work is a folder"));
		expect(
			(await listFileVersions(webdav, { offset: 0, path: "/Work" })).isError
		).toBe(true);
		const other = fakeWebdav(tree, { versions }).webdav;
		const missing = await listFileVersions(other, {
			offset: 0,
			path: "/Gone.txt",
		});
		expect(missing.isError).toBe(true);
		expect(
			(await listFileVersions(other, { offset: 0, path: "../x" })).isError
		).toBe(true);
	});
});
