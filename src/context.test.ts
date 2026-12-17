import { readFileSync } from "node:fs";

const agents = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
const { scripts } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { scripts: Record<string, string> };

describe("AGENTS.md", () => {
	it("names every eval script in Verify", () => {
		const evals = Object.keys(scripts)
			.filter((name) => name.startsWith("eval:"))
			.map((name) => name.slice("eval:".length));
		const missing = evals.filter(
			(name) =>
				!(agents.includes(`\`${name}\``) || agents.includes(`eval:${name}`))
		);
		expect(missing).toEqual([]);
	});
});
