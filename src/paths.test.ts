import { describe, expect, it } from "vitest";
import type { WebdavConfig } from "./config.js";
import { readConfig } from "./config.js";
import {
	accountPaths,
	accountPathToPath,
	capabilitiesUrl,
	fromAccountPath,
	hrefToPath,
	isUnderRoot,
	normalizePath,
	PathError,
	resolvePath,
	searchArbiterCandidates,
	trashUrl,
	versionsUrl,
} from "./paths.js";

function config(root?: string): WebdavConfig {
	const result = readConfig({
		WEBDAV_PASSWORD: "secret",
		WEBDAV_ROOT: root,
		WEBDAV_URL: "https://dav.example.com/dav/files/alex/",
		WEBDAV_USERNAME: "alex",
	});
	if (!result.ok) {
		throw new Error(result.error);
	}
	return result.config;
}

describe("resolvePath", () => {
	it("puts a path under the root", () => {
		expect(resolvePath(config(), "/Reports/2026.pdf").href).toBe(
			"https://dav.example.com/dav/files/alex/Reports/2026.pdf"
		);
		expect(resolvePath(config("Work"), "Reports/2026.pdf").href).toBe(
			"https://dav.example.com/dav/files/alex/Work/Reports/2026.pdf"
		);
	});

	it("addresses the root with / or an empty path", () => {
		expect(resolvePath(config(), "/").href).toBe(
			"https://dav.example.com/dav/files/alex/"
		);
		expect(resolvePath(config(), "").href).toBe(
			"https://dav.example.com/dav/files/alex/"
		);
	});

	it("adds a trailing slash for a folder", () => {
		expect(resolvePath(config(), "/Reports", { folder: true }).href).toBe(
			"https://dav.example.com/dav/files/alex/Reports/"
		);
	});

	it("resolves . and .. that stay inside the root", () => {
		expect(resolvePath(config(), "/a/./b/../c.txt").href).toBe(
			"https://dav.example.com/dav/files/alex/a/c.txt"
		);
	});

	it("encodes each name literally", () => {
		expect(resolvePath(config(), "/Q&A #1?/100% sure\\x.txt").pathname).toBe(
			"/dav/files/alex/Q%26A%20%231%3F/100%25%20sure%5Cx.txt"
		);
		expect(resolvePath(config(), "/%2e%2e/%2F").pathname).toBe(
			"/dav/files/alex/%252e%252e/%252F"
		);
	});

	it("refuses .. that leaves the root", () => {
		expect(() => resolvePath(config(), "/..")).toThrow(PathError);
		expect(() => resolvePath(config(), "a/../../b")).toThrow(
			"leads out of the WebDAV folder"
		);
		expect(() => resolvePath(config("Work"), "/../Private")).toThrow(PathError);
	});

	it("refuses absolute URLs", () => {
		expect(() => resolvePath(config(), "https://evil.example/x")).toThrow(
			"is a URL, not a path"
		);
		expect(() => resolvePath(config(), "file:///etc/passwd")).toThrow(
			PathError
		);
		expect(() => resolvePath(config(), "javascript:alert(1)")).toThrow(
			PathError
		);
	});

	it("refuses other hosts written protocol-relative", () => {
		expect(() => resolvePath(config(), "//evil.example/x")).toThrow(
			"is a URL, not a path"
		);
	});

	it("never leaves the configured origin", () => {
		for (const path of ["/@evil.example", "/:443", "\\\\evil.example\\x"]) {
			expect(resolvePath(config(), path).origin).toBe(
				"https://dav.example.com"
			);
		}
	});
});

describe("normalizePath", () => {
	it("returns a leading-slash path without trailing slash", () => {
		expect(normalizePath("a//b/./c/")).toBe("/a/b/c");
		expect(normalizePath("")).toBe("/");
	});
});

describe("hrefToPath", () => {
	it("decodes a server-relative href", () => {
		expect(hrefToPath(config(), "/dav/files/alex/My%20Files/a%2Bb.txt")).toBe(
			"/My Files/a+b.txt"
		);
	});

	it("drops the trailing slash of a folder", () => {
		expect(hrefToPath(config(), "/dav/files/alex/Reports/")).toBe("/Reports");
		expect(hrefToPath(config(), "/dav/files/alex/")).toBe("/");
		expect(hrefToPath(config(), "/dav/files/alex")).toBe("/");
	});

	it("accepts an absolute href on the same origin", () => {
		expect(
			hrefToPath(config(), "https://dav.example.com/dav/files/alex/x.txt")
		).toBe("/x.txt");
	});

	it("matches names however the server encodes them", () => {
		expect(hrefToPath(config("My Files"), "/dav/files/alex/My Files/x")).toBe(
			"/x"
		);
	});

	it("leaves out hrefs outside the root or on another origin", () => {
		expect(hrefToPath(config("Work"), "/dav/files/alex/")).toBeUndefined();
		expect(
			hrefToPath(config("Work"), "/dav/files/alex/Workshop/")
		).toBeUndefined();
		expect(
			hrefToPath(config(), "https://evil.example/dav/files/alex/x")
		).toBeUndefined();
		expect(hrefToPath(config(), "/dav/files/alex/%E0%A4%A")).toBeUndefined();
	});

	it("leaves out hrefs whose names hold an encoded slash", () => {
		for (const name of ["a%2F..%2Freport.txt", "a%2Fb"]) {
			expect(
				hrefToPath(config(), `/dav/files/alex/docs/${name}`)
			).toBeUndefined();
		}
	});

	it("round-trips resolvePath", () => {
		const path = "/Q&A #1?/100% sure.txt";
		expect(hrefToPath(config(), resolvePath(config(), path).pathname)).toBe(
			path
		);
	});
});

