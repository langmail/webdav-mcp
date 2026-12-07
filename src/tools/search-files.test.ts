import { describe, expect, it } from "vitest";
import type { SearchQuery } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { MAX_WALK_REQUESTS, searchFiles, searchWhere } from "./search-files.js";

const textOf = (result: { content: unknown[] }): string =>
	(result.content[0] as { text: string }).text;

const tree = [
	entry("/Documents/"),
	entry("/Documents/Invoices/"),
	entry("/Documents/Invoices/Invoice 2025-01.pdf", "2025-01-15T09:00:00.000Z"),
	entry("/Documents/Invoices/invoice-2024-11.pdf", "2024-11-20T09:00:00.000Z"),
	entry("/Documents/Invoices/Invoice new year.pdf", "2026-01-01T00:00:00.000Z"),
	entry("/Documents/Notes.txt", "2025-09-01T08:00:00.000Z"),
	entry("/Work/"),
	entry("/Work/Alpha/"),
	entry("/Work/Alpha/INVOICES 2025-09.pdf", "2025-09-30T15:00:00.000Z"),
	entry("/Work/Alpha/Meeting notes.md", "2026-12-05T16:00:00.000Z"),
	entry("/Work/Alpha/beach.jpg", "2025-08-02T17:00:00.000Z"),
	entry("/Work/undated.txt"),
];

const defaults = { folder: "/", limit: 25, sort: "newest" as const };

async function search(
	args: Partial<Parameters<typeof searchFiles>[1]>,
	webdav = fakeWebdav(tree).webdav
) {
	const result = await searchFiles(webdav, { ...defaults, ...args });
	return {
		...result,
		json: result.isError ? undefined : JSON.parse(textOf(result)),
	};
}

const paths = (json: { matches: { path: string }[] }) =>
	json.matches.map((m) => m.path);

describe("search_files by walking the folders", () => {
	it("finds files by every name word in any case, with dates from and before", async () => {
		const { json } = await search({
			modified_after: "2025-01-01",
			modified_before: "2026-01-01",
			name: "Invoice",
		});
		expect(paths(json)).toEqual([
			"/Work/Alpha/INVOICES 2025-09.pdf",
			"/Documents/Invoices/Invoice 2025-01.pdf",
		]);
		expect(json.searched).toBe("all 5 folders in /, subfolders included");
		expect(json.total).toBe(2);
		expect(json.note).toBeUndefined();
	});

	it("says what to try when nothing matches", async () => {
		const { json } = await search({ name: "lease" });
		expect(json.matches).toEqual([]);
		expect(json.note).toContain("look around with list_folder");
	});

	it("answers what was saved most recently, files only", async () => {
		const { json } = await search({ limit: 1 });
		expect(json.matches).toEqual([
			{
				kind: "text",
				modified: "2026-12-05T16:00:00.000Z",
				name: "Meeting notes.md",
				path: "/Work/Alpha/Meeting notes.md",
				size: 100,
			},
		]);
		expect(json.note).toContain("Showing the 1 newest of 8 matches");
	});

	it("sorts oldest first with undated files last, or by name", async () => {
		const oldest = await search({ folder: "/Work", sort: "oldest" });
		expect(paths(oldest.json)).toEqual([
			"/Work/Alpha/beach.jpg",
			"/Work/Alpha/INVOICES 2025-09.pdf",
			"/Work/Alpha/Meeting notes.md",
			"/Work/undated.txt",
		]);
		const byName = await search({ folder: "/Work", sort: "name" });
		expect(byName.json.matches.map((m: { name: string }) => m.name)).toEqual([
			"beach.jpg",
			"INVOICES 2025-09.pdf",
			"Meeting notes.md",
			"undated.txt",
		]);
	});

	it("filters by kind, and finds folders only with kind folder", async () => {
		expect(paths((await search({ kind: "image" })).json)).toEqual([
			"/Work/Alpha/beach.jpg",
		]);
		expect(
			paths((await search({ kind: "folder", name: "invoice" })).json)
		).toEqual(["/Documents/Invoices"]);
	});

	it("stops after the request limit and names the folders it did not reach", async () => {
		const folders = Array.from({ length: MAX_WALK_REQUESTS + 20 }, (_, i) =>
			entry(`/Many/f${String(i).padStart(3, "0")}/`)
		);
		const { listed, webdav } = fakeWebdav([entry("/Many/"), ...folders]);
		const { json } = await search({}, webdav);
		expect(listed).toHaveLength(MAX_WALK_REQUESTS);
		expect(json.searched).toBe(`${MAX_WALK_REQUESTS} folders, not all of them`);
		expect(json.note).toContain(
			`the search stopped after ${MAX_WALK_REQUESTS} folders`
		);
		expect(json.note).toContain("call search_files again with it as folder");
		expect(json.not_searched).toHaveLength(10);
		// "/" and "/Many" take two of the requests.
		expect(json.not_searched[0]).toBe("/Many/f098");
	});

	it("names a subfolder it could not read", async () => {
		const { webdav } = fakeWebdav(tree, { failing: ["/Work/Alpha"] });
		const { json } = await search({}, webdav);
		expect(json.not_searched).toEqual(["/Work/Alpha"]);
		expect(json.note).toContain("could not be read");
		expect(json.searched).toBe(
			"4 of the 5 folders in /; the rest could not be read"
		);
	});

	it("refuses a date range that cannot match before searching", async () => {
		const fake = fakeWebdav(tree);
		const result = await search(
			{ modified_after: "2026-01-01", modified_before: "2025-01-01" },
			fake.webdav
		);
		expect(result.isError).toBe(true);
		expect(fake.listed).toEqual([]);
	});

	it("says when the folder is a file or missing", async () => {
		const file = await search({ folder: "/Documents/Notes.txt" });
		expect(file.isError).toBe(true);
		expect(textOf(file)).toContain("is a file, not a folder");
		const missing = await search({ folder: "/Nope" });
		expect(textOf(missing)).toContain("does not exist");
	});
});

