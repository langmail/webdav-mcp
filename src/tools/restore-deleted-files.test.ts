import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { DeletedEntry } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { MAX_BATCH } from "./organize.js";
import { restoreDeletedFiles } from "./restore-deleted-files.js";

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
	trashName: `${path.split("/").at(-1)}.d${Date.parse(when) / 1000}`,
	...extra,
});

const lease = deleted("/Documents/Lease 2024.pdf", "2026-12-12T10:00:00.000Z");
const notes = deleted("/Documents/Lease notes.md", "2026-12-12T10:00:01.000Z");
const old = deleted("/Work/Old", "2026-12-01T10:00:00.000Z", {
	isFolder: true,
});

const tree = () => [entry("/Documents/"), entry("/Work/")];

describe("restore_deleted_files", () => {
	it("puts back only the items asked for, where they were", async () => {
		const { listed, webdav, writes } = fakeWebdav(tree(), {
			trash: [lease, notes, old],
		});
		const result = await restoreDeletedFiles(webdav, {
			paths: ["/Documents/Lease 2024.pdf", "Work/Old"],
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toEqual({
			counts: { restored: 2 },
			results: [
				{ kind: "pdf", path: "/Documents/Lease 2024.pdf", status: "restored" },
				{ kind: "folder", path: "/Work/Old", status: "restored" },
			],
		});
		expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
			"RESTORE /Documents/Lease 2024.pdf",
			"RESTORE /Work/Old",
		]);
		expect(listed).toContain("/Documents/Lease 2024.pdf");
		const left = await webdav.listTrash();
		expect(left.status === "ok" && left.entries).toEqual([notes]);
	});

	it("takes a bare name when only one deleted item has it", async () => {
		const { webdav } = fakeWebdav(tree(), { trash: [lease, notes] });
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["lease 2024.PDF"] })
		);
		expect(result.results).toEqual([
			{ kind: "pdf", path: "/Documents/Lease 2024.pdf", status: "restored" },
		]);
	});

	it("restores the newest deletion of a path deleted twice", async () => {
		const older = deleted(
			"/Documents/Lease 2024.pdf",
			"2026-11-01T10:00:00.000Z"
		);
		const { webdav } = fakeWebdav(tree(), { trash: [older, lease] });
		await restoreDeletedFiles(webdav, { paths: ["/Documents/Lease 2024.pdf"] });
		const left = await webdav.listTrash();
		expect(left.status === "ok" && left.entries).toEqual([older]);
	});

	it("offers the options when several deleted items have the name", async () => {
		const other = deleted(
			"/Archive/Lease 2024.pdf",
			"2026-10-01T10:00:00.000Z"
		);
		const { webdav, writes } = fakeWebdav([...tree(), entry("/Archive/")], {
			trash: [lease, other],
		});
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["Lease 2024.pdf"] })
		);
		expect(result.results).toEqual([
			{
				note: expect.stringContaining("pass the path of the one to restore"),
				options: [
					{
						deleted: "2026-12-12T10:00:00.000Z",
						kind: "pdf",
						path: "/Documents/Lease 2024.pdf",
					},
					{
						deleted: "2026-10-01T10:00:00.000Z",
						kind: "pdf",
						path: "/Archive/Lease 2024.pdf",
					},
				],
				path: "/Lease 2024.pdf",
				status: "not_found",
			},
		]);
		expect(writes).toEqual([]);
	});

	it("lists deleted items with the same name when the path is wrong", async () => {
		const { webdav } = fakeWebdav(tree(), { trash: [lease] });
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["/Docs/Lease 2024.pdf"] })
		);
		expect(result.results[0]).toMatchObject({
			options: [{ path: "/Documents/Lease 2024.pdf" }],
			status: "not_found",
		});
		const none = parse(
			await restoreDeletedFiles(webdav, { paths: ["/Docs/Rent.pdf"] })
		);
		expect(none.results[0]).toMatchObject({
			note: expect.stringContaining("list_deleted_files"),
			status: "not_found",
		});
		expect(none.results[0].options).toBeUndefined();
	});

	it("never replaces what is at the path, nor restores under a renamed copy", async () => {
		const { webdav, writes } = fakeWebdav(
			[...tree(), entry("/Documents/Lease 2024.pdf", undefined, 42)],
			{ trash: [lease] }
		);
		const result = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Documents/Lease 2024.pdf"],
			})
		);
		expect(result.results).toEqual([
			{
				existing: { kind: "file", path: "/Documents/Lease 2024.pdf", size: 42 },
				kind: "pdf",
				note: expect.stringContaining("rename_file"),
				path: "/Documents/Lease 2024.pdf",
				status: "conflict",
			},
		]);
		expect(writes).toEqual([]);
	});

	it("never restores into the top folder when its folder is gone", async () => {
		const { webdav, writes } = fakeWebdav([], { trash: [lease] });
		const result = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Documents/Lease 2024.pdf"],
			})
		);
		expect(result.results[0]).toMatchObject({
			note: expect.stringContaining("create_folder"),
			status: "failed",
		});
		expect(writes).toEqual([]);
	});

	it("is safe to call again, and with the same item twice in one call", async () => {
		const { webdav } = fakeWebdav(tree(), { trash: [lease] });
		const first = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Documents/Lease 2024.pdf", "Documents/Lease 2024.pdf"],
			})
		);
		expect(first.counts).toEqual({ already_there: 1, restored: 1 });
		const again = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Documents/Lease 2024.pdf"],
			})
		);
		expect(again.results).toEqual([
			{
				note: expect.stringContaining("earlier call"),
				path: "/Documents/Lease 2024.pdf",
				status: "already_there",
			},
		]);
	});

	it("reports a refused restore per path and goes on", async () => {
		const { webdav } = fakeWebdav(tree(), { trash: [lease, old] });
		const restore = webdav.restoreFromTrash;
		webdav.restoreFromTrash = (item) =>
			item === lease
				? Promise.reject(
						new WebdavError("HTTP 423. Nothing was restored.", 423)
					)
				: restore(item);
		const result = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Documents/Lease 2024.pdf", "/Work/Old"],
			})
		);
		expect(result.counts).toEqual({ failed: 1, restored: 1 });
		expect(result.results[0].note).toContain("Nothing was restored");
	});

	it("refuses a path outside the root, per path", async () => {
		const { webdav, writes } = fakeWebdav(tree(), { trash: [lease] });
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["../x.pdf"] })
		);
		expect(result.results[0]).toMatchObject({ status: "failed" });
		expect(writes).toEqual([]);
	});

	it("says the server keeps no trash, changing nothing", async () => {
		const { webdav, writes } = fakeWebdav(tree());
		const result = await restoreDeletedFiles(webdav, {
			paths: ["/Documents/Lease 2024.pdf"],
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result).note).toContain("keeps no trash");
		expect(writes).toEqual([]);
		webdav.listTrash = () => Promise.resolve({ status: "unreachable" });
		const unreachable = parse(
			await restoreDeletedFiles(webdav, { paths: ["/a.pdf"] })
		);
		expect(unreachable.note).toContain("web interface");
	});

	it("restores a deleted folder before what was deleted from it", async () => {
		const file = deleted("/Work/Old/a.txt", "2026-11-30T10:00:00.000Z");
		const { webdav } = fakeWebdav(tree(), { trash: [file, old] });
		const alone = parse(
			await restoreDeletedFiles(webdav, { paths: ["/Work/Old/a.txt"] })
		);
		expect(alone.results[0]).toMatchObject({
			note: expect.stringContaining("Restore /Work/Old first"),
			status: "failed",
		});
		const both = parse(
			await restoreDeletedFiles(webdav, {
				paths: ["/Work/Old/a.txt", "/Work/Old"],
			})
		);
		expect(both.results.map((r: { path: string }) => r.path)).toEqual([
			"/Work/Old/a.txt",
			"/Work/Old",
		]);
		expect(both.counts).toEqual({ restored: 2 });
	});

	it("never reports a wrong path as already there when deleted items have its name", async () => {
		const other = deleted(
			"/Archive/Lease 2024.pdf",
			"2026-10-01T10:00:00.000Z"
		);
		const { webdav } = fakeWebdav(
			[...tree(), entry("/Archive/"), entry("/Lease 2024.pdf")],
			{ trash: [lease, other] }
		);
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["Lease 2024.pdf"] })
		);
		expect(result.results[0]).toMatchObject({ status: "not_found" });
		expect(result.results[0].options).toHaveLength(2);
	});

	it("takes /name as a path in the top folder, not a bare name", async () => {
		const { webdav, writes } = fakeWebdav(tree(), { trash: [lease] });
		const result = parse(
			await restoreDeletedFiles(webdav, { paths: ["/Lease 2024.pdf"] })
		);
		expect(result.results[0]).toMatchObject({ status: "not_found" });
		expect(writes).toEqual([]);
	});

	it("caps the batch", () => {
		expect(MAX_BATCH).toBe(100);
	});
});
