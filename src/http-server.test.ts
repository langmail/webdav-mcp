import type { Server } from "node:http";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import type { HttpConfig } from "./http-config.js";
import { startHttpServer } from "./http-server.js";
import { createServer } from "./server.js";
import { CANNOT_ASK as LINK_CANNOT_ASK } from "./tools/create-share-links.js";
import { entry, fakeWebdav } from "./tools/fake-webdav.js";
import { CANNOT_ASK as SHARE_CANNOT_ASK } from "./tools/share-files.js";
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

const SHARES = "apps/files_sharing/api/v1/shares";
const SHAREES = "apps/files_sharing/api/v1/sharees";

/** A Nextcloud account that shares; `posted` holds every share it made. */
function sharingWebdav() {
	const posted: Partial<Record<string, string>>[] = [];
	const fake = fakeWebdav([entry("/Budget.ods")], {
		ocs: (endpoint, params, method) => {
			if (endpoint === SHAREES) {
				return {
					exact: {
						users: [
							{
								label: "Sam",
								shareWithDisplayNameUnique: "sam@example.org",
								value: { shareType: 0, shareWith: "sam" },
							},
						],
					},
				};
			}
			if (method === "GET") {
				return [];
			}
			posted.push(params);
			return {
				expiration: null,
				id: posted.length,
				permissions: Number(params.permissions),
				share_type: Number(params.shareType),
				share_with: params.shareWith,
				share_with_displayname: params.shareWith && "Sam",
				url:
					endpoint === SHARES && params.shareType === "3"
						? `https://cloud.example.com/s/new${posted.length}`
						: undefined,
			};
		},
		sharing: {
			linkExpiryEnforced: false,
			linkPasswordEnforced: false,
			linkUpload: true,
			links: true,
		},
		url: "https://cloud.example.com/remote.php/dav/files/alex/Work/",
	});
	return { posted, webdav: fake.webdav };
}

/**
 * Starts the server for `webdav` and connects a client that supports form
 * elicitation and accepts every question, on protocol 2026-07-28 with
 * `modern`, else on a 2025-era revision.
 */
async function connectConfirming(
	webdav: ReturnType<typeof sharingWebdav>["webdav"],
	modern: boolean
) {
	server = await startHttpServer(
		{ authToken: undefined, host: "127.0.0.1", port: 0 },
		() => createServer("everything", webdav, { localFiles: false })
	);
	const { port } = server.address() as AddressInfo;
	const questions: string[] = [];
	const client = new Client(
		{ name: "test", version: "0.0.0" },
		{
			capabilities: { elicitation: { form: {} } },
			...(modern && {
				versionNegotiation: { mode: { pin: "2026-07-28" } },
			}),
		}
	);
	client.setRequestHandler("elicitation/create", (elicit) => {
		questions.push(elicit.params.message);
		return Promise.resolve({ action: "accept" as const, content: {} });
	});
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))
	);
	const call = async (name: string, args: Record<string, unknown>) => {
		const result = (await client.callTool({ arguments: args, name })) as {
			content: { text: string }[];
			isError?: boolean;
		};
		return {
			isError: result.isError === true,
			text: result.content[0]?.text ?? "",
		};
	};
	return { call, client, questions };
}

const LINK = { paths: ["/Budget.ods"] };
const WITH_SAM = { paths: ["/Budget.ods"], with: ["Sam"] };

// Each 2025-era request reaches a fresh server (the SDK's stateless
// fallback), which keeps nothing between requests: neither the elicitation
// capability declared at initialize nor the answer to an elicitation/create
// would reach the server running tools/call. Confirming needs 2026-07-28,
// which sends both with the request. The README's Over HTTP section says so.
describe("confirming a share over HTTP", () => {
	it("shares once the user accepts, on protocol 2026-07-28", async () => {
		const { posted, webdav } = sharingWebdav();
		const { call, client, questions } = await connectConfirming(webdav, true);
		try {
			const link = await call("create_share_links", LINK);
			const shared = await call("share_files", WITH_SAM);
			expect(JSON.parse(link.text).counts).toEqual({ created: 1 });
			expect(JSON.parse(shared.text).counts).toEqual({ shared: 1 });
			expect(questions).toHaveLength(2);
			expect(posted).toHaveLength(2);
		} finally {
			await client.close();
		}
	});

	it("shares nothing on a 2025-era revision, as the client cannot ask", async () => {
		const { posted, webdav } = sharingWebdav();
		const { call, client, questions } = await connectConfirming(webdav, false);
		try {
			expect(await call("create_share_links", LINK)).toEqual({
				isError: true,
				text: LINK_CANNOT_ASK,
			});
			expect(await call("share_files", WITH_SAM)).toEqual({
				isError: true,
				text: SHARE_CANNOT_ASK,
			});
			expect(questions).toEqual([]);
			expect(posted).toEqual([]);
		} finally {
			await client.close();
		}
	});
});
