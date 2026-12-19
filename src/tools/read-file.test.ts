import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { ZipInputFile } from "fflate";
import { unzipSync, Zip, ZipPassThrough, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createServer } from "../server.js";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { MAX_CHARS, MAX_IMAGE_BYTES, readFile } from "./read-file.js";

const fixture = (name: string): Uint8Array =>
	new Uint8Array(
		readFileSync(new URL(`../../test-fixtures/${name}`, import.meta.url))
	);

const metaOf = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const contentOf = (result: CallToolResult): string | undefined =>
	(result.content[1] as { text?: string } | undefined)?.text;

const BOMB_BYTES = 300 * 1024 * 1024;
/**
 * `file` with one more entry, `bomb`, that inflates to 300 MB: a zip bomb.
 * `bomb` is those 300 MB of zeros, deflated to about 300 KB.
 */
function withBomb(file: Uint8Array, bomb: Uint8Array): Uint8Array {
	const parts: Uint8Array[] = [];
	const zip = new Zip((error, chunk) => {
		if (error) {
			throw error;
		}
		parts.push(chunk);
	});
	for (const [name, data] of Object.entries(unzipSync(file))) {
		const passThrough = new ZipPassThrough(name);
		zip.add(passThrough);
		passThrough.push(data, true);
	}
	// Already deflated, so fflate only stores it; nothing checks the CRC first.
	const bombEntry: ZipInputFile = {
		compression: 8,
		crc: 0,
		filename: "customXml/item9.xml",
		size: BOMB_BYTES,
	};
	zip.add(bombEntry);
	bombEntry.ondata?.(null, bomb, true);
	zip.end();
	return Buffer.concat(parts);
}

const FIRST_PAGE = /^--- Page 1 ---\nINVOICE 2025-03/u;

const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");

function setup(extra: Record<string, Uint8Array | string> = {}) {
	const content: Record<string, Uint8Array | string> = {
		"/Docs/Budget.xlsx": fixture("budget.xlsx"),
		"/Docs/Lease.docx": fixture("lease.docx"),
		"/Docs/Makefile": "all:\n\techo hi\n",
		"/Docs/blob": new Uint8Array([0x00, 0x01, 0x02]),
		"/Docs/invoice.pdf": fixture("invoice.pdf"),
		"/Docs/notes.txt": `${lines}\n`,
		"/Docs/photo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		...extra,
	};
	const entries = [
		entry("/Docs/"),
		...Object.entries(content).map(([path, body]) => ({
			...entry(path, "2025-03-31T10:00:00.000Z", body.length),
			etag: '"propfind-etag"',
		})),
	];
	return fakeWebdav(entries, { content });
}

