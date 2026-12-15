// Shared by the agent evals: runs one `claude -p` turn against a webdav-mcp
// server and collects the webdav tool calls it made.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOOL_PREFIX = "mcp__webdav__";

interface Call {
	input: Record<string, unknown>;
	name: string;
	output?: string;
}

export interface Turn {
	calls: Call[];
	error?: string;
	/** The session, to continue with `ask`'s `resume`. */
	sessionId?: string;
	/** The skills the session listed at its start. */
	skills?: string[];
	/** The agent's final answer. */
	text?: string;
}

export interface AskOptions {
	/** Text added to the system prompt. */
	appendSystemPrompt?: string;
	/** A Turn's sessionId: the message continues that session. */
	resume?: string;
	/** A `--settings` file or JSON, such as answerElicitations' hook. */
	settings?: string;
}

function resultText(content: unknown): string {
	return Array.isArray(content)
		? content.map((c: { text?: string }) => c.text ?? "").join("")
		: String(content);
}

/** The final answer, or the error, from `claude -p`'s result message. */
function outcome(msg: {
	is_error?: boolean;
	result?: unknown;
	subtype?: string;
	type?: string;
}): Pick<Turn, "error" | "text"> {
	if (msg.type !== "result") {
		return {};
	}
	return msg.is_error
		? { error: String(msg.result ?? msg.subtype ?? "unknown error") }
		: { text: String(msg.result ?? "") };
}

/** The session id and the skills from `claude -p`'s init message. */
function session(msg: {
	session_id?: string;
	skills?: string[];
	subtype?: string;
	type?: string;
}): Pick<Turn, "sessionId" | "skills"> {
	return msg.type === "system" && msg.subtype === "init"
		? { sessionId: msg.session_id, skills: msg.skills ?? [] }
		: {};
}

/** The webdav tool calls, the answer and the error in `claude -p` stream-json. */
function parseStream(out: string): Turn {
	const calls = new Map<string, Call>();
	let end: Pick<Turn, "error" | "sessionId" | "skills" | "text"> = {};
	for (const line of out.split("\n").filter((l) => l.trim())) {
		const msg = JSON.parse(line);
		end = { ...end, ...session(msg), ...outcome(msg) };
		for (const part of msg.message?.content ?? []) {
			if (part.type === "tool_use" && part.name.startsWith(TOOL_PREFIX)) {
				calls.set(part.id, {
					input: part.input,
					name: part.name.slice(TOOL_PREFIX.length),
				});
			}
			const call = calls.get(part.tool_use_id);
			if (part.type === "tool_result" && call) {
				const text = resultText(part.content);
				call.output = part.is_error ? `error: ${text}` : text;
			}
		}
	}
	return { calls: [...calls.values()], ...end };
}

/**
 * One user message in a fresh session, or in `options.resume`'s, with every
 * webdav tool allowed.
 */
export function ask(
	prompt: string,
	mcpConfig: string,
	options: AskOptions = {}
): Turn {
	try {
		const out = execFileSync(
			"claude",
			[
				"-p",
				prompt,
				"--mcp-config",
				mcpConfig,
				"--strict-mcp-config",
				"--allowedTools",
				`${TOOL_PREFIX}*`,
				"--output-format",
				"stream-json",
				"--verbose",
				...(options.resume ? ["--resume", options.resume] : []),
				...(options.settings ? ["--settings", options.settings] : []),
				...(options.appendSystemPrompt
					? ["--append-system-prompt", options.appendSystemPrompt]
					: []),
			],
			{
				encoding: "utf8",
				maxBuffer: 64 * 1024 * 1024,
				stdio: ["ignore", "pipe", "pipe"],
			}
		);
		return parseStream(out);
	} catch (error) {
		// Keep the calls made before the failure, so the report shows them.
		const { status, stderr, stdout } = error as {
			status?: number;
			stderr?: string;
			stdout?: string;
		};
		let partial: Turn = { calls: [] };
		try {
			partial = parseStream(stdout ?? "");
		} catch {
			// A line cut off mid-write; the calls before it are lost.
		}
		return {
			calls: partial.calls,
			error: `exit ${status}: ${stderr ?? ""} ${(stdout ?? "").slice(-1500)}`,
		};
	}
}

/**
 * Settings for `ask` with an Elicitation hook that answers every question
 * the server asks with `action`, and `questions()`, the questions asked so
 * far: `claude -p` has no user to ask and cancels them otherwise.
 */
export function answerElicitations(action: "accept" | "decline") {
	const dir = mkdtempSync(join(tmpdir(), "webdav-mcp-eval-hook-"));
	const log = join(dir, "questions.jsonl");
	const hook = join(dir, "hook.mjs");
	const answer = {
		hookSpecificOutput: {
			action,
			...(action === "accept" && { content: {} }),
			hookEventName: "Elicitation",
		},
	};
	writeFileSync(
		hook,
		`import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(log)}, \`\${JSON.stringify(input.message)}\\n\`);
process.stdout.write(${JSON.stringify(JSON.stringify(answer))});
`
	);
	writeFileSync(log, "");
	const settings = JSON.stringify({
		hooks: {
			Elicitation: [
				{
					hooks: [{ command: `node ${JSON.stringify(hook)}`, type: "command" }],
				},
			],
		},
	});
	const questions = (): string[] =>
		readFileSync(log, "utf8")
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => JSON.parse(line) as string);
	return { questions, settings };
}

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			probe.close(() =>
				typeof address === "object" && address
					? resolve(address.port)
					: reject(new Error("no port"))
			);
		});
	});
}

/** Serves `root` with its own `rclone serve webdav`, user and password "eval". */
export async function serve(root: string, port: number) {
	const rclone = spawn(
		"rclone",
		[
			"serve",
			"webdav",
			root,
			"--addr",
			`127.0.0.1:${port}`,
			"--user",
			"eval",
			"--pass",
			"eval",
		],
		{ stdio: "ignore" }
	);
	const url = `http://127.0.0.1:${port}/`;
	const deadline = Date.now() + 10_000;
	const waitUntilUp = async (): Promise<void> => {
		const up = await fetch(url, { method: "OPTIONS" }).then(
			() => true,
			() => false
		);
		if (up) {
			return;
		}
		if (Date.now() > deadline) {
			rclone.kill();
			throw new Error("rclone serve webdav did not start");
		}
		await new Promise((r) => setTimeout(r, 200));
		await waitUntilUp();
	};
	await waitUntilUp();
	return { rclone, url };
}

/**
 * The `--mcp-config` for `server` (a built index.js) reaching `url`, with
 * `env` added to the server's environment.
 */
export const mcpConfigFor = (
	server: string,
	url: string,
	env: Record<string, string> = {}
): string =>
	JSON.stringify({
		mcpServers: {
			webdav: {
				args: [server],
				command: "node",
				env: {
					PATH: process.env.PATH ?? "",
					WEBDAV_PASSWORD: "eval",
					WEBDAV_URL: url,
					WEBDAV_USERNAME: "eval",
					...env,
				},
				type: "stdio",
			},
		},
	});
