import { describe, expect, it } from "vitest";
import { kindOf, kindPatterns } from "./kinds.js";

const file = (name: string, contentType?: string) => ({
	contentType,
	isFolder: false,
	name,
});

describe("kindOf", () => {
	it("calls a folder a folder whatever its name", () => {
		expect(kindOf({ isFolder: true, name: "photos.zip" })).toBe("folder");
	});

	it.each([
		["Invoice 2025.PDF", "pdf"],
		["Lease.docx", "document"],
		["Budget.xlsx", "spreadsheet"],
		["export.csv", "spreadsheet"],
		["Q3.pptx", "presentation"],
		["IMG_2041.HEIC", "image"],
		["song.flac", "audio"],
		["clip.mov", "video"],
		["backup.tar.gz", "archive"],
		["notes.md", "text"],
	])("reads %s from its extension as %s", (name, kind) => {
		expect(kindOf(file(name))).toBe(kind);
	});

	it("lets the extension win over the content type", () => {
		expect(kindOf(file("data.csv", "text/plain"))).toBe("spreadsheet");
	});

	it("falls back to the content type", () => {
		expect(kindOf(file("scan", "application/pdf"))).toBe("pdf");
		expect(kindOf(file("photo", "image/jpeg; charset=binary"))).toBe("image");
		expect(kindOf(file("table", "text/csv"))).toBe("spreadsheet");
		expect(kindOf(file("readme", "text/plain"))).toBe("text");
		expect(
			kindOf(
				file(
					"report",
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document"
				)
			)
		).toBe("document");
	});

	it("calls the rest other", () => {
		expect(kindOf(file("program.exe", "application/octet-stream"))).toBe(
			"other"
		);
		expect(kindOf(file(".bashrc"))).toBe("other");
	});
});

describe("kindPatterns", () => {
	it("gives the extensions and content types of a kind", () => {
		const image = kindPatterns("image");
		expect(image.extensions).toContain("jpg");
		expect(image.contentTypes).toEqual([{ exact: false, value: "image/" }]);
		expect(kindPatterns("pdf").contentTypes).toEqual([
			{ exact: true, value: "application/pdf" },
		]);
	});
});
