import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { saveFile } from "./save-file.js";

const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = () =>
	fakeWebdav([entry("/Notes/"), entry("/Notes/old.md"), entry("/a.txt")], {
		content: { "/Notes/old.md": "old" },
	});

describe("save_file", () => {
	it("saves text as a new file and returns it with its ETag", async () => {
		const { content, webdav, writes } = setup();
		const result = await saveFile(webdav, {
			path: "Notes/2026-12-07.md",
			text: "# Meeting\n- Budget approved\n",
		});
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(textOf(result))).toMatchObject({
			etag: '"saved"',
			kind: "text",
			path: "/Notes/2026-12-07.md",
			size: 28,
		});
		expect(
			new TextDecoder().decode(content["/Notes/2026-12-07.md"] as Uint8Array)
		).toBe("# Meeting\n- Budget approved\n");
		expect(writes[0]?.headers.get("if-none-match")).toBe("*");
	});

	it("uploads a local file, with its length", async () => {
		const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-save-"));
		const local = join(dir, "scan.pdf");
		writeFileSync(local, "%PDF-1.4 scan");
		const { content, webdav, writes } = setup();
		const result = await saveFile(webdav, {
			localFile: local,
			path: "/Notes/scan.pdf",
		});
		expect(result.isError).toBeFalsy();
		expect(
			Buffer.from(content["/Notes/scan.pdf"] as Uint8Array).toString()
		).toBe("%PDF-1.4 scan");
		expect(writes[0]?.headers.get("content-length")).toBe("13");
	});

	it("refuses to replace an existing file, naming replace_file", async () => {
		const { content, webdav, writes } = setup();
		const result = await saveFile(webdav, {
			path: "/Notes/old.md",
			text: "new",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("replace_file");
		expect(content["/Notes/old.md"]).toBe("old");
		expect(writes).toEqual([]);
	});

	it("refuses when the server reports the file appeared (412)", async () => {
		const { webdav } = setup();
		const raced = {
			...webdav,
			// The file is missing when listed, there when PUT.
			propfind: (path: string, depth: 0 | 1) =>
				path === "/Notes/new.md"
					? webdav.propfind("/missing", depth)
					: webdav.propfind(path, depth),
		};
		await saveFile(webdav, { path: "/Notes/new.md", text: "first" });
		const result = await saveFile(raced, { path: "/Notes/new.md", text: "x" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("replace_file");
	});

	it("refuses a missing folder, naming create_folder", async () => {
		const { webdav, writes } = setup();
		const result = await saveFile(webdav, {
			path: "/Reports/q1.md",
			text: "x",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("create_folder");
		expect(writes).toEqual([]);
	});

	it("refuses a path that is a folder or inside a file", async () => {
		const { webdav } = setup();
		const folder = await saveFile(webdav, { path: "/Notes", text: "x" });
		expect(textOf(folder)).toContain("is a folder");
		const inFile = await saveFile(webdav, { path: "/a.txt/b.txt", text: "x" });
		expect(textOf(inFile)).toContain("is a file, not a folder");
	});

	it("needs exactly one of text and localFile", async () => {
		const { webdav } = setup();
		const results = await Promise.all(
			[
				{ path: "/Notes/x.md" },
				{ localFile: "/tmp/x", path: "/Notes/x.md", text: "x" },
			].map((args) => saveFile(webdav, args))
		);
		for (const result of results) {
			expect(result.isError).toBe(true);
			expect(textOf(result)).toContain("exactly one of text");
		}
	});

	it.each([
		["/nonexistent/scan.pdf", "is not a file"],
		["scan.pdf", "not an absolute path"],
		["~/.ssh/id_ed25519", "hidden file or folder"],
	])("refuses the local file %s", async (localFile, hint) => {
		const { webdav, writes } = setup();
		const result = await saveFile(webdav, { localFile, path: "/Notes/x" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain(hint);
		expect(writes).toEqual([]);
	});

	it("puts a local file given a folder under its own name", async () => {
		const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-save-"));
		const local = join(dir, "scan.pdf");
		writeFileSync(local, "%PDF");
		const { content, webdav } = setup();
		const result = await saveFile(webdav, { localFile: local, path: "Notes" });
		expect(JSON.parse(textOf(result))).toMatchObject({
			path: "/Notes/scan.pdf",
		});
		expect(content["/Notes/scan.pdf"]).toBeDefined();
	});

	it("refuses a local file reached through a link into a hidden folder", async () => {
		const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-save-"));
		mkdirSync(join(dir, ".ssh"));
		writeFileSync(join(dir, ".ssh", "id_ed25519"), "key");
		symlinkSync(join(dir, ".ssh"), join(dir, "keys"));
		const { webdav, writes } = setup();
		const result = await saveFile(webdav, {
			localFile: join(dir, "keys", "id_ed25519"),
			path: "/Notes/key",
		});
		expect(textOf(result)).toContain("hidden file or folder");
		expect(writes).toEqual([]);
	});
});
