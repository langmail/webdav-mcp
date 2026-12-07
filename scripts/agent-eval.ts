// Shared by the agent evals: runs one `claude -p` turn against a webdav-mcp
// server and collects the webdav tool calls it made.
import { execFileSync } from "node:child_process";

const TOOL_PREFIX = "mcp__webdav__";

interface Call {
	input: Record<string, unknown>;
	name: string;
	output?: string;
}

export interface Turn {
	calls: Call[];
	error?: string;
	/** The agent's final answer. */
	text?: string;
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

/** The webdav tool calls, the answer and the error in `claude -p` stream-json. */
function parseStream(out: string): Turn {
	const calls = new Map<string, Call>();
	let end: Pick<Turn, "error" | "text"> = {};
	for (const line of out.split("\n").filter((l) => l.trim())) {
		const msg = JSON.parse(line);
		end = { ...end, ...outcome(msg) };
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

/** One user message in a fresh session, with every webdav tool allowed. */
export function ask(prompt: string, mcpConfig: string): Turn {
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
