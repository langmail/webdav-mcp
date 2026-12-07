import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalPathError, localPath } from "./local.js";

describe("localPath", () => {
	it("expands ~ to the home folder", () => {
		expect(localPath("~/Downloads")).toBe(join(homedir(), "Downloads"));
		expect(localPath("~")).toBe(homedir());
	});

	it("normalizes an absolute path", () => {
		expect(localPath("/home/alex/Downloads/../Desktop/a.pdf")).toBe(
			"/home/alex/Desktop/a.pdf"
		);
	});

	it("refuses a relative path", () => {
		expect(() => localPath("Downloads/a.pdf")).toThrow(LocalPathError);
		expect(() => localPath("~alex/a.pdf")).toThrow("not an absolute path");
	});

	it.each([
		"~/.ssh/authorized_keys",
		"~/.bashrc",
		"/home/alex/project/.git/hooks/pre-commit",
	])("refuses %s, which goes through a hidden name", (path) => {
		expect(() => localPath(path)).toThrow("hidden file or folder");
	});
});
