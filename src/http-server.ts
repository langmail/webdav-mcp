// Serves MCP over stateless Streamable HTTP at /mcp (`--http`), plus
// GET /health. Loaded only with --http, so stdio never loads this stack.
// Every request to /mcp passes the Host, Origin and token checks first.

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createHttpServer } from "node:http";
import type { NodeIncomingMessageLike } from "@modelcontextprotocol/node";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { isLoopbackHost } from "./config.js";
import type { HttpConfig } from "./http-config.js";

const MCP_PATH = "/mcp";
const HEALTH_PATH = "/health";
const BEARER = /^Bearer\s+(?<token>.+)$/iu;

function send(
	res: ServerResponse,
	status: number,
	body: string,
	headers: Record<string, string> = {}
): void {
	res.writeHead(status, { "Content-Type": "text/plain", ...headers });
	res.end(body);
}

/** The hostname of a Host header, without its port; handles `[::1]:3000`. */
function hostnameOf(hostHeader: string): string {
	if (hostHeader.startsWith("[")) {
		return hostHeader.slice(1, hostHeader.indexOf("]"));
	}
	return hostHeader.split(":")[0] ?? "";
}

/** The request's path, or undefined when its target is not a URL. */
const pathnameOf = (url: string | undefined): string | undefined =>
	URL.parse(url ?? "/", "http://localhost")?.pathname;

const digest = (value: string): Buffer =>
	createHash("sha256").update(value).digest();

// Hashing first gives buffers of equal length, so timingSafeEqual never
// throws and the comparison reveals nothing about the token's length.
function hasToken(req: IncomingMessage, expected: string): boolean {
	const token = req.headers.authorization?.match(BEARER)?.groups?.token;
	return (
		token !== undefined && timingSafeEqual(digest(token), digest(expected))
	);
}

/** Answers a request to /mcp that fails a check; true when it did. */
function rejected(
	req: IncomingMessage,
	res: ServerResponse,
	config: HttpConfig
): boolean {
	// A web page whose domain was rebound to 127.0.0.1 reaches a loopback
	// server with its own name in Host. A token stops such a page too, and a
	// reverse proxy in front forwards its public name, so only without one.
	if (
		!config.authToken &&
		isLoopbackHost(config.host) &&
		!isLoopbackHost(hostnameOf(req.headers.host ?? ""))
	) {
		send(res, 403, "Forbidden: Host not allowed");
		return true;
	}
	// MCP clients send no Origin; browsers do, and no web page may use this.
	if (req.headers.origin !== undefined) {
		send(res, 403, "Forbidden: Origin not allowed");
		return true;
	}
	if (config.authToken && !hasToken(req, config.authToken)) {
		send(res, 401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
		return true;
	}
	return false;
}

const logError = (error: Error): void => {
	console.error("webdav-mcp: request failed:", error);
};

/**
 * Starts the HTTP server; resolves once it listens. `factory` builds a fresh
 * MCP server for each request. Closing the returned server also ends open
 * MCP streams.
 */
export function startHttpServer(
	config: HttpConfig,
	factory: () => Promise<McpServer>
): Promise<Server> {
	// 2026-07-28 requests and 2025-era ones (statelessly, per request) alike.
	const mcp = createMcpHandler(factory, { onerror: logError });
	const handle = toNodeHandler(mcp, { onerror: logError });
	const server = createHttpServer((req, res) => {
		const pathname = pathnameOf(req.url);
		if (pathname === undefined) {
			send(res, 400, "Bad Request");
			return;
		}
		// Node leaves out the body for HEAD, which some health probes send.
		if (
			pathname === HEALTH_PATH &&
			(req.method === "GET" || req.method === "HEAD")
		) {
			send(res, 200, "ok");
			return;
		}
		if (pathname !== MCP_PATH) {
			send(res, 404, "Not Found");
			return;
		}
		if (!rejected(req, res, config)) {
			// The SDK types `method` as a string; Node sets it on every request.
			handle(req as NodeIncomingMessageLike, res);
		}
	});

	// server.close() waits for open connections, and a 2026-07-28 client's
	// subscriptions/listen stream stays open: end those streams first.
	const closeServer = server.close.bind(server);
	server.close = (callback) => {
		mcp.close().catch(logError);
		return closeServer(callback);
	};

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(config.port, config.host, () => {
			server.off("error", reject);
			resolve(server);
		});
	});
}
