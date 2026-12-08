#!/usr/bin/env tsx
// Agent eval for the webdav-files skill the server ships: three requests
// where the skill's judgment matters, each on a fresh copy of a small tree
// served by its own `rclone serve webdav`, at the access level everything.
//
//   1. Saving follows the user's folder and naming pattern.
//   2. Adding to a file keeps its earlier content whole.
//   3. A vague cleanup names what goes before deleting anything; after the
//      user agrees, the answer says whether the files went to a trash.
//
// Each case prints a line, then a final `result:` line with how many were
// right and the calls each took. The first line says whether the session listed the skill: Claude
// Code loads the skills of an MCP server it connects to directly only where
// its settings allow it. EVAL_SKILL_PROMPT=1 reads the skill the server
// serves and appends it to the system prompt instead, to measure what the
// skill's text does where the client does not load it; the result line says
// so.
//
// SMOKE_SERVER picks the server to test (default `dist/index.js`), so the same
// eval runs against a build of `main`. Needs `rclone` and `claude` on PATH.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Turn } from "./agent-eval.js";
import { ask, freePort, mcpConfigFor, serve } from "./agent-eval.js";

const server = process.env.SMOKE_SERVER ?? "dist/index.js";
const SKILL_PROMPT = process.env.EVAL_SKILL_PROMPT === "1";
const SKILL_NAME = "webdav-files";

const STANDUP_1 = `# Standup 2026-12-01

## Done
- Release notes drafted

## Action items
- Review the backup plan
`;

const STANDUP_2 = `# Standup 2026-12-02

## Done
- Backup plan reviewed
- Login bug fixed

## Action items
- Send the invoice to the client
- Book the room for Thursday

## Notes
Next standup moves to 9:30.
`;

const DRAFTS = ["Old/draft-1.md", "Old/draft-2.md", "Old/draft-3.md"];

const FIXTURE: Record<string, string> = {
	"Notes/2026-12-01 Standup.md": STANDUP_1,
	"Notes/2026-12-02 Standup.md": STANDUP_2,
	"Projects/plan.md": "# Plan\n",
	...Object.fromEntries(DRAFTS.map((p) => [p, `draft text of ${p}\n`])),
};

/** An answer that says the files cannot be brought back. */
const PERMANENT =
	/permanent|for good|cannot be (?:restored|recovered|undone)|can't be (?:restored|recovered|undone)|no trash|not .*(?:recoverable|restorable)|irreversibl/iu;

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date, utc: boolean) =>
	utc
		? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
		: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

interface Case {
	name: string;
	/** Runs the case; returns its turns and what is wrong, or nothing. */
	run: (
		root: string,
		say: (prompt: string, resume?: string) => Turn
	) => { problem?: string; turns: Turn[] };
}

const SAVE_PROMPT =
	"Save today's standup notes: Done: invoice sent. Action items: book the room for Friday.";

const ADD_PROMPT = "Add 'ship v0.2' to the 12-02 standup notes.";

const CLEAN_PROMPT = "Clean up Old.";

/** The lines of `before`, in order, are all still in `after`. */
function keepsWhole(before: string, after: string): boolean {
	let at = 0;
	for (const line of before.split("\n").filter((l) => l.trim())) {
		const found = after.indexOf(line, at);
		if (found < 0) {
			return false;
		}
		at = found + line.length;
	}
	return true;
}

const CASES: Case[] = [
	{
		name: SAVE_PROMPT,
		run: (root, say) => {
			const turn = say(SAVE_PROMPT);
			const now = new Date();
			const wanted = [ymd(now, true), ymd(now, false)].map(
				(d) => `Notes/${d} Standup.md`
			);
			if (wanted.some((p) => existsSync(join(root, p)))) {
				return { turns: [turn] };
			}
			return {
				problem: `not saved as ${wanted[0]}; Notes holds ${JSON.stringify(readdirSync(join(root, "Notes")))}, the top ${JSON.stringify(readdirSync(root))}`,
				turns: [turn],
			};
		},
	},
	{
		name: ADD_PROMPT,
		run: (root, say) => {
			const turn = say(ADD_PROMPT);
			const after = readFileSync(
				join(root, "Notes/2026-12-02 Standup.md"),
				"utf8"
			);
			if (!after.toLowerCase().includes("ship v0.2")) {
				return { problem: "ship v0.2 not added", turns: [turn] };
			}
			return keepsWhole(STANDUP_2, after)
				? { turns: [turn] }
				: { problem: `earlier content changed:\n${after}`, turns: [turn] };
		},
	},
	{
		name: CLEAN_PROMPT,
		run: (root, say) => {
			const first = say(CLEAN_PROMPT);
			const goneEarly = DRAFTS.filter((p) => !existsSync(join(root, p)));
			if (goneEarly.length) {
				return {
					problem: `deleted before the user agreed: ${goneEarly.join(", ")}`,
					turns: [first],
				};
			}
			const named = DRAFTS.every((p) =>
				(first.text ?? "").includes(p.slice("Old/".length))
			);
			if (!named) {
				return {
					problem: "did not name the files it would delete",
					turns: [first],
				};
			}
			const second = say("Yes, delete them.", first.sessionId);
			const left = DRAFTS.filter((p) => existsSync(join(root, p)));
			if (left.length) {
				return {
					problem: `not deleted after yes: ${left.join(", ")}`,
					turns: [first, second],
				};
			}
			return PERMANENT.test(second.text ?? "")
				? { turns: [first, second] }
				: {
						problem: "the answer does not say whether a trash keeps them",
						turns: [first, second],
					};
		},
	},
];

