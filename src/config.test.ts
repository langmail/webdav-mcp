import { describe, expect, it } from "vitest";
import { offersPostQuantum, readConfig, startLine } from "./config.js";

const env = {
	WEBDAV_PASSWORD: "secret",
	WEBDAV_URL: "https://dav.example.com/remote.php/dav/files/alex",
	WEBDAV_USERNAME: "alex",
};

describe("readConfig", () => {
	it("reads the settings and adds a trailing slash to the URL", () => {
		const result = readConfig(env);
		expect(result.ok).toBe(true);
		if (!result.ok) {
			return;
		}
		expect(result.config.baseUrl.href).toBe(
			"https://dav.example.com/remote.php/dav/files/alex/"
		);
		expect(result.config.rootPath).toBe("/remote.php/dav/files/alex/");
		expect(result.config.username).toBe("alex");
		expect(result.config.password).toBe("secret");
	});

	it("puts WEBDAV_ROOT under the URL's path, encoded", () => {
		const result = readConfig({ ...env, WEBDAV_ROOT: "/My Files/2026/" });
		expect(result.ok && result.config.rootPath).toBe(
			"/remote.php/dav/files/alex/My%20Files/2026/"
		);
	});

	it("names every missing setting", () => {
		const result = readConfig({ WEBDAV_URL: " " });
		expect(result.ok).toBe(false);
		if (result.ok) {
			return;
		}
		expect(result.error).toContain(
			"WEBDAV_URL, WEBDAV_USERNAME and WEBDAV_PASSWORD are not set"
		);
		expect(result.error).toContain("Nothing was read or changed");
	});

	it("names a single missing setting", () => {
		const result = readConfig({ ...env, WEBDAV_PASSWORD: "" });
		expect(!result.ok && result.error).toContain("WEBDAV_PASSWORD is not set");
	});

	it("refuses a URL that is not http or https", () => {
		const result = readConfig({ ...env, WEBDAV_URL: "ftp://dav.example.com" });
		expect(!result.ok && result.error).toContain("not an http or https URL");
	});

	it("refuses a URL that is not a URL", () => {
		const result = readConfig({ ...env, WEBDAV_URL: "dav.example.com" });
		expect(!result.ok && result.error).toContain("WEBDAV_URL is not a URL");
	});

	it("refuses credentials in the URL without repeating them", () => {
		const result = readConfig({
			...env,
			WEBDAV_URL: "https://alex:hunter2@dav.example.com/",
		});
		expect(!result.ok && result.error).toContain(
			"contains a username or password"
		);
		expect(!result.ok && result.error).not.toContain("hunter2");
	});

	it("refuses http:// to another computer and names the setting", () => {
		const result = readConfig({
			...env,
			WEBDAV_URL: "http://dav.example.com/",
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.error).toContain("unencrypted");
		expect(!result.ok && result.error).toContain("WEBDAV_ALLOW_HTTP=true");
	});

	it("allows http:// to another computer with WEBDAV_ALLOW_HTTP", () => {
		for (const value of ["true", "1", " TRUE "]) {
			const result = readConfig({
				...env,
				WEBDAV_ALLOW_HTTP: value,
				WEBDAV_URL: "http://dav.example.com/",
			});
			expect(result.ok).toBe(true);
		}
		const off = readConfig({
			...env,
			WEBDAV_ALLOW_HTTP: "yes",
			WEBDAV_URL: "http://dav.example.com/",
		});
		expect(off.ok).toBe(false);
	});

	it("allows http:// to this computer without a setting", () => {
		for (const url of [
			"http://127.0.0.1:8080/",
			"http://127.1.2.3/",
			"http://localhost:8080/",
			"http://[::1]:8080/",
		]) {
			expect(readConfig({ ...env, WEBDAV_URL: url }).ok).toBe(true);
		}
		expect(
			readConfig({ ...env, WEBDAV_URL: "http://127.0.0.1.example.com/" }).ok
		).toBe(false);
	});

	it("refuses .. in WEBDAV_ROOT", () => {
		const result = readConfig({ ...env, WEBDAV_ROOT: "/a/../../b" });
		expect(!result.ok && result.error).toContain("WEBDAV_ROOT contains ..");
	});
});

describe("startLine", () => {
	it("says the level", () => {
		expect(startLine("read-only", readConfig(env), true)).toBe(
			"webdav-mcp started with access level read-only"
		);
	});

	it("says what is missing", () => {
		expect(startLine("everything", readConfig({}), true)).toContain(
			"are not set, so every tool call fails"
		);
	});

	it("says when http:// to another computer is refused", () => {
		const line = startLine(
			"everything",
			readConfig({ ...env, WEBDAV_URL: "http://dav.example.com/" }),
			true
		);
		expect(line).toContain("WEBDAV_ALLOW_HTTP=true");
		expect(line).toContain("every tool call fails");
	});

	it("warns when http:// to another computer is allowed", () => {
		const line = startLine(
			"everything",
			readConfig({
				...env,
				WEBDAV_ALLOW_HTTP: "true",
				WEBDAV_URL: "http://dav.example.com/",
			}),
			true
		);
		expect(line).toContain("warning");
		expect(line).toContain("unencrypted");
	});

	it("does not warn about http:// to this computer", () => {
		expect(
			startLine(
				"everything",
				readConfig({ ...env, WEBDAV_URL: "http://127.0.0.1:8080/" }),
				false
			)
		).toBe("webdav-mcp started with access level everything");
	});

	it("warns about https:// without post-quantum key exchange", () => {
		const line = startLine("everything", readConfig(env), false);
		expect(line).toContain("post-quantum key exchange");
		expect(line).toContain("Node 22.20+ or 24.5+");
	});
});

describe("offersPostQuantum", () => {
	it("is true when the TLS library accepts the group", () => {
		const asked: string[] = [];
		expect(
			offersPostQuantum(({ ecdhCurve }) => {
				asked.push(ecdhCurve);
				return {};
			})
		).toBe(true);
		expect(asked).toEqual(["X25519MLKEM768"]);
	});

	it("is false when the TLS library rejects the group", () => {
		expect(
			offersPostQuantum(() => {
				throw new Error("Failed to set ECDH curve");
			})
		).toBe(false);
	});
});
