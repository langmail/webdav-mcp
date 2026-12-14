import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server.js";
import type { Capabilities } from "../webdav.js";
import { WebdavError } from "../webdav.js";
import { CANNOT_ASK, DECLINED, newPassword } from "./create-share-links.js";
import { entry, fakeWebdav } from "./fake-webdav.js";

const SHARES = "apps/files_sharing/api/v1/shares";

/** Four groups of five letters and digits, joined by "-". */
const PASSWORD = /^\w{5}(?:-\w{5}){3}$/u;
const LOWER = /[a-z]/u;
const UPPER = /[A-Z]/u;
const DIGIT = /\d/u;

type Sharing = NonNullable<Capabilities["sharing"]>;

const open: Sharing = {
	linkExpiryEnforced: false,
	linkPasswordEnforced: false,
	linkUpload: true,
	links: true,
};

/** A Nextcloud account whose files this server sees from /Work. */
const URL_WORK = "https://cloud.example.com/remote.php/dav/files/alex/Work/";

/** A fake server; `existing` holds the shares by account path. */
function server(
	sharing: Sharing = open,
	existing: Record<string, object[]> = {},
	refuse = false
) {
	const posted: Record<string, string>[] = [];
	const fake = fakeWebdav([entry("/Wedding Photos/"), entry("/Budget.ods")], {
		ocs: (endpoint, params, method) => {
			if (endpoint !== SHARES) {
				throw new Error(`unexpected OCS call ${endpoint}`);
			}
			if (method === "POST") {
				if (refuse) {
					throw new WebdavError(
						"The server's sharing API answered HTTP 403: Not allowed. Nothing was changed.",
						403
					);
				}
				posted.push(params as Record<string, string>);
				return {
					expiration: params.expireDate
						? `${params.expireDate} 00:00:00`
						: null,
					id: posted.length,
					permissions: Number(params.permissions),
					share_type: 3,
					url: `https://cloud.example.com/s/new${posted.length}`,
				};
			}
			return existing[params.path ?? ""] ?? [];
		},
		sharing,
		url: URL_WORK,
	});
	return { ...fake, posted };
}

type Answer = "accept" | "cancel" | "decline" | "none";

/**
 * A client of `webdav`'s server that answers every question with `answer`
 * (or declares no elicitation for "none"), over 2025-era initialize or,
 * with `modern`, protocol revision 2026-07-28.
 */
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
			name: "create_share_links",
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

