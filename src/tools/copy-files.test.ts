import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { copyFiles } from "./copy-files.js";
import { entry, fakeWebdav } from "./fake-webdav.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = (transferStatus?: Record<string, number>) =>
	fakeWebdav(
		[
			entry("/Contracts/"),
			entry("/Contracts/lease.pdf", undefined, 50),
			entry("/Contracts/2024/"),
			entry("/Contracts/2024/old.pdf"),
			entry("/Shared/"),
			entry("/Shared/nda.pdf", undefined, 9),
			entry("/nda.pdf", undefined, 30),
		],
		{ content: { "/Contracts/lease.pdf": "lease" }, transferStatus }
	);

describe("copy_files", () => {
	it("copies files, a folder and a renamed copy, keeping the originals", async () => {
		const { content, webdav, writes } = setup();
		const result = await copyFiles(webdav, {
			files: [
				{ path: "/Contracts/lease.pdf" },
				{ name: "Contracts 2024", path: "/Contracts/2024" },
				{ name: "lease-draft.pdf", path: "Contracts/lease.pdf" },
			],
			folder: "/Shared",
		});
		expect(parse(result)).toEqual({
			counts: { copied: 3 },
			folder: "/Shared",
			results: [
				{
					path: "/Contracts/lease.pdf",
					status: "copied",
					to: "/Shared/lease.pdf",
				},
				{
					path: "/Contracts/2024",
					status: "copied",
					to: "/Shared/Contracts 2024",
				},
				{
					path: "/Contracts/lease.pdf",
					status: "copied",
					to: "/Shared/lease-draft.pdf",
				},
			],
		});
		expect(writes.map((w) => [w.method, w.headers.get("overwrite")])).toEqual([
			["COPY", "F"],
			["COPY", "F"],
			["COPY", "F"],
		]);
		expect(content["/Shared/lease-draft.pdf"]).toBe("lease");
		expect(content["/Contracts/lease.pdf"]).toBe("lease");
		expect(
			await webdav.propfind("/Shared/Contracts 2024/old.pdf", 0)
		).toHaveLength(1);
	});

	it("reports a conflict, naming the file there, and copies nothing for it", async () => {
		const { webdav, writes } = setup();
		const result = parse(
			await copyFiles(webdav, {
				files: [{ path: "/nda.pdf" }, { path: "/missing.pdf" }],
				folder: "/Shared",
			})
		);
		expect(result.results).toEqual([
			{
				existing: { kind: "file", path: "/Shared/nda.pdf", size: 9 },
				note: expect.stringContaining("may be an earlier copy"),
				path: "/nda.pdf",
				status: "conflict",
				to: "/Shared/nda.pdf",
			},
			{
				note: expect.stringContaining("list_folder"),
				path: "/missing.pdf",
				status: "not_found",
			},
		]);
		expect(writes).toHaveLength(0);
	});

	it("notes that a repeat call finds its earlier copy", async () => {
		const { webdav, writes } = setup();
		const args = {
			files: [{ path: "/Contracts/lease.pdf" }],
			folder: "/Shared",
		};
		await copyFiles(webdav, args);
		const again = parse(await copyFiles(webdav, args));
		expect(again.results[0]).toMatchObject({
			note: expect.stringContaining("probably an earlier copy"),
			status: "conflict",
		});
		expect(writes).toHaveLength(1);
	});

	it("asks for a new name to copy a file into its own folder", async () => {
		const { webdav } = setup();
		const result = parse(
			await copyFiles(webdav, {
				files: [{ path: "/Shared/nda.pdf" }],
				folder: "/Shared",
			})
		);
		expect(result.results[0]).toMatchObject({
			note: expect.stringContaining("pass a new name"),
			status: "conflict",
		});
	});

	it("reports a folder the server copied only part of as failed", async () => {
		const { webdav } = setup({ "/Contracts/2024": 207 });
		const result = parse(
			await copyFiles(webdav, {
				files: [{ path: "/Contracts/2024" }],
				folder: "/Shared",
			})
		);
		expect(result.results[0]).toMatchObject({
			note: expect.stringContaining("only part of this folder"),
			status: "failed",
		});
	});

	it("notes that an existing folder may be an earlier copy", async () => {
		const { webdav } = setup();
		const args = { files: [{ path: "/Contracts/2024" }], folder: "/Shared" };
		await copyFiles(webdav, args);
		const again = parse(await copyFiles(webdav, args));
		expect(again.results[0]).toMatchObject({
			existing: { kind: "folder", path: "/Shared/2024" },
			note: expect.stringContaining("may be an earlier copy"),
			status: "conflict",
		});
	});

	it("refuses a missing target folder, naming create_folder", async () => {
		const { webdav, writes } = setup();
		const result = await copyFiles(webdav, {
			files: [{ path: "/nda.pdf" }],
			folder: "/Archive",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("create_folder");
		expect(writes).toHaveLength(0);
	});
});
