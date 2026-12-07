import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { createFolder } from "./create-folder.js";
import { entry, fakeWebdav } from "./fake-webdav.js";

const parse = (result: CallToolResult) =>
	JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: CallToolResult): string =>
	(result.content[0] as { text: string }).text;

const setup = () =>
	fakeWebdav([entry("/Projects/"), entry("/Projects/plan.txt")]);

describe("create_folder", () => {
	it("creates a folder", async () => {
		const { webdav, writes } = setup();
		const result = await createFolder(webdav, { path: "Projects/2027" });
		expect(parse(result)).toEqual({
			created: ["/Projects/2027"],
			path: "/Projects/2027",
		});
		expect(writes.map((w) => w.method)).toEqual(["MKCOL"]);
	});

	it("creates the missing folders above it", async () => {
		const { webdav } = setup();
		const result = await createFolder(webdav, {
			path: "/Projects/2027/Q1/Plans",
		});
		expect(parse(result)).toEqual({
			created: [
				"/Projects/2027",
				"/Projects/2027/Q1",
				"/Projects/2027/Q1/Plans",
			],
			path: "/Projects/2027/Q1/Plans",
		});
		const again = await webdav.propfind("/Projects/2027/Q1/Plans", 0);
		expect(again[0]?.isFolder).toBe(true);
	});

	it("says so when the folder exists, so a repeat call is safe", async () => {
		const { webdav, writes } = setup();
		await createFolder(webdav, { path: "/Projects/2027" });
		const result = await createFolder(webdav, { path: "/Projects/2027" });
		expect(result.isError).toBeFalsy();
		expect(parse(result)).toEqual({
			created: [],
			note: "/Projects/2027 already exists. Nothing was created.",
			path: "/Projects/2027",
		});
		expect(writes).toHaveLength(1);
	});

	it("refuses a path that is a file or goes through one", async () => {
		const { webdav } = setup();
		const file = await createFolder(webdav, { path: "/Projects/plan.txt" });
		expect(file.isError).toBe(true);
		expect(textOf(file)).toContain("is a file, not a folder");
		const through = await createFolder(webdav, {
			path: "/Projects/plan.txt/sub",
		});
		expect(through.isError).toBe(true);
		expect(textOf(through)).toContain("/Projects/plan.txt is a file");
	});

	it("says the root exists", async () => {
		const { webdav } = setup();
		expect(parse(await createFolder(webdav, { path: "/" }))).toMatchObject({
			created: [],
		});
	});

	it("refuses a path out of the root", async () => {
		const { webdav } = setup();
		const result = await createFolder(webdav, { path: "../x" });
		expect(result.isError).toBe(true);
	});
});
