import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { DeletedEntry } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { fakeWebdav } from "./fake-webdav.js";
import { listDeletedFiles } from "./list-deleted-files.js";
import { PAGE_SIZE } from "./list-folder.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);

const deleted = (
	path: string,
	when: string,
	extra: Partial<DeletedEntry> = {}
): DeletedEntry => ({
	deleted: when,
	isFolder: false,
	name: path.split("/").at(-1) ?? "",
	path,
	size: 10,
	trashName: `${path.split("/").at(-1)}.d1`,
	...extra,
});

const trash = [
	deleted("/Budget 2026.xlsx", "2026-12-01T10:00:00.000Z"),
	deleted("/Work/Old", "2026-12-09T10:00:00.000Z", {
		isFolder: true,
		size: 2048,
	}),
	deleted("/Work/Notes/budget draft.md", "2026-12-05T10:00:00.000Z"),
	deleted("/Workshop/a.txt", "2026-12-08T10:00:00.000Z"),
];

const defaults = { folder: "/", offset: 0 };

describe("list_deleted_files", () => {
	it("lists the trash newest deletion first, with where each item was", async () => {
		const { webdav, writes } = fakeWebdav([], { trash });
		const result = await listDeletedFiles(webdav, defaults);
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toEqual({
			entries: [
				{
					deleted: "2026-12-09T10:00:00.000Z",
					kind: "folder",
					name: "Old",
					path: "/Work/Old",
					size: 2048,
				},
				{
					deleted: "2026-12-08T10:00:00.000Z",
					kind: "text",
					name: "a.txt",
					path: "/Workshop/a.txt",
					size: 10,
				},
				{
					deleted: "2026-12-05T10:00:00.000Z",
					kind: "text",
					name: "budget draft.md",
					path: "/Work/Notes/budget draft.md",
					size: 10,
				},
				{
					deleted: "2026-12-01T10:00:00.000Z",
					kind: "spreadsheet",
					name: "Budget 2026.xlsx",
					path: "/Budget 2026.xlsx",
					size: 10,
				},
			],
			folder: "/",
			total: 4,
		});
		expect(writes).toEqual([]);
	});

	it("keeps the items with every name word, in the folder or below", async () => {
		const { webdav } = fakeWebdav([], { trash });
		const byName = parse(
			await listDeletedFiles(webdav, { ...defaults, name: "BUDGET" })
		);
		expect(byName.entries.map((f: { path: string }) => f.path)).toEqual([
			"/Work/Notes/budget draft.md",
			"/Budget 2026.xlsx",
		]);
		const inWork = parse(
			await listDeletedFiles(webdav, { ...defaults, folder: "Work" })
		);
		expect(inWork.entries.map((f: { path: string }) => f.path)).toEqual([
			"/Work/Old",
			"/Work/Notes/budget draft.md",
		]);
		const both = parse(
			await listDeletedFiles(webdav, { ...defaults, name: "draft budget" })
		);
		expect(both.entries.map((f: { path: string }) => f.path)).toEqual([
			"/Work/Notes/budget draft.md",
		]);
		const none = parse(
			await listDeletedFiles(webdav, { ...defaults, name: "lease" })
		);
		expect(none).toMatchObject({ entries: [], total: 0 });
		expect(none.note).toContain("Nothing in the trash matches");
	});

	it("pages through a long trash", async () => {
		const many = Array.from({ length: PAGE_SIZE + 5 }, (_, i) =>
			deleted(`/f${i}.txt`, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString())
		);
		const { webdav } = fakeWebdav([], { trash: many });
		const first = parse(await listDeletedFiles(webdav, defaults));
		expect(first.entries).toHaveLength(PAGE_SIZE);
		expect(first.next_offset).toBe(PAGE_SIZE);
		const second = parse(
			await listDeletedFiles(webdav, { ...defaults, offset: PAGE_SIZE })
		);
		expect(second.entries).toHaveLength(5);
		expect(second.next_offset).toBeUndefined();
	});

	it("says the server keeps no trash, changing nothing", async () => {
		const { webdav, writes } = fakeWebdav([]);
		const result = await listDeletedFiles(webdav, defaults);
		expect(result.isError).toBeFalsy();
		expect(parse(result).note).toContain("keeps no trash");
		expect(parse(result).note).toContain("backup");
		expect(writes).toEqual([]);
	});

	it("says when the trash cannot be listed through this WEBDAV_URL, or fails", async () => {
		const { webdav } = fakeWebdav([]);
		webdav.listTrash = () => Promise.resolve({ status: "unreachable" });
		const unreachable = await listDeletedFiles(webdav, defaults);
		expect(unreachable.isError).toBeFalsy();
		expect(parse(unreachable).note).toContain("web interface");
		webdav.listTrash = () =>
			Promise.reject(new WebdavError("trash answered HTTP 404", 404));
		const failed = await listDeletedFiles(webdav, defaults);
		expect(failed.isError).toBe(true);
	});

	it("refuses a folder outside the root", async () => {
		const { webdav } = fakeWebdav([], { trash });
		const result = await listDeletedFiles(webdav, {
			...defaults,
			folder: "../x",
		});
		expect(result.isError).toBe(true);
	});
});
