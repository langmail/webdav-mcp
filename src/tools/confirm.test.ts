import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { confirm } from "./confirm.js";

const server = {
	server: { getClientCapabilities: () => ({ elicitation: { form: {} } }) },
} as unknown as McpServer;

/** A request carrying the client's answer to the question in `state`. */
const ctx = (state: string | undefined, action?: string) =>
	({
		mcpReq: {
			...(action && {
				inputResponses: {
					confirm: { action, ...(action === "accept" && { content: {} }) },
				},
			}),
			requestState: () => state,
		},
	}) as unknown as ServerContext;

describe("confirm", () => {
	it("asks a question without fields, carrying it as the round's state", () => {
		const result = confirm(server, ctx(undefined), "Allow?");
		expect(result).toMatchObject({
			ask: {
				inputRequests: {
					confirm: {
						params: {
							message: "Allow?",
							requestedSchema: { properties: {}, type: "object" },
						},
					},
				},
				requestState: "Allow?",
			},
		});
	});

	it("takes the answer to the same question", () => {
		expect(confirm(server, ctx("Allow?", "accept"), "Allow?")).toEqual({
			answer: "accept",
		});
		expect(confirm(server, ctx("Allow?", "decline"), "Allow?")).toEqual({
			answer: "decline",
		});
	});

	it("asks again when the question changed since the user answered", () => {
		const result = confirm(server, ctx("Old?", "accept"), "New?");
		expect(result).toHaveProperty("ask.requestState", "New?");
	});

	it("needs form elicitation, not only URL mode", () => {
		const urlOnly = {
			server: { getClientCapabilities: () => ({ elicitation: { url: {} } }) },
		} as unknown as McpServer;
		expect(confirm(urlOnly, ctx(undefined), "Allow?")).toEqual({
			answer: "unsupported",
		});
	});

	it("says when the client declared no elicitation", () => {
		const none = {
			server: { getClientCapabilities: () => ({}) },
		} as unknown as McpServer;
		expect(confirm(none, ctx(undefined), "Allow?")).toEqual({
			answer: "unsupported",
		});
	});
});
