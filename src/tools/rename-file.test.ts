import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { renameFile } from "./rename-file.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = () =>
	fakeWebdav([
		entry("/Contracts/"),
		entry("/Contracts/scan001.pdf", "2026-12-01T10:00:00.000Z", 40),
		entry("/Contracts/lease.pdf"),
		entry("/Misc/"),
		entry("/Misc/a.txt"),
	]);

describe("rename_file", () => {
	it("renames a file in its folder", async () => {
		const { webdav, writes } = setup();
		const result = await renameFile(webdav, {
			name: "2025 Lease.pdf",
			path: "Contracts/scan001.pdf",
		});
		expect(parse(result)).toMatchObject({
			name: "2025 Lease.pdf",
			path: "/Contracts/2025 Lease.pdf",
			size: 40,
		});
		expect(writes).toEqual([
			expect.objectContaining({
				destination: "/Contracts/2025 Lease.pdf",
				method: "MOVE",
				path: "/Contracts/scan001.pdf",
			}),
		]);
		expect(writes[0]?.headers.get("overwrite")).toBe("F");
	});

	it("renames a folder with what is in it", async () => {
		const { webdav } = setup();
		await renameFile(webdav, { name: "Old stuff", path: "/Misc" });
		expect(await webdav.propfind("/Old stuff/a.txt", 0)).toHaveLength(1);
	});

	it("refuses a name that exists, changing nothing", async () => {
		const { webdav, writes } = setup();
		const result = await renameFile(webdav, {
			name: "lease.pdf",
			path: "/Contracts/scan001.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("/Contracts/lease.pdf already exists");
		expect(writes).toHaveLength(0);
	});

	it("says so on a repeat call", async () => {
		const { webdav, writes } = setup();
		const args = { name: "2025 Lease.pdf", path: "/Contracts/scan001.pdf" };
		await renameFile(webdav, args);
		const again = await renameFile(webdav, args);
		expect(again.isError).toBeFalsy();
		expect(parse(again).note).toContain("renamed by an earlier call");
		expect(writes).toHaveLength(1);
	});

	it("says a file already has the name", async () => {
		const { webdav, writes } = setup();
		const result = await renameFile(webdav, {
			name: "lease.pdf",
			path: "/Contracts/lease.pdf",
		});
		expect(parse(result).note).toContain("already has that name");
		expect(writes).toHaveLength(0);
	});

	it("says a missing file does not exist", async () => {
		const { webdav } = setup();
		const result = await renameFile(webdav, {
			name: "b.txt",
			path: "/Misc/missing.txt",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("list_folder");
	});
});