describe("create_share_links", () => {
	it("asks once with what will be sent, then makes the link", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept");
		const { isError, text } = await call({
			paths: ["Wedding Photos"],
			until: "2027-01-31",
		});
		expect(isError).toBe(false);
		expect(questions).toEqual([
			"Anyone with the link can view /Wedding Photos (folder) until 31 January 2027.\nAllow?",
		]);
		expect(fake.posted).toEqual([
			{
				expireDate: "2027-01-31",
				path: "/Work/Wedding Photos",
				permissions: "1",
				shareType: "3",
			},
		]);
		expect(JSON.parse(text)).toEqual({
			counts: { created: 1 },
			results: [
				{
					access: "view",
					path: "/Wedding Photos",
					status: "created",
					until: "2027-01-31",
					url: "https://cloud.example.com/s/new1",
				},
			],
		});
	});

	it("serves the same question over protocol revision 2026-07-28", async () => {
		const fake = server();
		const { call, questions } = await connect(fake.webdav, "accept", true);
		const body = JSON.parse(
			(await call({ access: "edit", paths: ["/Budget.ods"] })).text
		);
		expect(questions).toEqual([
			"Anyone with the link can view and change /Budget.ods (file) with no end date.\nAllow?",
		]);
		expect(fake.posted[0]?.permissions).toBe("3");
		expect(body.results[0]).toMatchObject({
			access: "edit",
			status: "created",
		});
	});

	const ERAS = [
		["2025-era initialize", false],
		["2026-07-28", true],
	] as const;

	describe.each(ERAS)("over %s", (_era, modern) => {
		it.each(["decline", "cancel"] as const)(
			"shares nothing when the user answers %s",
			async (answer) => {
				const fake = server();
				const { call, questions } = await connect(fake.webdav, answer, modern);
				const body = JSON.parse(
					(await call({ paths: ["/Wedding Photos", "/Budget.ods"] })).text
				);
				expect(questions).toHaveLength(1);
				expect(questions[0]).toContain("/Wedding Photos (folder)");
				expect(questions[0]).toContain("/Budget.ods (file)");
				expect(body.counts).toEqual({ declined: 2 });
				expect(body.note).toBe(DECLINED);
				expect(fake.posted).toEqual([]);
			}
		);

		it("refuses when the client cannot ask the user", async () => {
			const fake = server();
			const { call } = await connect(fake.webdav, "none", modern);
			const { isError, text } = await call({ paths: ["/Wedding Photos"] });
			expect(isError).toBe(true);
			expect(text).toBe(CANNOT_ASK);
			expect(fake.posted).toEqual([]);
		});
	});

	it("returns reused links when the client cannot ask about the rest", async () => {
		const fake = server(open, {
			"/Work/Budget.ods": [
				{ permissions: 1, share_type: 3, url: "https://cloud.example.com/s/b" },
			],
		});
		const { call } = await connect(fake.webdav, "none");
		const { isError, text } = await call({
			paths: ["/Budget.ods", "/Wedding Photos"],
		});
		expect(isError).toBe(false);
		const body = JSON.parse(text);
		expect(body.counts).toEqual({ already_shared: 1, failed: 1 });
		expect(body.note).toBe(CANNOT_ASK);
		expect(fake.posted).toEqual([]);
	});

	it("reuses a link that already does the same, without asking", async () => {
		const fake = server(open, {
			"/Work/Wedding Photos": [
				{
					id: 4,
					permissions: 1,
					share_type: 3,
					url: "https://cloud.example.com/s/old",
				},
			],
		});
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse((await call({ paths: ["/Wedding Photos"] })).text);
		expect(body.results).toEqual([
			{
				access: "view",
				path: "/Wedding Photos",
				status: "already_shared",
				url: "https://cloud.example.com/s/old",
			},
		]);
		expect(questions).toEqual([]);
		expect(fake.posted).toEqual([]);
		// Wider access asks again.
		await call({ access: "edit", paths: ["/Wedding Photos"] });
		expect(questions).toHaveLength(1);
		expect(fake.posted[0]?.permissions).toBe("15");
	});

	it("asks again for a link that ends when none was asked to", async () => {
		const fake = server(open, {
			"/Work/Budget.ods": [
				{
					expiration: "2026-12-20 00:00:00",
					permissions: 1,
					share_type: 3,
					url: "https://cloud.example.com/s/soon",
				},
			],
		});
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse((await call({ paths: ["/Budget.ods"] })).text);
		expect(questions).toHaveLength(1);
		expect(body.results[0]).toMatchObject({ status: "created" });
	});

	it("follows the server's password and expiry rules from its capabilities", async () => {
		const fake = server({
			...open,
			linkDays: 30,
			linkExpiryEnforced: true,
			linkPasswordEnforced: true,
		});
		const { call, questions } = await connect(fake.webdav, "accept");
		const body = JSON.parse(
			(await call({ paths: ["/Budget.ods"], until: "2027-06-30" })).text
		);
		expect(questions).toEqual([
			"Anyone with the link and its password can view /Budget.ods (file) until 13 January 2027.\nAllow?",
		]);
		const password = fake.posted[0]?.password ?? "";
		expect(password).toMatch(PASSWORD);
		expect(fake.posted[0]?.expireDate).toBe("2027-01-13");
		expect(body.results[0]).toMatchObject({
			password,
			status: "created",
			until: "2027-01-13",
		});
		expect(body.note).toContain("at most 30 days");
		expect(body.note).toContain("send it to the people separately");
	});

	it("says what it cannot do before asking", async () => {
		const noUpload = server({ ...open, linkUpload: false });
		const one = await connect(noUpload.webdav, "accept");
		const body = JSON.parse(
			(await one.call({ access: "edit", paths: ["/Wedding Photos", "/Nope"] }))
				.text
		);
		expect(body.counts).toEqual({ failed: 2 });
		expect(body.results[0].note).toContain("cannot make an edit link");
		expect(body.results[1].note).toContain("does not exist");
		expect(one.questions).toEqual([]);

		const noLinks = await connect(
			server({ ...open, links: false }).webdav,
			"accept"
		);
		const refused = await noLinks.call({ paths: ["/Budget.ods"] });
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("does not allow public links");

		const past = await one.call({
			paths: ["/Budget.ods"],
			until: "2026-12-14",
		});
		expect(past.isError).toBe(true);
		expect(past.text).toContain("not after today");
	});

	it("reports the server's refusal per path", async () => {
		const fake = server(open, {}, true);
		const { call } = await connect(fake.webdav, "accept");
		const body = JSON.parse((await call({ paths: ["/Budget.ods"] })).text);
		expect(body.results[0]).toMatchObject({ status: "failed" });
		expect(body.results[0].note).toContain("403");
	});

	it("makes up passwords with upper and lower case letters and digits", () => {
		for (let i = 0; i < 50; i += 1) {
			const password = newPassword();
			expect(password).toMatch(LOWER);
			expect(password).toMatch(UPPER);
			expect(password).toMatch(DIGIT);
		}
	});
});