describe("isUnderRoot", () => {
	it("refuses encoded slashes and dots that could climb out", () => {
		expect(
			isUnderRoot(
				config("Work"),
				new URL("https://dav.example.com/dav/files/alex/Work/..%2F..%2Fadmin")
			)
		).toBe(false);
	});

	it("compares whole segments", () => {
		expect(
			isUnderRoot(
				config("Work"),
				new URL("https://dav.example.com/dav/files/alex/Work2/x")
			)
		).toBe(false);
		expect(
			isUnderRoot(
				config("Work"),
				new URL("https://dav.example.com/dav/files/alex/Work/x")
			)
		).toBe(true);
	});
});

describe("searchArbiterCandidates", () => {
	it("is the root alone on most servers", () => {
		expect(searchArbiterCandidates(config("Work")).map(String)).toEqual([
			"https://dav.example.com/dav/files/alex/Work/",
		]);
	});

	it("adds Nextcloud's DAV root for a Nextcloud files URL", () => {
		const result = readConfig({
			WEBDAV_PASSWORD: "secret",
			WEBDAV_ROOT: "Work",
			WEBDAV_URL: "https://cloud.example.com/nc/remote.php/dav/files/alex",
			WEBDAV_USERNAME: "alex",
		});
		expect(
			result.ok && searchArbiterCandidates(result.config).map(String)
		).toEqual([
			"https://cloud.example.com/nc/remote.php/dav/files/alex/Work/",
			"https://cloud.example.com/nc/remote.php/dav/",
		]);
	});

	it("adds Nextcloud's DAV root for a folder inside the account", () => {
		const candidatesFor = (WEBDAV_URL: string) => {
			const result = readConfig({
				WEBDAV_PASSWORD: "secret",
				WEBDAV_URL,
				WEBDAV_USERNAME: "alex",
			});
			return result.ok && searchArbiterCandidates(result.config).map(String);
		};
		expect(
			candidatesFor(
				"https://cloud.example.com/remote.php/dav/files/alex/Documents/"
			)
		).toEqual([
			"https://cloud.example.com/remote.php/dav/files/alex/Documents/",
			"https://cloud.example.com/remote.php/dav/",
		]);
		expect(
			candidatesFor(
				"https://cloud.example.com/nc/remote.php/dav/files/alex/Documents/2025/Taxes"
			)
		).toEqual([
			"https://cloud.example.com/nc/remote.php/dav/files/alex/Documents/2025/Taxes/",
			"https://cloud.example.com/nc/remote.php/dav/",
		]);
	});

	it("is the root alone for a Nextcloud URL that is not a files URL", () => {
		const result = readConfig({
			WEBDAV_PASSWORD: "secret",
			WEBDAV_URL: "https://cloud.example.com/remote.php/webdav/Documents/",
			WEBDAV_USERNAME: "alex",
		});
		expect(
			result.ok && searchArbiterCandidates(result.config).map(String)
		).toEqual(["https://cloud.example.com/remote.php/webdav/Documents/"]);
	});
});

describe("capabilitiesUrl", () => {
	const urlFor = (WEBDAV_URL: string) => {
		const result = readConfig({
			WEBDAV_PASSWORD: "secret",
			WEBDAV_URL,
			WEBDAV_USERNAME: "alex",
		});
		return result.ok ? capabilitiesUrl(result.config)?.href : "bad config";
	};

	it("is the OCS capabilities next to Nextcloud's or ownCloud's remote.php", () => {
		expect(
			urlFor("https://cloud.example.com/nc/remote.php/dav/files/alex")
		).toBe(
			"https://cloud.example.com/nc/ocs/v2.php/cloud/capabilities?format=json"
		);
		expect(urlFor("https://cloud.example.com/remote.php/webdav/")).toBe(
			"https://cloud.example.com/ocs/v2.php/cloud/capabilities?format=json"
		);
	});

	it("stays at the first remote.php when a folder has that name", () => {
		expect(
			urlFor(
				"https://cloud.example.com/remote.php/dav/files/alex/Team/remote.php/"
			)
		).toBe(
			"https://cloud.example.com/ocs/v2.php/cloud/capabilities?format=json"
		);
	});

	it("is undefined for other servers", () => {
		expect(urlFor("https://dav.example.com/dav/")).toBeUndefined();
	});
});