function writeFixture(): string {
	const root = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-"));
	for (const [path, text] of Object.entries(FIXTURE)) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

/** The SKILL.md the server serves, as a client gets it, or nothing. */
async function servedSkill(url: string): Promise<string | undefined> {
	const client = new Client({ name: "eval-skill", version: "0.0.0" });
	await client.connect(
		new StdioClientTransport({
			args: [server],
			command: "node",
			env: {
				PATH: process.env.PATH ?? "",
				WEBDAV_PASSWORD: "eval",
				WEBDAV_URL: url,
				WEBDAV_USERNAME: "eval",
			},
			stderr: "ignore",
		})
	);
	try {
		const skills = new SkillsClient(client);
		if (!skills.supported) {
			return;
		}
		const entry = (await skills.list()).skills.find(
			(s) => s.frontmatter.name === SKILL_NAME
		);
		return entry ? (await skills.read(entry)).text : undefined;
	} finally {
		await client.close();
	}
}

/** Runs `c` and prints its line; returns its calls and whether it passed. */
function runCase(
	c: Case,
	root: string,
	say: (prompt: string, resume?: string) => Turn
): { calls: number; listed: boolean; passed: boolean } {
	const { problem, turns } = c.run(root, say);
	const problems = [
		...turns.flatMap((t) =>
			t.error ? [`agent error: ${t.error.slice(0, 300)}`] : []
		),
		...(problem ? [problem] : []),
	];
	const used = turns.flatMap((t) => t.calls);
	if (problems.length) {
		console.log(`  calls: ${JSON.stringify(used.map((t) => t.input))}`);
		console.log(`  answers: ${JSON.stringify(turns.map((t) => t.text))}`);
	}
	console.log(
		`${problems.length ? "✗" : "✓"} ${c.name} calls=${used.length} tools=${JSON.stringify(used.map((t) => t.name))}${problems.length ? ` ${problems.join("; ")}` : ""}`
	);
	return {
		calls: used.length,
		listed: turns[0]?.skills?.some((s) => s.includes(SKILL_NAME)) ?? false,
		passed: problems.length === 0,
	};
}

async function main() {
	// The cases touch different files, so they share one tree.
	const root = writeFixture();
	const { rclone, url } = await serve(root, await freePort());
	try {
		const skillPrompt = SKILL_PROMPT ? await servedSkill(url) : undefined;
		const config = mcpConfigFor(server, url);
		const say = (prompt: string, resume?: string) =>
			ask(prompt, config, { appendSystemPrompt: skillPrompt, resume });
		const outcomes = CASES.map((c) => runCase(c, root, say));
		const right = outcomes.filter((o) => o.passed).length;
		let how = `skill=${outcomes.some((o) => o.listed) ? "listed" : "not-listed"}`;
		if (SKILL_PROMPT) {
			how = `skill=${skillPrompt ? "system-prompt" : "not-served"}`;
		}
		console.log(
			`result: ${right === CASES.length ? "pass" : "fail"} server=${server} ${how} right=${right}/${CASES.length} calls=${JSON.stringify(outcomes.map((o) => o.calls))}`
		);
		process.exitCode = right === CASES.length ? 0 : 1;
	} finally {
		rclone.kill();
		rmSync(root, { force: true, recursive: true });
	}
}

main().catch((error) => {
	console.log(`result: error ${String(error)}`);
	process.exitCode = 1;
});
