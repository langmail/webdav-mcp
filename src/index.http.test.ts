// End to end over HTTP: index.ts's main, the HTTP server and the MCP server
// are real; the WebDAV server is a small one in this test.

import type { Server } from "node:http";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { main } from "./index.js";

const LOCAL = /this computer|localFile|download_file|~\//u;
const LISTENING = /listening on (?<url>http:\/\/\S+\/mcp)/u;

/** What the WebDAV server answers to every PROPFIND: one folder, one file. */
const MULTISTATUS = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/</d:href>
    <d:propstat>
      <d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/Notes.md</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength>12</d:getcontentlength>
        <d:getlastmodified>Mon, 07 Dec 2026 09:00:00 GMT</d:getlastmodified>
        <d:getetag>"n1"</d:getetag>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

let webdav: Server;
let webdavUrl: string;

beforeAll(async () => {
	webdav = createHttpServer((req, res) => {
		req.resume();
		if (req.method === "PROPFIND") {
			res.writeHead(207, { "Content-Type": "application/xml" });
			res.end(MULTISTATUS);
			return;
		}
		res.writeHead(405).end();
	});
	await new Promise<void>((resolve) => webdav.listen(0, "127.0.0.1", resolve));
	webdavUrl = `http://127.0.0.1:${(webdav.address() as AddressInfo).port}/`;
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await new Promise((resolve) => webdav.close(resolve));
});

/** Starts main with --http and `args`, connects a client, and stops it after `use`. */
async function withHttpServer<T>(
	args: string[],
	use: (client: Client) => Promise<T>
): Promise<T> {
	const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
	const exit = vi
		.spyOn(process, "exit")
		.mockImplementation(() => undefined as never);
	const handlers = new Map<string, () => void>();
	vi.spyOn(process, "once").mockImplementation(((
		event: string,
		handler: () => void
	) => {
		handlers.set(event, handler);
		return process;
	}) as typeof process.once);
	await main(["--http", ...args], {
		MCP_AUTH_TOKEN: "t",
		MCP_PORT: "0",
		WEBDAV_PASSWORD: "dev",
		WEBDAV_URL: webdavUrl,
		WEBDAV_USERNAME: "dev",
	});
	const line = logged.mock.calls.map(([first]) => String(first)).join("\n");
	const url = line.match(LISTENING)?.groups?.url;
	if (!url) {
		throw new Error(`main logged no URL: ${line}`);
	}
	const client = new Client({ name: "test", version: "0.0.0" });
	try {
		await client.connect(
			new StreamableHTTPClientTransport(new URL(url), {
				requestInit: { headers: { Authorization: "Bearer t" } },
			})
		);
		return await use(client);
	} finally {
		await client.close();
		handlers.get("SIGTERM")?.();
		// The server is closed once main's shutdown exits with 0.
		await vi.waitFor(() => {
			if (!exit.mock.calls.some(([code]) => code === 0)) {
				throw new Error("the server has not shut down yet");
			}
		});
	}
}

describe("main --http", () => {
	it("serves the tools without this computer's files and lists a folder", async () => {
		const { instructions, tools, listed } = await withHttpServer(
			[],
			async (client) => ({
				instructions: client.getInstructions(),
				listed: await client.callTool({
					arguments: { path: "/" },
					name: "list_folder",
				}),
				tools: (await client.listTools()).tools,
			})
		);
		const told = JSON.stringify({ instructions, tools });
		expect(told).not.toMatch(LOCAL);
		const names = tools.map((t) => t.name);
		expect(names).toContain("list_folder");
		expect(names).not.toContain("download_file");
		const save = tools.find((t) => t.name === "save_file");
		expect(Object.keys(save?.inputSchema.properties ?? {})).toEqual([
			"path",
			"text",
		]);
		expect(JSON.stringify(listed.content)).toContain("Notes.md");
	});

	it("offers only the tools of the access level", async () => {
		const names = await withHttpServer(
			["--access", "read-only"],
			async (client) => (await client.listTools()).tools.map((t) => t.name)
		);
		expect(names.sort()).toEqual([
			"list_deleted_files",
			"list_file_versions",
			"list_folder",
			"read_file",
			"search_files",
		]);
	});
});