describe("accountPaths and fromAccountPath", () => {
	const configFor = (WEBDAV_URL: string, WEBDAV_ROOT?: string) => {
		const result = readConfig({
			WEBDAV_PASSWORD: "secret",
			WEBDAV_ROOT,
			WEBDAV_URL,
			WEBDAV_USERNAME: "alex",
		});
		if (!result.ok) {
			throw new Error(result.error);
		}
		return result.config;
	};

	it("maps an agent's path into the account, with every folder above it", () => {
		const account = configFor(
			"https://cloud.example.com/remote.php/dav/files/alex/Work%20Files/",
			"Docs"
		);
		expect(accountPaths(account, "/Contracts/a.pdf")).toEqual([
			{ aboveRoot: true, path: "/Work Files" },
			{ aboveRoot: false, path: "/Work Files/Docs" },
			{ aboveRoot: false, path: "/Work Files/Docs/Contracts" },
			{ aboveRoot: false, path: "/Work Files/Docs/Contracts/a.pdf" },
		]);
		expect(fromAccountPath(account, "/Work Files/Docs/Contracts")).toBe(
			"/Contracts"
		);
		expect(fromAccountPath(account, "/Work Files/Docs")).toBe("/");
		expect(fromAccountPath(account, "/Work Files")).toBeUndefined();
		expect(fromAccountPath(account, "/Work Files/Doc")).toBeUndefined();
		expect(fromAccountPath(account, "/Work Files/Docsx/a")).toBeUndefined();
	});

	it("knows ownCloud's older webdav URL", () => {
		const account = configFor(
			"https://cloud.example.com/oc/remote.php/webdav/"
		);
		expect(accountPaths(account, "/")).toEqual([]);
		expect(accountPaths(account, "A")).toEqual([
			{ aboveRoot: false, path: "/A" },
		]);
		expect(fromAccountPath(account, "/A/b.txt")).toBe("/A/b.txt");
	});

	it("is undefined for other servers", () => {
		const account = configFor("https://dav.example.com/dav/");
		expect(accountPaths(account, "/A")).toBeUndefined();
		expect(fromAccountPath(account, "/A")).toBeUndefined();
	});
});

describe("the Nextcloud trash", () => {
	const nextcloud = (WEBDAV_URL: string, WEBDAV_ROOT?: string) => {
		const result = readConfig({
			WEBDAV_PASSWORD: "secret",
			WEBDAV_ROOT,
			WEBDAV_URL,
			WEBDAV_USERNAME: "alex",
		});
		if (!result.ok) {
			throw new Error(result.error);
		}
		return result.config;
	};

	it("is under the account's trashbin, next to its files", () => {
		expect(
			trashUrl(
				nextcloud(
					"https://cloud.example.com/nc/remote.php/dav/files/a%40b/Work/"
				)
			)?.href
		).toBe("https://cloud.example.com/nc/remote.php/dav/trashbin/a%40b/trash/");
		expect(
			trashUrl(nextcloud("https://cloud.example.com/remote.php/webdav/"))
		).toBeUndefined();
		expect(trashUrl(config())).toBeUndefined();
	});

	it("finds a file's versions in the account, only for a file id", () => {
		const account = nextcloud(
			"https://cloud.example.com/nc/remote.php/dav/files/a%40b/Work/"
		);
		expect(versionsUrl(account, "76")?.href).toBe(
			"https://cloud.example.com/nc/remote.php/dav/versions/a%40b/versions/76/"
		);
		expect(versionsUrl(account, "../../files/a%40b")).toBeUndefined();
		expect(versionsUrl(account, "")).toBeUndefined();
		expect(
			versionsUrl(
				nextcloud("https://cloud.example.com/remote.php/webdav/"),
				"76"
			)
		).toBeUndefined();
		expect(versionsUrl(config(), "76")).toBeUndefined();
	});

	it("turns where an item was in the account into a path under the root", () => {
		const url = "https://cloud.example.com/remote.php/dav/files/alex/";
		expect(accountPathToPath(nextcloud(url), "Work/a.txt")).toBe("/Work/a.txt");
		expect(
			accountPathToPath(nextcloud(`${url}My%20Work/`), "My Work/a.txt")
		).toBe("/a.txt");
		expect(
			accountPathToPath(nextcloud(url, "Work/Q&A"), "Work/Q&A/b/c.pdf")
		).toBe("/b/c.pdf");
		expect(accountPathToPath(nextcloud(url, "Work"), "Private/a.txt")).toBe(
			undefined
		);
		expect(accountPathToPath(nextcloud(url, "Work"), "Work/../x")).toBe(
			undefined
		);
		expect(accountPathToPath(config(), "Work/a.txt")).toBeUndefined();
	});
});
