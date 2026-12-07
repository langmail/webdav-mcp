import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { moveFiles } from "./move-files.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = (failing?: string[]) =>
	fakeWebdav(
		[
			entry("/Receipts/"),
			entry("/Receipts/2025-01 Coffee.pdf"),
			entry("/Receipts/2025-02 Books.pdf"),
			entry("/Receipts/Old/"),
			entry("/Receipts/Old/2019.pdf"),
			entry("/Tax 2025/"),
			entry("/Tax 2025/2025-02 Books.pdf", undefined, 7),
			entry("/notes.txt"),
		],
		{ failing }
	);

describe("move_files", () => {
	it("moves many files and a folder with what is in it, without replacing anything", async () => {
		const { webdav, writes } = setup();
		const result = await moveFiles(webdav, {
			folder: "Tax 2025",
			paths: [
				"/Receipts/2025-01 Coffee.pdf",
				"/Receipts/Old",
				"/Receipts/2025-02 Books.pdf",
				"/Receipts/missing.pdf",
			],
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toEqual({
			counts: { conflict: 1, moved: 2, not_found: 1 },
			folder: "/Tax 2025",
			results: [
				{
					path: "/Receipts/2025-01 Coffee.pdf",
					status: "moved",
					to: "/Tax 2025/2025-01 Coffee.pdf",
				},
				{ path: "/Receipts/Old", status: "moved", to: "/Tax 2025/Old" },
				{
					existing: {
						kind: "file",
						path: "/Tax 2025/2025-02 Books.pdf",
						size: 7,
					},
					path: "/Receipts/2025-02 Books.pdf",
					status: "conflict",
					to: "/Tax 2025/2025-02 Books.pdf",
				},
				{ path: "/Receipts/missing.pdf", status: "not_found" },
			],
		});
		expect(writes.every((w) => w.headers.get("overwrite") === "F")).toBe(true);
		expect(writes.map((w) => w.method)).toEqual(["MOVE", "MOVE"]);
		const moved = await webdav.propfind("/Tax 2025/Old/2019.pdf", 0);
		expect(moved).toHaveLength(1);
		// The conflicting file stays where it was.
		expect(
			await webdav.propfind("/Receipts/2025-02 Books.pdf", 0)
		).toHaveLength(1);
	});

	it("reports already_there on a repeat call and moves nothing more", async () => {
		const { webdav, writes } = setup();
		const args = {
			folder: "/Tax 2025",
			paths: ["/Receipts/2025-01 Coffee.pdf"],
		};
		await moveFiles(webdav, args);
		const again = parse(await moveFiles(webdav, args));
		expect(again.results[0]).toMatchObject({ status: "already_there" });
		expect(writes).toHaveLength(1);
	});

	it("says a path already in the folder is already there", async () => {
		const { webdav, writes } = setup();
		const result = parse(
			await moveFiles(webdav, {
				folder: "/Tax 2025",
				paths: ["/Tax 2025/2025-02 Books.pdf"],
			})
		);
		expect(result.results[0]).toMatchObject({ status: "already_there" });
		expect(writes).toHaveLength(0);
	});

	it("refuses a missing target folder, naming create_folder", async () => {
		const { webdav, writes } = setup();
		const result = await moveFiles(webdav, {
			folder: "/Tax 2026",
			paths: ["/notes.txt"],
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("create_folder");
		expect(writes).toHaveLength(0);
	});

	it("refuses a target that is a file", async () => {
		const { webdav } = setup();
		const result = await moveFiles(webdav, {
			folder: "/notes.txt",
			paths: ["/Receipts/2025-01 Coffee.pdf"],
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("is a file, not a folder");
	});

	it("reports a failed path and goes on with the rest", async () => {
		const { webdav } = setup(["/notes.txt"]);
		const result = parse(
			await moveFiles(webdav, {
				folder: "/Tax 2025",
				paths: ["../outside.txt", "/", "/Receipts/2025-01 Coffee.pdf"],
			})
		);
		expect(result.results.map((r: { status: string }) => r.status)).toEqual([
			"failed",
			"failed",
			"moved",
		]);
		expect(result.results[0].note).toContain("leads out of the WebDAV folder");
	});

	it("reports a conflict when the server refuses to overwrite", async () => {
		const { webdav } = setup();
		await webdav.request("COPY", "/notes.txt", {
			destination: "/Tax 2025/notes.txt",
		});
		// As if the file appeared after the look-up: only the MOVE sees it.
		const { propfind } = webdav;
		webdav.propfind = (path, depth) =>
			path === "/Tax 2025/notes.txt"
				? Promise.reject(new WebdavError("missing (404)", 404))
				: propfind(path, depth);
		const result = parse(
			await moveFiles(webdav, { folder: "/Tax 2025", paths: ["/notes.txt"] })
		);
		expect(result.results[0]).toEqual({
			path: "/notes.txt",
			status: "conflict",
			to: "/Tax 2025/notes.txt",
		});
		expect(await webdav.propfind("/notes.txt", 0)).toHaveLength(1);
	});
});
