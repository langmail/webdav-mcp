import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";
import { isEntryPoint, readTransport } from "./index.js";

describe("isEntryPoint", () => {
	it("matches the module's own file", () => {
		expect(isEntryPoint(fileURLToPath(import.meta.url), import.meta.url)).toBe(
			true
		);
	});

	it("does not match another file or none", () => {
		expect(isEntryPoint(undefined, import.meta.url)).toBe(false);
		expect(isEntryPoint("/nonexistent/index.js", import.meta.url)).toBe(false);
	});
});

describe("readTransport", () => {
	it("serves over stdio with local files by default", () => {
		expect(readTransport([])).toEqual({ http: false, localFiles: true });
		expect(readTransport(["--stdio"])).toEqual({
			http: false,
			localFiles: true,
		});
	});

	it("serves over HTTP with --http alone", () => {
		expect(readTransport(["--http"])).toEqual({
			http: true,
			localFiles: false,
		});
		expect(readTransport(["--http", "--access", "read-only"]).http).toBe(true);
	});

	it("serves over stdio without local files with --stdio after --http", () => {
		const container = { http: false, localFiles: false };
		expect(readTransport(["--http", "--stdio"])).toEqual(container);
		expect(
			readTransport(["--http", "--access", "read-only", "--stdio"])
		).toEqual(container);
	});
});

describe("main", () => {
	it("exits with code 2 on an invalid access level", () => {
		const entry = fileURLToPath(new URL("./index.ts", import.meta.url));
		const run = spawnSync(
			process.execPath,
			["--import", "tsx", entry, "--access", "admin"],
			{ encoding: "utf8", env: { PATH: process.env.PATH ?? "" }, input: "" }
		);
		expect(run.status).toBe(2);
		expect(run.stderr).toContain('"admin" is not an access level');
	});
});

describe("main --http", () => {
	it("exits with code 2 off loopback without a token, and says why", () => {
		const entry = fileURLToPath(new URL("./index.ts", import.meta.url));
		const run = spawnSync(
			process.execPath,
			["--import", "tsx", entry, "--http"],
			{
				encoding: "utf8",
				env: { MCP_HOST: "0.0.0.0", PATH: process.env.PATH ?? "" },
				input: "",
			}
		);
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("MCP_AUTH_TOKEN");
	});
});

describe("main --http --stdio", () => {
	it("serves over stdio with nothing configured", async () => {
		const entry = fileURLToPath(new URL("./index.ts", import.meta.url));
		const client = new Client({ name: "test", version: "0.0.0" });
		await client.connect(
			new StdioClientTransport({
				args: ["--import", "tsx", entry, "--http", "--stdio"],
				command: process.execPath,
				env: { MCP_HOST: "0.0.0.0", PATH: process.env.PATH ?? "" },
				stderr: "ignore",
			})
		);
		try {
			expect(client.getServerVersion()?.name).toBe("webdav-mcp");
			const { tools } = await client.listTools();
			const names = tools.map((tool) => tool.name);
			expect(names).toContain("list_folder");
			// The container's files are not the user's.
			expect(names).not.toContain("download_file");
			const result = await client.callTool({
				arguments: { path: "/" },
				name: "list_folder",
			});
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("WEBDAV_URL");
		} finally {
			await client.close();
		}
	}, 30_000);
});
