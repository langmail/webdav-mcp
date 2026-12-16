import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { describe, expect, it } from "vitest";
import type { AccessLevel } from "./access.js";
import { allows } from "./access.js";
import { createServer } from "./server.js";
import { createWebdav } from "./webdav.js";

const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/gu;
const SKILL = /skill/iu;
const HEADING = /^## .*/gmu;
const FINDING = "## Finding the file the user means";
const SAVING = "## Saving where the user would";
const BACK = "## Bringing files back";
const RESTORE = "## Putting deleted files back";
const SECTIONS_AT: Record<AccessLevel, string[]> = {
	everything: [
		FINDING,
		SAVING,
		"## Changing a file",
		"## Deleting",
		BACK,
		RESTORE,
		"## Sharing",
		"## Stopping sharing",
		"## Making links",
		"## Sharing with people",
	],
	"no-delete": [FINDING, SAVING, BACK, RESTORE],
	"read-only": [FINDING, BACK],
};
const LEVELS: readonly AccessLevel[] = ["read-only", "no-delete", "everything"];

async function connect(level: AccessLevel): Promise<Client> {
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "0.0.0" });
	await (await createServer(level, createWebdav({}))).connect(serverSide);
	await client.connect(clientSide);
	return client;
}

/** The skills a client gets at `level`, each read and checked. */
async function servedSkills(level: AccessLevel) {
	const skills = new SkillsClient(await connect(level));
	const { skills: entries } = await skills.list();
	return await Promise.all(
		entries.map(async (entry) => ({
			file: await skills.read(entry),
			name: entry.frontmatter.name,
		}))
	);
}

describe("the webdav-files skill", () => {
	it.each(LEVELS)("names only the tools registered at %s", async (level) => {
		const served = await servedSkills(level);
		expect(served.map((s) => s.name)).toEqual(["webdav-files"]);
		const [{ file }] = served as [(typeof served)[number]];
		expect(file.verified).toBe(true);
		const named = new Set(file.body?.match(TOOL_NAME));
		for (const name of named) {
			expect(allows(level, name)).toBe(true);
		}
		expect(file.body).not.toContain("<!--");
	});

	it.each(Object.entries(SECTIONS_AT) as [AccessLevel, string[]][])(
		"serves the sections whose tools %s offers",
		async (level, sections) => {
			const [served] = await servedSkills(level);
			expect(served?.file.body?.match(HEADING)).toEqual(sections);
		}
	);

	it("is not mentioned where clients without skills look", async () => {
		const client = await connect("everything");
		const { tools } = await client.listTools();
		for (const text of [
			client.getInstructions() ?? "",
			...tools.map((t) => JSON.stringify(t)),
		]) {
			expect(text).not.toMatch(SKILL);
		}
	});
});
