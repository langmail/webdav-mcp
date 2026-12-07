import { describe, expect, it } from "vitest";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { listFolder, PAGE_SIZE } from "./list-folder.js";

const textOf = (result: { content: unknown[] }): string =>
	(result.content[0] as { text: string }).text;

const tree = [
	entry("/Documents/"),
	entry("/Documents/Invoices/"),
	entry("/Documents/b.pdf", "2025-01-02T00:00:00.000Z", 12_345),
	entry("/Documents/a 10.txt", "2025-01-01T00:00:00.000Z"),
	entry("/Documents/a 9.txt", "2025-01-01T00:00:00.000Z"),
	entry("/Documents/Invoices/x.pdf", "2025-01-01T00:00:00.000Z"),
];

describe("list_folder", () => {
	it("lists one folder's entries, folders first, then by name", async () => {
		const { webdav } = fakeWebdav(tree);
		const result = await listFolder(webdav, {
			offset: 0,
			folder: "Documents/",
		});
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(textOf(result))).toEqual({
			entries: [
				{ kind: "folder", name: "Invoices", path: "/Documents/Invoices" },
				{
					kind: "text",
					modified: "2025-01-01T00:00:00.000Z",
					name: "a 9.txt",
					path: "/Documents/a 9.txt",
					size: 100,
				},
				{
					kind: "text",
					modified: "2025-01-01T00:00:00.000Z",
					name: "a 10.txt",
					path: "/Documents/a 10.txt",
					size: 100,
				},
				{
					kind: "pdf",
					modified: "2025-01-02T00:00:00.000Z",
					name: "b.pdf",
					path: "/Documents/b.pdf",
					size: 12_345,
				},
			],
			folder: "/Documents",
			total: 4,
		});
	});

	it("pages through a large folder", async () => {
		const many = Array.from({ length: PAGE_SIZE + 5 }, (_, i) =>
			entry(`/Big/file ${String(i).padStart(3, "0")}.txt`)
		);
		const { webdav } = fakeWebdav([entry("/Big/"), ...many]);
		const first = JSON.parse(
			textOf(await listFolder(webdav, { offset: 0, folder: "/Big" }))
		);
		expect(first.entries).toHaveLength(PAGE_SIZE);
		expect(first.next_offset).toBe(PAGE_SIZE);
		expect(first.note).toContain(`offset ${PAGE_SIZE}`);
		const second = JSON.parse(
			textOf(await listFolder(webdav, { offset: PAGE_SIZE, folder: "/Big" }))
		);
		expect(second.entries.map((e: { name: string }) => e.name)).toEqual([
			"file 200.txt",
			"file 201.txt",
			"file 202.txt",
			"file 203.txt",
			"file 204.txt",
		]);
		expect(second.next_offset).toBeUndefined();
		expect(second.note).toBeUndefined();
	});

	it("says when the folder is empty past the offset", async () => {
		const { webdav } = fakeWebdav(tree);
		const result = JSON.parse(
			textOf(await listFolder(webdav, { offset: 50, folder: "/Documents" }))
		);
		expect(result.entries).toEqual([]);
		expect(result.note).toContain("past the last of 4 entries");
	});

	it("sends a file to its folder", async () => {
		const { webdav } = fakeWebdav(tree);
		const result = await listFolder(webdav, {
			offset: 0,
			folder: "/Documents/b.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("List its folder /Documents instead");
	});

	it("passes on the server's error for a missing folder", async () => {
		const { webdav } = fakeWebdav(tree);
		const result = await listFolder(webdav, { offset: 0, folder: "/Nope" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("does not exist");
	});

	it("refuses a path out of the root before asking the server", async () => {
		const { listed, webdav } = fakeWebdav(tree);
		const result = await listFolder(webdav, { offset: 0, folder: "/../x" });
		expect(result.isError).toBe(true);
		expect(listed).toEqual([]);
	});
});