describe("read_file", () => {
	it("returns a text file with its kind, size, modified time and listed ETag", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, { path: "Docs/notes.txt" });
		expect(result.isError).toBeFalsy();
		expect(metaOf(result)).toEqual({
			// PROPFIND's, not GET's, which a gzipping server changes.
			etag: '"propfind-etag"',
			kind: "text",
			lines: { from: 1, to: 10, total: 10 },
			modified: "2025-03-31T10:00:00.000Z",
			name: "notes.txt",
			path: "/Docs/notes.txt",
			size: lines.length + 1,
		});
		expect(contentOf(result)).toBe(lines);
	});

	it("reads a line range", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, {
			from: 3,
			path: "/Docs/notes.txt",
			to: 4,
		});
		expect(contentOf(result)).toBe("line 3\nline 4");
		expect(metaOf(result).lines).toEqual({ from: 3, to: 4, total: 10 });
		expect(metaOf(result).next_from).toBeUndefined();
	});

	it("caps the output and says how to read on", async () => {
		const long = Array.from({ length: 2000 }, (_, i) =>
			`${i + 1}`.padEnd(99, ".")
		).join("\n");
		const { webdav } = setup({ "/Docs/long.txt": long });
		const first = await readFile(webdav, { path: "/Docs/long.txt" });
		const text = contentOf(first) ?? "";
		expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
		const meta = metaOf(first);
		expect(meta.lines.to).toBe(500);
		expect(meta.next_from).toBe(501);
		expect(meta.note).toContain("from 501");
		const second = await readFile(webdav, {
			from: meta.next_from,
			path: "/Docs/long.txt",
		});
		expect(contentOf(second)?.startsWith("501.")).toBe(true);
	});

	it("cuts a single line longer than the cap and says so", async () => {
		const { webdav } = setup({ "/Docs/min.js": "x".repeat(MAX_CHARS + 10) });
		const result = await readFile(webdav, { path: "/Docs/min.js" });
		expect(contentOf(result)).toHaveLength(MAX_CHARS);
		expect(metaOf(result).note).toContain("was cut");
	});

	it("says when from is past the end", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, {
			from: 50,
			path: "/Docs/notes.txt",
		});
		expect(result.isError).toBeFalsy();
		expect(contentOf(result)).toBeUndefined();
		expect(metaOf(result).note).toContain("past the last line, 10");
	});

	it("returns a PDF's text per page, and a page range", async () => {
		const { webdav } = setup();
		const all = await readFile(webdav, { path: "/Docs/invoice.pdf" });
		expect(metaOf(all).pages).toEqual({ from: 1, to: 2, total: 2 });
		expect(contentOf(all)).toMatch(FIRST_PAGE);
		expect(contentOf(all)).toContain("--- Page 2 ---");
		const second = await readFile(webdav, {
			from: 2,
			path: "/Docs/invoice.pdf",
		});
		expect(contentOf(second)).toContain("Total due: EUR 1,274.30");
		expect(contentOf(second)).not.toContain("INVOICE");
	});

	it("returns a Word document as text", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, { path: "/Docs/Lease.docx" });
		expect(metaOf(result).kind).toBe("document");
		expect(contentOf(result)).toContain("The rent is EUR 950 per month.");
	});

	it("returns an Excel workbook as CSV per sheet, with the line each starts on", async () => {
		const { webdav } = setup();
		const all = await readFile(webdav, { path: "/Docs/Budget.xlsx" });
		expect(metaOf(all).sheets).toEqual([
			{ line: 1, name: "Expenses" },
			{ line: 6, name: "Income" },
		]);
		expect(metaOf(all).lines).toEqual({ from: 1, to: 8, total: 8 });
		expect(contentOf(all)).toContain('"Rent, flat",950');
		const income = await readFile(webdav, {
			from: 6,
			path: "/Docs/Budget.xlsx",
		});
		expect(contentOf(income)).toBe(
			"# Sheet: Income\nSource,Amount\nSalary,4200"
		);
	});

	it("does not build a sheet that spans too many cells", async () => {
		const zip = unzipSync(fixture("budget.xlsx"));
		const sheet = Buffer.from(
			zip["xl/worksheets/sheet1.xml"] as Uint8Array
		).toString();
		zip["xl/worksheets/sheet1.xml"] = new TextEncoder().encode(
			sheet.replace(
				"</sheetData>",
				'<row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData>'
			)
		);
		const { webdav } = setup({ "/Docs/Stray.xlsx": zipSync(zip) });
		const result = await readFile(webdav, { path: "/Docs/Stray.xlsx" });
		expect(result.isError).toBeFalsy();
		expect(metaOf(result).note).toContain("too large to read here");
		expect(metaOf(result).note).toContain(
			"use download_file if it is in your tool list"
		);
	});

	it("refuses a Word or Excel zip bomb and keeps working", async () => {
		const bomb = deflateRawSync(Buffer.alloc(BOMB_BYTES), { level: 9 });
		const { webdav } = setup({
			"/Docs/Bomb.docx": withBomb(fixture("lease.docx"), bomb),
			"/Docs/Bomb.xlsx": withBomb(fixture("budget.xlsx"), bomb),
		});
		const results = [
			await readFile(webdav, { path: "/Docs/Bomb.docx" }),
			await readFile(webdav, { path: "/Docs/Bomb.xlsx" }),
		];
		for (const result of results) {
			expect(result.isError).toBeFalsy();
			expect(metaOf(result).note).toContain("too large to read here");
			expect(metaOf(result).note).toContain("download_file");
		}
		const next = await readFile(webdav, { path: "/Docs/Lease.docx" });
		expect(contentOf(next)).toContain("The rent is EUR 950 per month.");
	});

	it("decodes UTF-16 and Windows-1252 text", async () => {
		const utf16 = Buffer.concat([
			Buffer.from([0xff, 0xfe]),
			Buffer.from("Größe\r\nZeile 2", "utf16le"),
		]);
		const cp1252 = Buffer.from([
			0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x3b, 0x80,
		]);
		const { webdav } = setup({ "/Docs/a.txt": utf16, "/Docs/b.csv": cp1252 });
		expect(contentOf(await readFile(webdav, { path: "/Docs/a.txt" }))).toBe(
			"Größe\nZeile 2"
		);
		expect(contentOf(await readFile(webdav, { path: "/Docs/b.csv" }))).toBe(
			"Müller;€"
		);
	});

	it("stops at the limit when the server lists no size", async () => {
		const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
		const { webdav } = fakeWebdav([{ ...entry("/big.png"), size: undefined }], {
			content: { "/big.png": big },
		});
		const result = await readFile(webdav, { path: "/big.png" });
		expect(result.isError).toBeFalsy();
		expect(result.content).toHaveLength(1);
		expect(metaOf(result).note).toContain("download_file");
	});

	it("returns an image as image content", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, { path: "/Docs/photo.png" });
		expect(metaOf(result).kind).toBe("image");
		expect(result.content[1]).toEqual({
			data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
			mimeType: "image/png",
			type: "image",
		});
	});

	it("does not download an image over the limit", async () => {
		const { gets, webdav } = fakeWebdav([
			entry("/big.jpg", undefined, MAX_IMAGE_BYTES + 1),
		]);
		const result = await readFile(webdav, { path: "/big.jpg" });
		expect(result.isError).toBeFalsy();
		expect(metaOf(result).note).toContain("download_file");
		expect(gets).toEqual([]);
	});

	it("reads a file of unknown kind as text when it is text", async () => {
		const { gets, webdav } = setup();
		const result = await readFile(webdav, { path: "/Docs/Makefile" });
		expect(contentOf(result)).toBe("all:\n\techo hi");
		expect(gets[0]).toEqual({ path: "/Docs/Makefile", range: "bytes=0-4095" });
	});

	it("says a file has no text form, as a normal result", async () => {
		const { gets, webdav } = setup();
		const binary = await readFile(webdav, { path: "/Docs/blob" });
		expect(binary.isError).toBeFalsy();
		expect(metaOf(binary)).toMatchObject({ kind: "other", size: 3 });
		expect(metaOf(binary).note).toContain("no text form");
		expect(metaOf(binary).note).toContain("download_file");

		const { webdav: other } = fakeWebdav([entry("/Slides.pptx")]);
		const slides = await readFile(other, { path: "/Slides.pptx" });
		expect(slides.isError).toBeFalsy();
		expect(metaOf(slides).kind).toBe("presentation");
		expect(metaOf(slides).note).toContain("no text form");
		expect(gets.map((g) => g.path)).toEqual(["/Docs/blob"]);
	});

	it("reports a damaged file as an error", async () => {
		const { webdav } = setup({ "/Docs/broken.pdf": "not a pdf" });
		const result = await readFile(webdav, { path: "/Docs/broken.pdf" });
		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain(
			"could not be read as a pdf file"
		);
	});

	it("sends a folder to list_folder", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, { path: "/Docs" });
		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain(
			"list_folder"
		);
	});

	it("passes on the server's error for a missing file", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, { path: "/Docs/nope.txt" });
		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain(
			"does not exist"
		);
	});

	it("refuses a path out of the root before asking the server", async () => {
		const { listed, webdav } = setup();
		const result = await readFile(webdav, { path: "../secret.txt" });
		expect(result.isError).toBe(true);
		expect(listed).toEqual([]);
	});

	it("refuses a to before from", async () => {
		const { webdav } = setup();
		const result = await readFile(webdav, {
			from: 5,
			path: "/Docs/notes.txt",
			to: 2,
		});
		expect(result.isError).toBe(true);
	});
});

