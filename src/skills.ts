// The skill this server ships (`skills/webdav-files/SKILL.md`), served through
// the MCP skills extension (io.modelcontextprotocol/skills) to clients that
// use it. The SDK marks the extension experimental, so everything that
// touches it stays in this module.
//
// Like the server instructions, the skill names only the tools registered at
// the user's access level: each `##` section ends its heading block with a
// `<!-- tools: a, b -->` line, and a section is dropped unless every tool it
// names is registered. Clients without skills see it at most as a resource
// they do not read on their own, so it holds only
// judgment that spans several calls; every rule a single call needs stays in
// the tool descriptions.

import { readFileSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/server";
import {
	memorySkillFiles,
	SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";

const SKILL_NAME = "webdav-files";

// The skills folder sits one folder above both src/ and dist/, and ships in
// the npm package (`files` in package.json).
const SOURCE = readFileSync(
	new URL(`../skills/${SKILL_NAME}/SKILL.md`, import.meta.url),
	"utf8"
);

const SECTION_START = /^(?=## )/mu;
const TOOLS_MARKER = /^<!-- tools: (?<tools>[a-z_, ]+) -->\n\n?/mu;

/** The skill's SKILL.md for a server that registered `tools`. */
function skillFor(tools: ReadonlySet<string>): string {
	const [head = "", ...sections] = SOURCE.split(SECTION_START);
	const kept = sections.flatMap((section) => {
		const marker = TOOLS_MARKER.exec(section);
		if (!marker) {
			throw new Error(
				`${SKILL_NAME} skill: a section has no <!-- tools: --> line: ${section.split("\n")[0]}`
			);
		}
		const needs = (marker.groups?.tools ?? "").split(",").map((t) => t.trim());
		return needs.every((t) => tools.has(t))
			? [section.replace(TOOLS_MARKER, "")]
			: [];
	});
	return [head, ...kept].join("").trimEnd().concat("\n");
}

/** Serves the skill for `tools` on `server`. Call before connecting. */
export async function attachSkill(
	server: McpServer,
	tools: ReadonlySet<string>
): Promise<void> {
	const catalog = await SkillsExtension.load(
		memorySkillFiles({ [`${SKILL_NAME}/SKILL.md`]: skillFor(tools) }),
		{ strict: true }
	);
	catalog.attach(server);
}
