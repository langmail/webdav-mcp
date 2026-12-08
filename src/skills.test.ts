import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { describe, expect, it } from "vitest";
import type { AccessLevel } from "./access.js";
import { allows, TOOL_ACCESS } from "./access.js";
import { createServer } from "./server.js";
import { skillFor } from "./skills.js";
import { createWebdav } from "./webdav.js";

const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/gu;
const SKILL = /skill/iu;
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

	it("keeps every section when every tool is registered", () => {
		const all = skillFor(new Set(Object.keys(TOOL_ACCESS)));
		expect(all.match(/^## /gmu)).toHaveLength(4);
	});

	it("keeps only the finding section at read-only", () => {
		const tools = new Set(
			Object.keys(TOOL_ACCESS).filter((t) => allows("read-only", t))
		);
		expect(skillFor(tools).match(/^## .*/gmu)).toEqual([
			"## Finding the file the user means",
		]);
	});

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
