import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { deleteFiles } from "./delete-files.js";
import { entry, fakeWebdav } from "./fake-webdav.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);

const setup = (
	options: { transferStatus?: Record<string, number>; trash?: boolean } = {}
) =>
	fakeWebdav(
		[
			entry("/Old/"),
			entry("/Old/draft 1.md"),
			entry("/Old/draft 2.md"),
			entry("/Old/final.md"),
			entry("/Temp/"),
			entry("/Temp/a.txt"),
		],
		options
	);

describe("delete_files", () => {
	it("deletes files and a folder with what is in it, per path", async () => {
		const { listed, webdav, writes } = setup();
		const result = await deleteFiles(webdav, {
			paths: ["Old/draft 1.md", "/Old/draft 2.md", "/Temp", "/Old/missing.md"],
		});
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toMatchObject({
			counts: { deleted: 3, not_found: 1 },
			deleted_to: "permanently_deleted",
			results: [
				{ kind: "file", path: "/Old/draft 1.md", status: "deleted" },
				{ kind: "file", path: "/Old/draft 2.md", status: "deleted" },
				{ kind: "folder", path: "/Temp", status: "deleted" },
				{ path: "/Old/missing.md", status: "not_found" },
			],
		});
		expect(parse(result).note).toContain("gone for good");
		expect(writes.map((w) => w.path)).toEqual([
			"/Old/draft 1.md",
			"/Old/draft 2.md",
			"/Temp",
		]);
		listed.length = 0;
		await webdav.propfind("/Old/final.md", 0);
		await expect(webdav.propfind("/Temp/a.txt", 0)).rejects.toThrow();
	});

	it("says the files went to the trash when the server keeps one", async () => {
		const { webdav } = setup({ trash: true });
		const result = await deleteFiles(webdav, { paths: ["/Old/final.md"] });
		expect(parse(result)).toMatchObject({ deleted_to: "trash" });
		expect(parse(result).note).toContain("restore");
	});

	it("refuses the root folder and reports a failed or partial delete", async () => {
		const { webdav } = setup({
			transferStatus: { "/Old/final.md": 423, "/Temp": 207 },
		});
		const result = await deleteFiles(webdav, {
			paths: ["/", "..", "/Old/final.md", "/Temp"],
		});
		expect(parse(result)).toMatchObject({
			counts: { failed: 4 },
			results: [
				{ path: "/", status: "failed" },
				{ path: "..", status: "failed" },
				{ path: "/Old/final.md", status: "failed" },
				{ kind: "folder", path: "/Temp", status: "failed" },
			],
		});
		expect(parse(result).results[3].note).toContain("only part");
		// Nothing was deleted, so nothing is said about a trash.
		expect(parse(result).deleted_to).toBeUndefined();
	});
});