describe("read_file over HTTP", () => {
	it("never points to download_file, which HTTP does not offer", async () => {
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const { webdav } = fakeWebdav([entry("/song.mp3", undefined, 500)]);
		await (
			await createServer("everything", webdav, { localFiles: false })
		).connect(serverSide);
		const client = new Client({ name: "test", version: "0.0.0" });
		await client.connect(clientSide);
		const result = (await client.callTool({
			arguments: { path: "/song.mp3" },
			name: "read_file",
		})) as CallToolResult;
		const { tools } = await client.listTools();
		await client.close();
		expect(metaOf(result).note).toContain("no text form");
		expect(JSON.stringify(result)).not.toContain("download_file");
		const read = tools.find((t) => t.name === "read_file");
		expect(read?.description).not.toContain("download_file");
	});
});

describe("read_file with as_of", () => {
	const href = (n: number) =>
		`https://cloud.example.com/remote.php/dav/versions/alex/versions/7/${n}`;
	const notes = {
		...entry("/notes.txt", "2026-12-16T10:00:00.000Z", 3),
		etag: '"now"',
	};
	const history = [
		{ href: href(2), saved: "2026-12-14T09:00:00.000Z", size: 6 },
		{ href: href(1), saved: "2026-12-10T09:00:00.000Z", size: 5 },
	];
	const setupVersions = (versions?: typeof history) =>
		fakeWebdav([notes], {
			content: {
				"/notes.txt": "now",
				[href(1)]: "first",
				[href(2)]: "second\nline two\nline three",
			},
			...(versions && { versions: { "/notes.txt": versions } }),
		});

	it("reads the newest version saved at or before the moment, with no ETag", async () => {
		const { gets, webdav } = setupVersions(history);
		const result = await readFile(webdav, {
			as_of: "2026-12-14T12:00:00+01:00",
			path: "/notes.txt",
		});
		expect(contentOf(result)).toBe("second\nline two\nline three");
		const meta = metaOf(result);
		expect(meta).toMatchObject({
			path: "/notes.txt",
			size: 6,
			version: { saved: "2026-12-14T09:00:00.000Z" },
		});
		expect(meta).not.toHaveProperty("etag");
		expect(meta).not.toHaveProperty("modified");
		expect(gets.map((g) => g.path)).toEqual([href(2)]);
	});

	it("takes a time without an offset as UTC, and a date alone as the end of that day", async () => {
		const { webdav } = setupVersions(history);
		const before = await readFile(webdav, {
			as_of: "2026-12-14T08:59:59",
			path: "/notes.txt",
		});
		expect(contentOf(before)).toBe("first");
		const day = await readFile(webdav, {
			as_of: "2026-12-14",
			path: "/notes.txt",
		});
		expect(contentOf(day)).toBe("second\nline two\nline three");
	});

	it("reads the current content when the file has not changed since, still without an ETag", async () => {
		const { webdav } = setupVersions();
		const result = await readFile(webdav, {
			as_of: "2026-12-18T00:00:00Z",
			path: "/notes.txt",
		});
		expect(contentOf(result)).toBe("now");
		expect(metaOf(result)).toMatchObject({
			version: { saved: "2026-12-16T10:00:00.000Z" },
		});
		expect(metaOf(result)).not.toHaveProperty("etag");
	});

	it("keeps as_of in the pointer to the next part", async () => {
		const many = Array.from({ length: 3000 }, (_, i) => "x".repeat(30) + i);
		const { webdav } = fakeWebdav([notes], {
			content: { [href(2)]: many.join("\n") },
			versions: { "/notes.txt": history.slice(0, 1) },
		});
		const result = await readFile(webdav, {
			as_of: "2026-12-15",
			path: "/notes.txt",
		});
		expect(metaOf(result).note).toContain(
			'path "/notes.txt" and as_of "2026-12-15" and from'
		);
	});

	it("fails and lists the versions when the moment is older than all of them", async () => {
		const { gets, webdav } = setupVersions(history);
		const result = await readFile(webdav, {
			as_of: "2026-12-01",
			path: "/notes.txt",
		});
		expect(result.isError).toBe(true);
		const { text } = result.content[0] as { text: string };
		expect(text).toContain(
			"2026-12-14T09:00:00.000Z, 2026-12-10T09:00:00.000Z"
		);
		expect(text).toContain("2026-12-16T10:00:00.000Z");
		expect(gets).toEqual([]);
	});

	it("says in-band that a server without versions has only the current content", async () => {
		const { gets, webdav } = setupVersions();
		const result = await readFile(webdav, {
			as_of: "2026-12-12",
			path: "/notes.txt",
		});
		expect(result.isError).toBeUndefined();
		expect(metaOf(result).note).toContain("keeps no earlier versions");
		expect(gets).toEqual([]);
	});

	it("says in-band that versions cannot be reached through a URL without the account", async () => {
		const { webdav } = setupVersions(history);
		webdav.listVersions = () =>
			Promise.resolve({ status: "unreachable" as const });
		const result = await readFile(webdav, {
			as_of: "2026-12-12",
			path: "/notes.txt",
		});
		expect(result.isError).toBeUndefined();
		expect(metaOf(result).note).toContain("does not name the account");
	});

	it("names at most the oldest ten versions when the moment is older than all of them", async () => {
		const many = Array.from({ length: 25 }, (_, i) => ({
			href: href(i),
			saved: new Date(Date.UTC(2026, 11, 15, 0, 25 - i)).toISOString(),
		}));
		const { webdav } = setupVersions(many);
		const result = await readFile(webdav, {
			as_of: "2026-12-01",
			path: "/notes.txt",
		});
		const { text } = result.content[0] as { text: string };
		expect(text).toContain("keeps 25 earlier versions, the oldest 10");
		expect(text).toContain(many[24]?.saved);
		expect(text).not.toContain(many[14]?.saved);
	});

	it("fails with the server's answer when the version cannot be read", async () => {
		const { webdav } = setupVersions(history);
		webdav.getVersion = () =>
			Promise.reject(new WebdavError("answered with HTTP 404", 404));
		const result = await readFile(webdav, {
			as_of: "2026-12-15",
			path: "/notes.txt",
		});
		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain("HTTP 404");
	});

	it("does not point to download_file, which gets only the current content", async () => {
		const bin = entry("/notes.bin", "2026-12-16T10:00:00.000Z", 4);
		const { webdav } = fakeWebdav([bin], {
			content: { [href(1)]: new Uint8Array([0, 1, 2, 0]) },
			versions: {
				"/notes.bin": [
					{ href: href(1), saved: "2026-12-10T09:00:00.000Z", size: 4 },
				],
			},
		});
		const result = await readFile(webdav, {
			as_of: "2026-12-11",
			path: "/notes.bin",
		});
		expect(metaOf(result).note).toContain("no text form");
		expect(JSON.stringify(result)).not.toContain("download_file");
	});
});
