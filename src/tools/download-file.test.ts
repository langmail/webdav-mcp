import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { downloadFile } from "./download-file.js";
import { entry, fakeWebdav } from "./fake-webdav.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const PDF = "%PDF-1.4 invoice";

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-download-"));
	const { webdav } = fakeWebdav(
		[
			entry("/Invoices/"),
			entry("/Invoices/2025-03.pdf", undefined, PDF.length),
		],
		{ content: { "/Invoices/2025-03.pdf": PDF } }
	);
	return { dir, webdav };
}

describe("download_file", () => {
	it("saves into a local folder under the file's name, returning path and size only", async () => {
		const { dir, webdav } = setup();
		const result = await downloadFile(webdav, {
			localPath: dir,
			path: "Invoices/2025-03.pdf",
		});
		expect(result.isError).toBeFalsy();
		const local = join(dir, "2025-03.pdf");
		expect(parse(result)).toEqual({
			localPath: local,
			path: "/Invoices/2025-03.pdf",
			size: PDF.length,
		});
		expect(result.content).toHaveLength(1);
		expect(readFileSync(local, "utf8")).toBe(PDF);
	});

	it("saves to a full local file path", async () => {
		const { dir, webdav } = setup();
		const local = join(dir, "march.pdf");
		await downloadFile(webdav, {
			localPath: local,
			path: "/Invoices/2025-03.pdf",
		});
		expect(readFileSync(local, "utf8")).toBe(PDF);
	});

	it.each([
		["folder", true],
		["file path", false],
	])("never replaces a local file, given its %s", async (_, asFolder) => {
		const { dir, webdav } = setup();
		const local = join(dir, "2025-03.pdf");
		writeFileSync(local, "mine");
		const result = await downloadFile(webdav, {
			localPath: asFolder ? dir : local,
			path: "/Invoices/2025-03.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("already exists");
		expect(readFileSync(local, "utf8")).toBe("mine");
	});

	it.each([
		["nope/a.pdf", "does not exist on this computer"],
		["~/.ssh/authorized_keys", "hidden file or folder"],
		["Downloads", "not an absolute path"],
	])("refuses the local path %s", async (raw, hint) => {
		const { dir, webdav } = setup();
		const localPath = raw.startsWith("nope") ? join(dir, raw) : raw;
		const result = await downloadFile(webdav, {
			localPath,
			path: "/Invoices/2025-03.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain(hint);
		expect(existsSync(join(dir, "nope"))).toBe(false);
	});

	it("refuses a folder or a missing file on the server", async () => {
		const { dir, webdav } = setup();
		const folder = await downloadFile(webdav, {
			localPath: dir,
			path: "/Invoices",
		});
		expect(textOf(folder)).toContain("is a folder");
		const missing = await downloadFile(webdav, {
			localPath: dir,
			path: "/Invoices/nope.pdf",
		});
		expect(textOf(missing)).toContain("does not exist");
	});

	it("keeps nothing when the download breaks off", async () => {
		const { dir, webdav } = setup();
		const broken = {
			...webdav,
			request: () =>
				Promise.resolve(
					new Response(
						new ReadableStream({
							pull(controller) {
								controller.enqueue(new TextEncoder().encode("%PDF"));
								controller.error(new Error("connection reset"));
							},
						})
					)
				),
		};
		const result = await downloadFile(broken, {
			localPath: dir,
			path: "/Invoices/2025-03.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("broke off");
		expect(existsSync(join(dir, "2025-03.pdf"))).toBe(false);
	});
});
