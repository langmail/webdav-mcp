// Asks the user to confirm an action through MCP elicitation, before a tool
// does something that reaches people outside the account, such as making a
// link. Every tool that shares uses it.
//
// It returns the SDK's multi-round-trip `inputRequired` result, which the
// client fulfils on protocol revision 2026-07-28 and the SDK's legacy shim
// turns into a real `elicitation/create` on 2025-era connections; either way
// the handler runs again with the answer. The question goes out as the
// round's requestState, and an answer counts only for the question the tool
// would ask now, so the user always accepted exactly the text they saw. The
// state is not signed: a client could fake it, but a client that fakes
// answers can accept for the user anyway.

import type {
	ClientCapabilities,
	InputRequiredResult,
	McpServer,
	ServerContext,
} from "@modelcontextprotocol/server";
import {
	CLIENT_CAPABILITIES_META_KEY,
	inputRequired,
	inputResponse,
} from "@modelcontextprotocol/server";

const KEY = "confirm";

export type Confirmation =
	/** The user answered `question`. */
	| { answer: "accept" | "cancel" | "decline" }
	/** The client cannot ask the user: it declared no form elicitation. */
	| { answer: "unsupported" }
	/** Return this from the handler; it runs again with the answer. */
	| { ask: InputRequiredResult };

/** The capabilities the client declared for this request. */
function clientCapabilities(
	server: McpServer,
	ctx: ServerContext
): ClientCapabilities | undefined {
	const envelope = ctx.mcpReq.envelope as
		| Record<string, ClientCapabilities | undefined>
		| undefined;
	// 2026-07-28 carries them on every request; a 2025-era connection
	// declared them once, at initialize.
	return (
		envelope?.[CLIENT_CAPABILITIES_META_KEY] ??
		server.server.getClientCapabilities()
	);
}

/**
 * The user's answer to `question`, a yes-or-no question without fields, or
 * the result that asks it.
 */
export function confirm(
	server: McpServer,
	ctx: ServerContext,
	question: string
): Confirmation {
	const elicitation = clientCapabilities(server, ctx)?.elicitation;
	// An empty object means form mode, from before elicitation had modes.
	if (!(elicitation && (elicitation.form || !elicitation.url))) {
		return { answer: "unsupported" };
	}
	const response = inputResponse(ctx.mcpReq.inputResponses, KEY);
	if (response.kind === "elicit" && ctx.mcpReq.requestState() === question) {
		return { answer: response.action };
	}
	return {
		ask: inputRequired({
			inputRequests: {
				[KEY]: inputRequired.elicit({
					message: question,
					requestedSchema: { properties: {}, type: "object" },
				}),
			},
			requestState: question,
		}),
	};
}
