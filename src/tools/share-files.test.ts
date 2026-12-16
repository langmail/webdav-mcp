import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server.js";
import type { Capabilities } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { DECLINED } from "./create-share-links.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { CANNOT_ASK } from "./share-files.js";

const SHARES = "apps/files_sharing/api/v1/shares";
const SHAREES = "apps/files_sharing/api/v1/sharees";

type Sharing = NonNullable<Capabilities["sharing"]>;

const open: Sharing = {
	linkExpiryEnforced: false,
	linkPasswordEnforced: false,
	linkUpload: true,
	links: true,
};

/** A Nextcloud account whose files this server sees from /Work. */
const URL_WORK = "https://cloud.example.com/remote.php/dav/files/alex/Work/";

const user = (id: string, label: string, email?: string) => ({
	label,
	shareWithDisplayNameUnique: email ?? id,
	value: { shareType: 0, shareWith: id },
});

/** What the server's people search finds, by search term. */
const SEARCH: Record<string, object> = {
	"alex@example.com": {
		exact: {
			emails: [
				{
					label: "alex@example.com",
					value: { shareType: 4, shareWith: "alex@example.com" },
				},
			],
			remotes: [
				{
					label: "alex (example.com)",
					value: { shareType: 6, shareWith: "alex@example.com" },
				},
			],
			users: [],
		},
		users: [],
	},
	family: {
		exact: {
			groups: [{ label: "Family", value: { shareType: 1, shareWith: "fam" } }],
		},
	},
	Alexa: {
		exact: { users: [] },
		users: [user("alexander", "Alexander Example")],
	},
	"boss@example.com": {
		exact: {
			emails: [
				{
					label: "boss@example.com",
					value: { shareType: 4, shareWith: "boss@example.com" },
				},
			],
			// Another user whose display name is the address.
			users: [user("mallory", "boss@example.com")],
		},
	},
	nobody: { exact: { users: [] }, users: [] },
	Sam: {
		exact: { users: [user("sam", "Sam", "sam@example.org")] },
		users: [user("samantha", "Samantha Example")],
	},
	"sam@example.org": {
		exact: {
			emails: [
				{
					label: "sam@example.org",
					value: { shareType: 4, shareWith: "sam@example.org" },
				},
			],
			users: [user("sam", "Sam", "sam@example.org")],
		},
	},
	// ownCloud 10 sends no email, finds the account by it under exact, and
	// offers an address without one only as a federated share.
	"robin@example.org": {
		exact: {
			groups: [],
			remotes: [],
			users: [
				{ label: "Robin", value: { shareType: 0, shareWith: "robin" } },
				// Another user whose display name is the address.
				{
					label: "robin@example.org",
					value: { shareType: 0, shareWith: "mallory" },
				},
			],
		},
		groups: [],
		remotes: [],
		users: [],
	},
	"guest@example.org": {
		exact: {
			groups: [],
			remotes: [
				{
					label: "guest@example.org",
					value: { shareType: 6, shareWith: "guest@example.org" },
				},
			],
			users: [],
		},
		users: [],
	},
	// An ownCloud user whose display name is the address.
	"eve@example.org": {
		exact: {
			users: [
				{
					label: "eve@example.org",
					value: { shareType: 0, shareWith: "mallory" },
				},
			],
		},
	},
	Taylor: {
		exact: {
			users: [
				user("taylor1", "Taylor", "taylor@example.org"),
				user("taylor2", "Taylor", "t2@example.org"),
			],
		},
	},
};

