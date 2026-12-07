import { describe, expect, it } from "vitest";
import { inFolder, nameSchema } from "./organize.js";

describe("nameSchema", () => {
	it("takes a name and refuses a path, . and ..", () => {
		expect(nameSchema.parse(" 2025 Lease.pdf ")).toBe("2025 Lease.pdf");
		for (const bad of ["a/b.pdf", "..", ".", "", "  "]) {
			expect(nameSchema.safeParse(bad).success).toBe(false);
		}
	});
});

describe("inFolder", () => {
	it("joins a folder and a name", () => {
		expect(inFolder("/", "a.txt")).toBe("/a.txt");
		expect(inFolder("/Tax 2025", "a.txt")).toBe("/Tax 2025/a.txt");
	});
});
