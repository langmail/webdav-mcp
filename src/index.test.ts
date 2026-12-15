import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isEntryPoint } from "./index.js";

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