/** A fake server; `existing` holds the shares by account path. */
function server(existing: Record<string, object[]> = {}, refuse = false) {
	const sent: { method: string; params: Record<string, string> }[] = [];
	const fake = fakeWebdav([entry("/Tax 2025/"), entry("/Budget.ods")], {
		ocs: (endpoint, params, method) => {
			if (endpoint === SHAREES) {
				// The server's search ignores case.
				const search = (params.search ?? "").toLowerCase();
				return (
					Object.entries(SEARCH).find(
						([k]) => k.toLowerCase() === search
					)?.[1] ?? {}
				);
			}
			if (!endpoint.startsWith(SHARES)) {
				throw new Error(`unexpected OCS call ${endpoint}`);
			}
			if (method === "GET") {
				return existing[params.path ?? ""] ?? [];
			}
			if (refuse) {
				throw new WebdavError(
					"The server's sharing API answered HTTP 403: Not allowed. Nothing was changed.",
					403
				);
			}
			sent.push({ method, params: params as Record<string, string> });
			return {
				expiration: params.expireDate ? `${params.expireDate} 23:59:59` : null,
				id: sent.length,
				permissions: Number(params.permissions),
				share_type: Number(params.shareType ?? 0),
			};
		},
		sharing: open,
		url: URL_WORK,
	});
	return { ...fake, sent };
}

type Answer = "accept" | "cancel" | "decline" | "none";

/** A client that answers every question with `answer`, as in create_share_links' tests. */
async function connect(
	webdav: ReturnType<typeof server>["webdav"],
	answer: Answer,
	modern = false
) {
	const questions: string[] = [];
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const client = new Client(
		{ name: "test", version: "0.0.0" },
		{
			...(answer !== "none" && {
				capabilities: { elicitation: { form: {} } },
			}),
			...(modern && {
				versionNegotiation: { mode: { pin: "2026-07-28" } },
			}),
		}
	);
	if (answer !== "none") {
		client.setRequestHandler("elicitation/create", (request) => {
			questions.push(request.params.message);
			return Promise.resolve(
				answer === "accept"
					? { action: "accept" as const, content: {} }
					: { action: answer }
			);
		});
	}
	if (modern) {
		serveStdio(() => createServer("everything", webdav), {
			transport: serverSide,
		});
	} else {
		await (await createServer("everything", webdav)).connect(serverSide);
	}
	await client.connect(clientSide);
	const call = async (args: Record<string, unknown>) => {
		const result = (await client.callTool({
			arguments: args,
			name: "share_files",
		})) as { content: { text: string }[]; isError?: boolean };
		const text = result.content[0]?.text ?? "";
		return { isError: result.isError === true, text };
	};
	return { call, questions };
}

beforeEach(() => {
	vi.useFakeTimers({ now: new Date("2026-12-14T10:00:00Z"), toFake: ["Date"] });
});

afterEach(() => {
	vi.useRealTimers();
});

const ERAS = [
	["2025-era initialize", false],
	["2026-07-28", true],
] as const;

