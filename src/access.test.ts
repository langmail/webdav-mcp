import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import packageJson from "../package.json" with { type: "json" };
import type { AccessLevel } from "./access.js";
import { parseAccess, restrictToAccess, TOOL_ACCESS } from "./access.js";
import { createServer } from "./server.js";
import { createWebdav } from "./webdav.js";

describe("parseAccess", () => {
	it("defaults to everything", () => {
		expect(parseAccess([], {})).toEqual({ level: "everything", ok: true });
	});

	it("reads MCP_ACCESS", () => {
		expect(parseAccess([], { MCP_ACCESS: " read-only " })).toEqual({
			level: "read-only",
			ok: true,
		});
	});

	it("lets the flag win over MCP_ACCESS", () => {
		expect(
			parseAccess(["--access", "no-delete"], { MCP_ACCESS: "read-only" })
		).toEqual({ level: "no-delete", ok: true });
		expect(parseAccess(["--access=read-only"], {})).toEqual({
			level: "read-only",
			ok: true,
		});
	});

	it("refuses an unknown level and names the valid ones", () => {
		const result = parseAccess(["--access", "admin"], {});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.message).toContain(
			'"admin" is not an access level; use read-only, no-delete, everything'
		);
	});

	it("refuses a bare --access", () => {
		expect(parseAccess(["--access"], { MCP_ACCESS: "read-only" }).ok).toBe(
			false
		);
	});
});

// Three stand-in tools, one per level.
const FAKE_ACCESS: Record<string, AccessLevel> = {
	delete_thing: "everything",
	read_thing: "read-only",
	save_thing: "no-delete",
};

async function connect(server: McpServer): Promise<Client> {
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "0.0.0" });
	await server.connect(serverSide);
	await client.connect(clientSide);
	return client;
}

async function serverAt(level: AccessLevel): Promise<Client> {
	const server = new McpServer({ name: "test", version: "0.0.0" });
	restrictToAccess(server, level, FAKE_ACCESS);
	for (const name of Object.keys(FAKE_ACCESS)) {
		server.registerTool(
			name,
			{ description: name, inputSchema: z.object({}) },
			() => ({ content: [{ text: `${name} ran`, type: "text" }] })
		);
	}
	return await connect(server);
}

describe("restrictToAccess", () => {
	it.each([
		["read-only", ["read_thing"]],
		["no-delete", ["read_thing", "save_thing"]],
		["everything", ["delete_thing", "read_thing", "save_thing"]],
	] as const)("lists only the tools %s offers", async (level, expected) => {
		const client = await serverAt(level);
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual(expected);
	});

	it("refuses a call to a tool above the level and says nothing changed", async () => {
		const client = await serverAt("no-delete");
		const result = await client.callTool({
			arguments: {},
			name: "delete_thing",
		});
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(
			"delete_thing is not available: the user started this server with No delete access"
		);
		expect(JSON.stringify(result.content)).toContain("Nothing was changed.");
		expect(JSON.stringify(result.content)).toContain("--access everything");
	});

	it("runs a tool the level offers", async () => {
		const client = await serverAt("read-only");
		const result = await client.callTool({ arguments: {}, name: "read_thing" });
		expect(result.isError).toBeFalsy();
		expect(JSON.stringify(result.content)).toContain("read_thing ran");
	});

	it("throws for a tool without a level", () => {
		const server = new McpServer({ name: "test", version: "0.0.0" });
		restrictToAccess(server, "everything", FAKE_ACCESS);
		expect(() =>
			server.registerTool("unknown_thing", { description: "x" }, () => ({
				content: [],
			}))
		).toThrow("has no access level");
	});

	it("answers tools/list when the level offers no tool", async () => {
		const server = new McpServer({ name: "test", version: "0.0.0" });
		restrictToAccess(server, "read-only", { delete_thing: "everything" });
		const client = await connect(server);
		expect((await client.listTools()).tools).toEqual([]);
	});
});

describe("createServer", () => {
	it("answers initialize and tools/list with no settings", async () => {
		const client = await connect(
			await createServer("everything", createWebdav({}))
		);
		expect(client.getServerVersion()).toEqual({
			name: "webdav-mcp",
			version: packageJson.version,
		});
		expect(client.getInstructions()).toContain("WebDAV");
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual(
			Object.keys(TOOL_ACCESS).sort()
		);
	});

	it("writes nothing to this computer at read-only: download_file is left out", async () => {
		const client = await connect(
			await createServer("read-only", createWebdav({}))
		);
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name)).not.toContain("download_file");
		expect(client.getInstructions()).not.toContain("download_file");
		const result = await client.callTool({
			arguments: { localPath: "~/Downloads", path: "/a.pdf" },
			name: "download_file",
		});
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain("--access no-delete");
	});
});