describe("search_files with the server's SEARCH", () => {
	it("asks once with the filters, then checks the results again", async () => {
		const queries: SearchQuery[] = [];
		const { listed, webdav } = fakeWebdav(tree, {
			search: (query) => {
				queries.push(query);
				// The server's LIKE matched "invoice_" loosely; the local check drops it.
				return Promise.resolve([
					entry("/Work/Alpha/INVOICES 2025-09.pdf", "2025-09-30T15:00:00.000Z"),
					entry("/Work/Alpha/invoiceX.jpg", "2025-09-01T00:00:00.000Z"),
				]);
			},
		});
		const { json } = await search(
			{ folder: "/Work", kind: "pdf", limit: 5, name: "invoice" },
			webdav
		);
		expect(listed).toEqual([]);
		expect(paths(json)).toEqual(["/Work/Alpha/INVOICES 2025-09.pdf"]);
		expect(json.searched).toContain("with the server's search");
		expect(json.note).toBeUndefined();
		expect(queries).toHaveLength(1);
		expect(queries[0]?.folder).toBe("/Work");
		expect(queries[0]?.limit).toBe(6);
		expect(queries[0]?.orderby).toContain("<d:descending/>");
		expect(queries[0]?.where).toContain("<d:literal>%invoice%</d:literal>");
		expect(queries[0]?.where).toContain("<d:literal>%.pdf</d:literal>");
	});

	it("says more match when the server returns more than the limit", async () => {
		const { webdav } = fakeWebdav(tree, {
			search: () =>
				Promise.resolve([
					entry("/a.txt", "2025-01-03T00:00:00.000Z"),
					entry("/b.txt", "2025-01-02T00:00:00.000Z"),
				]),
		});
		const { json } = await search({ limit: 1 }, webdav);
		expect(paths(json)).toEqual(["/a.txt"]);
		expect(json.note).toContain("Showing the 1 newest matches; more match");
	});

	it("keeps only results inside the searched folder", async () => {
		const { webdav } = fakeWebdav(tree, {
			search: () =>
				Promise.resolve([
					entry("/Work/a.txt", "2025-01-03T00:00:00.000Z"),
					entry("/Workshop/b.txt", "2025-01-02T00:00:00.000Z"),
					entry("/c.txt", "2025-01-01T00:00:00.000Z"),
				]),
		});
		expect(paths((await search({ folder: "/Work" }, webdav)).json)).toEqual([
			"/Work/a.txt",
		]);
	});

	it("says what to try when nothing matches", async () => {
		const { webdav } = fakeWebdav(tree, { search: () => Promise.resolve([]) });
		const { json } = await search({ name: "lease" }, webdav);
		expect(json.matches).toEqual([]);
		expect(json.note).toContain("without modified_after and modified_before");
	});

	it("walks the folders when SEARCH fails", async () => {
		const { listed, webdav } = fakeWebdav(tree, {
			search: () => Promise.reject(new WebdavError("HTTP 500", 500)),
		});
		const { json } = await search({ name: "meeting" }, webdav);
		expect(listed.length).toBeGreaterThan(0);
		expect(paths(json)).toEqual(["/Work/Alpha/Meeting notes.md"]);
	});
});

describe("searchWhere", () => {
	it("builds one condition per filter, in whole UTC seconds", () => {
		expect(
			searchWhere({
				after: Date.parse("2025-01-01T00:00:00.500Z"),
				before: undefined,
				kind: undefined,
				words: ["a&b"],
			})
		).toBe(
			"<d:and><d:not><d:is-collection/></d:not><d:like><d:prop><d:displayname/></d:prop><d:literal>%a&amp;b%</d:literal></d:like><d:gte><d:prop><d:getlastmodified/></d:prop><d:literal>2025-01-01T00:00:00Z</d:literal></d:gte></d:and>"
		);
	});

	it("rounds the upper bound up, so the server never drops a file the local check keeps", () => {
		expect(
			searchWhere({
				after: undefined,
				before: Date.parse("2025-01-01T12:00:00.500Z"),
				kind: undefined,
				words: [],
			})
		).toContain(
			"<d:lt><d:prop><d:getlastmodified/></d:prop><d:literal>2025-01-01T12:00:01Z</d:literal></d:lt>"
		);
	});

	it("asks for folders alone with kind folder", () => {
		expect(
			searchWhere({
				after: undefined,
				before: undefined,
				kind: "folder",
				words: [],
			})
		).toBe("<d:is-collection/>");
	});
});
