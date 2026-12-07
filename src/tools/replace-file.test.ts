import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it, it as test } from "vitest";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { replaceFile } from "./replace-file.js";

const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = () =>
	fakeWebdav(
		[entry("/Notes/"), { ...entry("/Notes/meeting.md"), etag: '"v1"' }],
		{ content: { "/Notes/meeting.md": "old" } }
	);

const decoded = (bytes: Uint8Array | string | undefined): string =>
	typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);

describe("replace_file", () => {
	it("replaces the content with If-Match and returns the new ETag", async () => {
		const { content, webdav, writes } = setup();
		const result = await replaceFile(webdav, {
			etag: '"v1"',
			path: "Notes/meeting.md",
			text: "new",
		});
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(textOf(result))).toMatchObject({
			etag: '"saved"',
			path: "/Notes/meeting.md",
			size: 3,
		});
		expect(decoded(content["/Notes/meeting.md"])).toBe("new");
		expect(writes[0]?.headers.get("if-match")).toBe('"v1"');
	});

	it("accepts the ETag without its quotes", async () => {
		const { content, webdav, writes } = setup();
		const result = await replaceFile(webdav, {
			etag: "v1",
			path: "/Notes/meeting.md",
			text: "new",
		});
		expect(result.isError).toBeFalsy();
		expect(decoded(content["/Notes/meeting.md"])).toBe("new");
		expect(writes[0]?.headers.get("if-match")).toBe('"v1"');
	});

	it("replaces it with a local file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-replace-"));
		const local = join(dir, "meeting.md");
		writeFileSync(local, "from disk");
		const { content, webdav } = setup();
		const result = await replaceFile(webdav, {
			etag: '"v1"',
			localFile: local,
			path: "/Notes/meeting.md",
		});
		expect(result.isError).toBeFalsy();
		expect(decoded(content["/Notes/meeting.md"])).toBe("from disk");
	});

	it("refuses, writing nothing, when the file changed since it was read", async () => {
		const { content, webdav, writes } = setup();
		const result = await replaceFile(webdav, {
			etag: '"v0"',
			path: "/Notes/meeting.md",
			text: "new",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Nothing was written");
		expect(textOf(result)).toContain("read_file");
		expect(content["/Notes/meeting.md"]).toBe("old");
		expect(writes).toEqual([]);
	});

	it("refuses when the server answers 412 to If-Match", async () => {
		const { webdav } = setup();
		const raced = {
			...webdav,
			// The listing still shows the old ETag; the file changed since.
			propfind: async (path: string, depth: 0 | 1) => {
				const entries = await webdav.propfind(path, depth);
				return entries.map((e) => ({ ...e, etag: undefined }));
			},
		};
		const result = await replaceFile(raced, {
			etag: '"v0"',
			path: "/Notes/meeting.md",
			text: "new",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Nothing was written");
	});

	it("refuses a missing file, a folder and two sources", async () => {
		const { webdav, writes } = setup();
		const missing = await replaceFile(webdav, {
			etag: '"v1"',
			path: "/Notes/new.md",
			text: "x",
		});
		expect(textOf(missing)).toContain("save_file");
		const folder = await replaceFile(webdav, {
			etag: '"v1"',
			path: "/Notes",
			text: "x",
		});
		expect(textOf(folder)).toContain("is a folder");
		const both = await replaceFile(webdav, {
			etag: '"v1"',
			localFile: "/tmp/x",
			path: "/Notes/meeting.md",
			text: "x",
		});
		expect(textOf(both)).toContain("exactly one");
		expect([missing, folder, both].every((r) => r.isError)).toBe(true);
		expect(writes).toEqual([]);
	});
});

test("sends a weak ETag as a strong one, which If-Match can match", async () => {
	const { content, webdav, writes } = fakeWebdav(
		[{ ...entry("/a.md"), etag: 'W/"v1"' }],
		{ content: { "/a.md": "old" } }
	);
	await replaceFile(webdav, { etag: 'W/"v1"', path: "/a.md", text: "new" });
	expect(writes[0]?.headers.get("if-match")).toBeNull();
	expect(content["/a.md"]).not.toBe("old");
});
