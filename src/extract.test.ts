import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { docxText, looksLikeText, pdfPages, xlsxSheets } from "./extract.js";

const fixture = (name: string): Uint8Array =>
	new Uint8Array(
		readFileSync(new URL(`../test-fixtures/${name}`, import.meta.url))
	);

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
