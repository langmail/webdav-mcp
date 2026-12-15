// The settings of the HTTP transport (`--http`): where it listens and the
// token a client must send. Off loopback the server is reachable by others,
// so it refuses to start without a token.

import { isLoopbackHost } from "./config.js";

export interface HttpConfig {
	authToken: string | undefined;
	host: string;
	port: number;
}

type Env = Record<string, string | undefined>;

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
const MAX_PORT = 65_535;
const DIGITS = /^\d+$/u;

/** The port from MCP_PORT, else PORT, else the default; undefined if invalid. */
function readPort(env: Env): { name: string; port: number | undefined } {
	const mcpPort = env.MCP_PORT?.trim();
	const port = env.PORT?.trim();
	const [name, raw] = mcpPort ? ["MCP_PORT", mcpPort] : ["PORT", port];
	if (!raw) {
		return { name, port: DEFAULT_PORT };
	}
	const value = Number(raw);
	return {
		name,
		port: DIGITS.test(raw) && value <= MAX_PORT ? value : undefined,
	};
}

/**
 * Reads the HTTP settings, or why the server cannot start with them. Pure:
 * the caller prints the message and exits.
 */
export function parseHttpConfig(
	env: Env
): { ok: true; config: HttpConfig } | { ok: false; message: string } {
	const host = env.MCP_HOST?.trim() || DEFAULT_HOST;
	const authToken = env.MCP_AUTH_TOKEN?.trim() || undefined;
	const { name, port } = readPort(env);
	if (port === undefined) {
		return {
			message: `webdav-mcp cannot start: ${name} must be a whole number from 0 to ${MAX_PORT}`,
			ok: false,
		};
	}
	if (!(authToken || isLoopbackHost(host))) {
		return {
			message: `webdav-mcp cannot start: MCP_HOST ${host} lets other computers reach the server, so set MCP_AUTH_TOKEN to a secret that every client must send, or listen on 127.0.0.1`,
			ok: false,
		};
	}
	return { config: { authToken, host, port }, ok: true };
}
