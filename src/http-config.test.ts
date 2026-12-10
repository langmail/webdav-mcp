import { describe, expect, it } from "vitest";
import { isLoopbackHost } from "./config.js";
import { parseHttpConfig } from "./http-config.js";

describe("parseHttpConfig", () => {
	it("listens on 127.0.0.1:3000 without a token by default", () => {
		expect(parseHttpConfig({})).toEqual({
			config: { authToken: undefined, host: "127.0.0.1", port: 3000 },
			ok: true,
		});
	});

	it("takes MCP_PORT over PORT, and PORT when MCP_PORT is unset", () => {
		const port = (env: Record<string, string>) => {
			const result = parseHttpConfig(env);
			return result.ok ? result.config.port : result.message;
		};
		expect(port({ MCP_PORT: "8000", PORT: "9000" })).toBe(8000);
		expect(port({ PORT: "9000" })).toBe(9000);
		expect(port({ MCP_PORT: "0" })).toBe(0);
	});

	it("refuses a port that is not a whole number up to 65535", () => {
		for (const env of [
			{ MCP_PORT: "80a" },
			{ MCP_PORT: "70000" },
			{ PORT: "-1" },
		]) {
			const result = parseHttpConfig(env);
			expect(result.ok).toBe(false);
			expect(result.ok ? "" : result.message).toContain(Object.keys(env)[0]);
		}
	});

	it("refuses to listen off loopback without a token, and says why", () => {
		const result = parseHttpConfig({ MCP_HOST: "0.0.0.0" });
		expect(result.ok).toBe(false);
		expect(result.ok ? "" : result.message).toContain("MCP_AUTH_TOKEN");
	});

	it("listens off loopback with a token", () => {
		expect(
			parseHttpConfig({ MCP_AUTH_TOKEN: "secret", MCP_HOST: "0.0.0.0" })
		).toEqual({
			config: { authToken: "secret", host: "0.0.0.0", port: 3000 },
			ok: true,
		});
	});
});

describe("isLoopbackHost", () => {
	it("knows the loopback names and addresses", () => {
		for (const host of ["localhost", "::1", "127.0.0.1", "127.1.2.3"]) {
			expect(isLoopbackHost(host)).toBe(true);
		}
		for (const host of ["0.0.0.0", "127.evil.example", "192.168.1.2", ""]) {
			expect(isLoopbackHost(host)).toBe(false);
		}
	});
});
