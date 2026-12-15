import type { Server } from "node:http";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { HttpConfig } from "./http-config.js";
import { startHttpServer } from "./http-server.js";
import { createServer } from "./server.js";
import { createWebdav } from "./webdav.js";

const INITIALIZE = JSON.stringify({
	id: 1,
	jsonrpc: "2.0",
	method: "initialize",
	params: {
		capabilities: {},
		clientInfo: { name: "test", version: "0.0.0" },
		protocolVersion: "2025-06-18",
	},
});

let server: Server | undefined;

afterEach(async () => {
	await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
	server = undefined;
});

async function start(config: Partial<HttpConfig> = {}): Promise<number> {
	server = await startHttpServer(
		{ authToken: undefined, host: "127.0.0.1", port: 0, ...config },
		() => createServer("everything", createWebdav({}), { localFiles: false })
	);
	return (server.address() as AddressInfo).port;
}

/** Sends a request with exactly `headers` (fetch would add its own Origin rules). */
function send(
	port: number,
	options: {
		body?: string;
		headers?: Record<string, string>;
		method?: string;
		path?: string;
	}
): Promise<{ body: string; headers: Record<string, unknown>; status: number }> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				headers: {
					Accept: "application/json, text/event-stream",
					"Content-Type": "application/json",
					...options.headers,
				},
				host: "127.0.0.1",
				method: options.method ?? "POST",
				path: options.path ?? "/mcp",
				port,
			},
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					body += chunk;
				});
				res.on("end", () =>
					resolve({ body, headers: res.headers, status: res.statusCode ?? 0 })
				);
			}
		);
		req.on("error", reject);
		req.end(options.body);
	});
}

describe("startHttpServer", () => {
	it("answers GET /health with 200 and other paths with 404", async () => {
		const port = await start({ authToken: "secret" });
		expect((await send(port, { method: "GET", path: "/health" })).status).toBe(
			200
		);
		expect((await send(port, { method: "GET", path: "/other" })).status).toBe(
			404
		);
	});

	it("serves MCP at /mcp", async () => {
		const port = await start();
		const answer = await send(port, { body: INITIALIZE });
		expect(answer.status).toBe(200);
		expect(answer.body).toContain("webdav-mcp");
	});

	it("answers 401 without the token or with a wrong one", async () => {
		const port = await start({ authToken: "secret" });
		const none = await send(port, { body: INITIALIZE });
		expect(none.status).toBe(401);
		expect(none.headers["www-authenticate"]).toBe("Bearer");
		const wrong = await send(port, {
			body: INITIALIZE,
			headers: { Authorization: "Bearer secreT" },
		});
		expect(wrong.status).toBe(401);
		const right = await send(port, {
			body: INITIALIZE,
			headers: { Authorization: "Bearer secret" },
		});
		expect(right.status).toBe(200);
	});

	it("answers 403 to a request with an Origin, even with the token", async () => {
		const port = await start({ authToken: "secret" });
		const answer = await send(port, {
			body: INITIALIZE,
			headers: {
				Authorization: "Bearer secret",
				Origin: "http://localhost:3000",
			},
		});
		expect(answer.status).toBe(403);
	});

	it("answers 403 on loopback without a token to a Host that is not loopback", async () => {
		const port = await start();
		const rebound = await send(port, {
			body: INITIALIZE,
			headers: { Host: `attacker.example:${port}` },
		});
		expect(rebound.status).toBe(403);
		const local = await send(port, {
			body: INITIALIZE,
			headers: { Host: `localhost:${port}` },
		});
		expect(local.status).toBe(200);
	});

	it("takes any Host with the token, as a reverse proxy forwards it", async () => {
		const port = await start({ authToken: "secret" });
		const proxied = await send(port, {
			body: INITIALIZE,
			headers: {
				Authorization: "Bearer secret",
				Host: "files.example.com",
			},
		});
		expect(proxied.status).toBe(200);
	});
});