describe("share_files", () => {
	it.each(ERAS)(
		"asks once naming who gets what, then shares (%s)",
		async (_era, modern) => {
			const fake = server();
			const { call, questions } = await connect(fake.webdav, "accept", modern);
			const { isError, text } = await call({
				note: "For the tax return",
				paths: ["Tax 2025"],
				until: "2027-04-30",
				with: ["Sam"],
			});
			expect(isError).toBe(false);
			expect(questions).toEqual([
				'Sam (user sam, sam@example.org) can view /Tax 2025 (folder) until 30 April 2027.\nThe server may email Sam about it.\nWith the note: "For the tax return"\nAllow?',
			]);
			expect(fake.sent).toEqual([
				{
					method: "POST",
					params: {
						expireDate: "2027-04-30",
						note: "For the tax return",
						path: "/Work/Tax 2025",
						permissions: "1",
						shareType: "0",
						shareWith: "sam",
					},
				},
			]);
			expect(JSON.parse(text)).toEqual({
				counts: { shared: 1 },
				results: [
					{
						access: "view",
						path: "/Tax 2025",
						status: "shared",
						until: "2027-04-30",
						who: {
							email: "sam@example.org",
							id: "sam",
							name: "Sam",
							type: "user",
						},
					},
				],
			});
		}
	);

	it("shares with groups and email addresses, and says the server emails them", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(
				await call({
					access: "edit",
					paths: ["/Budget.ods"],
					with: ["family", "alex@example.com"],
				})
			).text
		);
		expect(questions).toEqual([
			"Family (group fam) can view and change /Budget.ods (file) with no end date unless the server sets one.\nalex@example.com (email) can view and change /Budget.ods (file) with no end date unless the server sets one.\nThe server emails alex@example.com a link to it.\nThe server may email Family about it.\nAllow?",
		]);
		expect(
			fake.sent.map((s) => [s.params.shareType, s.params.permissions])
		).toEqual([
			["1", "3"],
			["4", "3"],
		]);
		expect(body.counts).toEqual({ shared: 2 });
	});

	it("takes an address that is also a user's email as two matches", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["SAM@example.org"] })).text
		);
		expect(questions).toEqual([]);
		expect(body.results[0]).toMatchObject({ status: "ambiguous" });
		expect(
			body.results[0].candidates.map((c: { type: string }) => c.type)
		).toEqual(["user", "email"]);
	});

	it("shares with the ownCloud account the server finds by its address", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["Robin@example.org"] })).text
		);
		expect(questions).toEqual([
			"Robin (user robin, Robin@example.org) can view /Budget.ods (file) with no end date unless the server sets one.\nThe server may email Robin about it.\nAllow?",
		]);
		expect(fake.sent[0]?.params).toMatchObject({
			shareType: "0",
			shareWith: "robin",
		});
		expect(body.results[0]).toMatchObject({
			status: "shared",
			who: { id: "robin", type: "user" },
		});
	});

	it("says an ownCloud server shares only with accounts when no account has the address", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(
				await call({
					paths: ["/Budget.ods"],
					with: ["guest@example.org", "eve@example.org"],
				})
			).text
		);
		expect(questions).toEqual([]);
		expect(fake.sent).toEqual([]);
		expect(body.counts).toEqual({ failed: 2 });
		expect(body.results[0]).toMatchObject({
			status: "failed",
			with: "guest@example.org",
		});
		expect(body.results[0].note).toContain(
			"shares only with its accounts, not with this email address"
		);
		expect(body.results[0].note).toContain("create_share_links");
		// Found only by a display name, never as the address.
		expect(body.results[1]).toMatchObject({
			status: "failed",
			with: "eve@example.org",
		});
		expect(body.results[1].note).toContain("No account on this server");
		expect(body.results[1].candidates).toBeUndefined();
	});

	it("never matches an address against a display name", async () => {
		const fake = server();
		const { call } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["boss@example.com"] })).text
		);
		expect(fake.sent[0]?.params).toMatchObject({
			shareType: "4",
			shareWith: "boss@example.com",
		});
		expect(body.results[0]).toMatchObject({ status: "shared" });
	});

	it("matches names exactly, offering the closest candidates on a miss", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["Alexa"] })).text
		);
		expect(questions).toEqual([]);
		expect(body.results[0]).toMatchObject({ status: "failed", with: "Alexa" });
		expect(body.results[0].candidates).toEqual([
			{ id: "alexander", name: "Alexander Example", type: "user" },
		]);
	});

	it("returns names that match none or several with the candidates, asking nothing for them", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["Taylor", "nobody"] })).text
		);
		expect(questions).toEqual([]);
		expect(fake.sent).toEqual([]);
		expect(body.counts).toEqual({ ambiguous: 1, failed: 1 });
		expect(body.results[0]).toMatchObject({
			status: "ambiguous",
			with: "Taylor",
		});
		expect(body.results[0].candidates.map((c: { id: string }) => c.id)).toEqual(
			["taylor1", "taylor2"]
		);
		expect(body.results[1]).toMatchObject({ status: "failed", with: "nobody" });
		expect(body.results[1].path).toBeUndefined();
	});

	it("asks nothing for a share that already gives that, and asks again to change one", async () => {
		const fake = server({
			"/Work/Tax 2025": [
				{
					expiration: "2027-04-30 23:59:59",
					id: 7,
					permissions: 1,
					share_type: 0,
					share_with: "sam",
				},
			],
		});
		const { call, questions } = await connect(fake.webdav, "accept");
		const same = JSON.parse(
			(await call({ paths: ["/Tax 2025"], until: "2027-04-30", with: ["Sam"] }))
				.text
		);
		expect(same.results).toEqual([
			{
				access: "view",
				path: "/Tax 2025",
				status: "already_shared",
				until: "2027-04-30",
				who: {
					email: "sam@example.org",
					id: "sam",
					name: "Sam",
					type: "user",
				},
			},
		]);
		expect(questions).toEqual([]);

		const wider = JSON.parse(
			(await call({ access: "edit", paths: ["/Tax 2025"], with: ["Sam"] })).text
		);
		expect(questions).toEqual([
			"Sam (user sam, sam@example.org) can view, add, change and delete files in /Tax 2025 (folder) until 30 April 2027, changed from view until 30 April 2027.\nThe server may email Sam about it.\nAllow?",
		]);
		expect(fake.sent).toEqual([
			{ method: "PUT", params: { permissions: "15" } },
		]);
		expect(fake.ocsCalls.at(-1)?.endpoint).toBe(`${SHARES}/7`);
		expect(wider.results[0]).toMatchObject({ status: "updated" });
	});

	it("treats a new note as a change", async () => {
		const fake = server({
			"/Work/Budget.ods": [
				{
					id: 3,
					note: "old",
					permissions: 1,
					share_type: 0,
					share_with: "sam",
				},
			],
		});
		const { call, questions } = await connect(fake.webdav, "accept");
		await call({ note: "new", paths: ["/Budget.ods"], with: ["Sam"] });
		expect(questions).toHaveLength(1);
		expect(fake.sent[0]).toEqual({
			method: "PUT",
			params: { note: "new", permissions: "1" },
		});
	});

	describe.each(ERAS)("over %s", (_era, modern) => {
		it.each(["decline", "cancel"] as const)(
			"shares nothing when the user answers %s",
			async (answer) => {
				const fake = server();
				const { call, questions } = await connect(fake.webdav, answer, modern);
				const body = JSON.parse(
					(await call({ paths: ["/Tax 2025", "/Budget.ods"], with: ["Sam"] }))
						.text
				);
				expect(questions).toHaveLength(1);
				expect(body.counts).toEqual({ declined: 2 });
				expect(body.note).toBe(DECLINED);
				expect(fake.sent).toEqual([]);
			}
		);

		it("refuses when the client cannot ask the user", async () => {
			const fake = server();
			const { call } = await connect(fake.webdav, "none", modern);
			const { isError, text } = await call({
				paths: ["/Tax 2025"],
				with: ["Sam"],
			});
			expect(isError).toBe(true);
			expect(text).toBe(CANNOT_ASK);
			expect(fake.sent).toEqual([]);
		});
	});

	it("says what it cannot do before asking", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Nope"], with: ["Sam"] })).text
		);
		expect(body.results[0].note).toContain("does not exist");
		const past = await call({
			paths: ["/Budget.ods"],
			until: "2026-12-14",
			with: ["Sam"],
		});
		expect(past.isError).toBe(true);
		expect(past.text).toContain("not after today");
		expect(questions).toEqual([]);
	});

	it("says sharing is not available on a server without it", async () => {
		const fake = fakeWebdav([entry("/Budget.ods")], { url: URL_WORK });
		const { call } = await connect(
			fake.webdav as ReturnType<typeof server>["webdav"],
			"accept"
		);
		const { isError, text } = await call({
			paths: ["/Budget.ods"],
			with: ["Sam"],
		});
		expect(isError).toBe(true);
		expect(text).toContain("Sharing is not available here");
	});

	it("reports the server's refusal per path and recipient", async () => {
		const fake = server({}, true);
		const { call } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], with: ["Sam"] })).text
		);
		expect(body.results[0]).toMatchObject({
			status: "failed",
			who: { id: "sam" },
		});
		expect(body.results[0].note).toContain("403");
	});
});
