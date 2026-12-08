import { readFileSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	boundedZip,
	docxText,
	looksLikeText,
	pdfPages,
	TooLargeError,
	xlsxSheets,
} from "./extract.js";

const fixture = (name: string): Uint8Array =>
	new Uint8Array(
		readFileSync(new URL(`../test-fixtures/${name}`, import.meta.url))
	);

/** `file` with an entry of `size` zeros whose directory says it is 1 byte. */
function withLyingEntry(file: Uint8Array, size: number): Uint8Array {
	const zip = zipSync({
		...unzipSync(file),
		"customXml/item9.xml": new Uint8Array(size),
	});
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	// Each local and central header of the entry declares its inflated size.
	for (let at = 0; at < zip.length - 4; at += 1) {
		const signature = view.getUint32(at, true);
		if (signature === 0x04_03_4b_50 || signature === 0x02_01_4b_50) {
			const sizeAt = signature === 0x04_03_4b_50 ? at + 22 : at + 24;
			if (view.getUint32(sizeAt, true) === size) {
				view.setUint32(sizeAt, 1, true);
			}
		}
	}
	return zip;
}

const EOCD = 0x06_05_4b_50;

/** The offset of a zip's end of central directory record. */
function eocdOf(view: DataView): number {
	let at = view.byteLength - 22;
	while (view.getUint32(at, true) !== EOCD) {
		at -= 1;
	}
	return at;
}

/**
 * `file` with a local entry in front that its central directory leaves out:
 * a reader that walks local headers from byte 0 would inflate it.
 */
function withHiddenEntry(file: Uint8Array, name: string): Uint8Array {
	const hidden = zipSync({ [name]: new Uint8Array(1000) });
	const hiddenView = new DataView(hidden.buffer);
	const prefix = hidden.subarray(
		0,
		hiddenView.getUint32(eocdOf(hiddenView) + 16, true)
	);
	const zip = new Uint8Array(Buffer.concat([prefix, file]));
	const view = new DataView(zip.buffer);
	const eocd = eocdOf(view);
	let entry = view.getUint32(eocd + 16, true) + prefix.length;
	view.setUint32(eocd + 16, entry, true);
	for (let n = 0; n < view.getUint16(eocd + 10, true); n += 1) {
		view.setUint32(
			entry + 42,
			view.getUint32(entry + 42, true) + prefix.length,
			true
		);
		entry +=
			46 +
			view.getUint16(entry + 28, true) +
			view.getUint16(entry + 30, true) +
			view.getUint16(entry + 32, true);
	}
	return zip;
}

describe("pdfPages", () => {
	it("returns the text of each page", async () => {
		const pages = await pdfPages(fixture("invoice.pdf"));
		expect(pages).toHaveLength(2);
		expect(pages[0]).toContain("INVOICE 2025-03");
		expect(pages[1]).toContain("Total due: EUR 1,274.30");
	});

	it("rejects bytes that are not a PDF", async () => {
		await expect(pdfPages(new TextEncoder().encode("hello"))).rejects.toThrow();
	});
});

describe("docxText", () => {
	it("returns a paragraph per line", async () => {
		expect(await docxText(fixture("lease.docx"))).toBe(
			"Lease contract\nThe rent is EUR 950 per month.\nNotice period: three months."
		);
	});
});

describe("zip bombs", () => {
	it("refuses a Word or Excel file that inflates past the limit, whatever its sizes say", async () => {
		const limit = 1024 * 1024;
		await expect(
			docxText(withLyingEntry(fixture("lease.docx"), limit + 1), limit)
		).rejects.toThrow(TooLargeError);
		await expect(
			xlsxSheets(withLyingEntry(fixture("budget.xlsx"), limit + 1), limit)
		).rejects.toThrow(TooLargeError);
	});

	it("passes on only the entries it counted", () => {
		const hidden = withHiddenEntry(fixture("budget.xlsx"), "xl/bomb.xml");
		expect(Object.keys(unzipSync(boundedZip(hidden, 1024 * 1024)))).toEqual(
			Object.keys(unzipSync(fixture("budget.xlsx")))
		);
		// An entry past the count the directory's end gives, which JSZip reads.
		const extra = zipSync({
			"a.xml": new Uint8Array(10),
			"b.xml": new Uint8Array(10),
		});
		const view = new DataView(extra.buffer);
		view.setUint16(eocdOf(view) + 8, 1, true);
		view.setUint16(eocdOf(view) + 10, 1, true);
		expect(Object.keys(unzipSync(boundedZip(extra, 1024 * 1024)))).toEqual([
			"a.xml",
		]);
	});

	it("reads one that stays under the limit", async () => {
		const limit = 1024 * 1024;
		expect(
			await docxText(withLyingEntry(fixture("lease.docx"), 1000), limit)
		).toContain("The rent is EUR 950 per month.");
	});
});

describe("xlsxSheets", () => {
	it("returns each sheet as CSV under its name, quoting where needed", async () => {
		expect(await xlsxSheets(fixture("budget.xlsx"))).toEqual([
			'# Sheet: Expenses\nItem,Amount\n"Rent, flat",950\nPower,72.5',
			"# Sheet: Income\nSource,Amount\nSalary,4200",
		]);
	});
});

describe("looksLikeText", () => {
	it("accepts UTF-8, also with a character cut off at the end", () => {
		const bytes = new TextEncoder().encode("Grüße, 東京");
		expect(looksLikeText(bytes)).toBe(true);
		expect(looksLikeText(bytes.subarray(0, bytes.length - 1))).toBe(true);
	});

	it("rejects NUL bytes and invalid UTF-8", () => {
		expect(looksLikeText(new Uint8Array([0x61, 0x00, 0x62]))).toBe(false);
		expect(
			looksLikeText(new Uint8Array([0xff, 0xfe, 0x41, 0x42, 0x43, 0x44]))
		).toBe(false);
	});
});
