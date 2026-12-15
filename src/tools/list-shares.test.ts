import { describe, expect, it } from "vitest";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { ABOVE_ROOT, listShares, PAGE_SIZE } from "./list-shares.js";

const textOf = (result: { content: unknown[] }): string =>
	(result.content[0] as { text: string }).text;

const SHARES = "apps/files_sharing/api/v1/shares";
const sharing = {
	linkExpiryEnforced: false,
	linkPasswordEnforced: false,
	linkUpload: true,
	links: true,
};

/** A Nextcloud account whose files this server sees from /Work/Docs. */
const URL_WORK = "https://cloud.example.com/remote.php/dav/files/alex/Work/";

/** Shares by account path, as the OCS Share API answers. */
const byPath: Record<string, object[]> = {
	"/Work": [
		{
			label: "Whole work folder",
			password: "$2y$10$hash",
			path: "/Work",
			permissions: 1,
			share_type: 3,
			share_with: "$2y$10$hash",
			url: "https://cloud.example.com/s/above",
		},
		{
			path: "/Work",
			permissions: 31,
			share_type: 1,
			share_with: "accounting",
			share_with_displayname: "Accounting",
		},
	],
	"/Work/Docs": [],
	"/Work/Docs/Contracts": [
		{
			expiration: "2027-01-31 00:00:00",
			path: "/Work/Docs/Contracts",
			permissions: 1,
			share_type: 0,
			share_with: "sam",
			share_with_displayname: "Sam Example",
		},
	],
	"/Work/Docs/Contracts/Lease.pdf": [
		{
			label: "",
			password: null,
			path: "/Work/Docs/Contracts/Lease.pdf",
			permissions: 1,
			share_type: 3,
			share_with: null,
			url: "https://cloud.example.com/s/lease",
		},
		{
			password: "$2y$10$other",
			path: "/Work/Docs/Contracts/Lease.pdf",
			permissions: 3,
			share_type: 4,
			share_with: "landlord@example.org",
			share_with_displayname: "",
		},
		{
			path: "/Work/Docs/Contracts/Lease.pdf",
			permissions: 4,
			share_type: 3,
			url: "https://cloud.example.com/s/drop",
		},
	],
};

const all = [
	...Object.values(byPath).flat(),
	{
		path: "/Private/Diary.md",
		permissions: 1,
		share_type: 0,
		share_with: "sam",
	},
	{
		path: "/Work/Docsx/Other.md",
		permissions: 1,
		share_type: 0,
		share_with: "sam",
	},
];

const ocs = (endpoint: string, params: Partial<Record<string, string>>) => {
	if (endpoint !== SHARES || params.reshares !== "true") {
		throw new Error(`unexpected OCS call ${endpoint}`);
	}
	if (params.path === undefined) {
		return all;
	}
	const shares = byPath[params.path];
	if (!shares) {
		throw new WebdavError("HTTP 404: Wrong path", 404);
	}
	return shares;
};

const tree = [entry("/Contracts/"), entry("/Contracts/Lease.pdf")];

const server = () =>
	fakeWebdav(tree, { ocs, root: "Docs", sharing, url: URL_WORK });

describe("list_shares", () => {
	it("lists a file's shares and those of the folders above it", async () => {
		const { ocsCalls, webdav } = server();
		const result = await listShares(webdav, {
			offset: 0,
			path: "Contracts/Lease.pdf",
		});
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(textOf(result))).toEqual({
			path: "/Contracts/Lease.pdf",
			shares: [
				{
					access: "view",
					has_password: true,
					via: ABOVE_ROOT,
					who: { name: "Anyone with the link", type: "link" },
				},
				{
					access: "edit",
					via: ABOVE_ROOT,
					who: { id: "accounting", name: "Accounting", type: "group" },
				},
				{
					access: "view",
					until: "2027-01-31",
					via: "/Contracts",
					who: { id: "sam", name: "Sam Example", type: "user" },
				},
				{
					access: "view",
					has_password: false,
					url: "https://cloud.example.com/s/lease",
					who: { name: "Anyone with the link", type: "link" },
				},
				{
					access: "edit",
					has_password: true,
					who: {
						id: "landlord@example.org",
						name: "landlord@example.org",
						type: "email",
					},
				},
				{
					access: "upload",
					has_password: false,
					url: "https://cloud.example.com/s/drop",
					who: { name: "Anyone with the link", type: "link" },
				},
			],
		});
		expect(textOf(result)).not.toContain("$2y$");
		expect(textOf(result)).not.toContain("s/above");
		expect(textOf(result)).not.toContain("Whole work folder");
		expect(ocsCalls.map((c) => c.params.path)).toEqual([
			"/Work",
			"/Work/Docs",
			"/Work/Docs/Contracts",
			"/Work/Docs/Contracts/Lease.pdf",
		]);
	});

	it("lists everything shared inside the folder, and access from above it", async () => {
		const { webdav } = server();
		const result = JSON.parse(textOf(await listShares(webdav, { offset: 0 })));
		expect(
			result.shares.map(
				(s: { path?: string; via?: string; who: { name: string } }) =>
					`${s.path ?? s.via} ${s.who.name}`
			)
		).toEqual([
			`${ABOVE_ROOT} Anyone with the link`,
			`${ABOVE_ROOT} Accounting`,
			"/Contracts Sam Example",
			"/Contracts/Lease.pdf Anyone with the link",
			"/Contracts/Lease.pdf landlord@example.org",
			"/Contracts/Lease.pdf Anyone with the link",
		]);
		expect(result.total).toBe(6);
		expect(result.next_offset).toBeUndefined();
		expect(JSON.stringify(result)).not.toContain("Diary");
		expect(JSON.stringify(result)).not.toContain("Docsx");
	});

	it("says when nothing is shared", async () => {
		const { webdav } = fakeWebdav([entry("/Notes/")], {
			ocs: () => [],
			sharing,
		});
		const result = JSON.parse(
			textOf(await listShares(webdav, { offset: 0, path: "/Notes" }))
		);
		expect(result.shares).toEqual([]);
		expect(result.note).toContain("Nobody else can open /Notes");
	});

	it("says a missing item does not exist", async () => {
		const { ocsCalls, webdav } = server();
		const result = await listShares(webdav, {
			offset: 0,
			path: "/Contracts/Nope.pdf",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("/Contracts/Nope.pdf does not exist");
		expect(ocsCalls).toEqual([]);
	});

	it("pages through many shares", async () => {
		const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => ({
			path: `/Contracts/${i}.pdf`,
			permissions: 1,
			share_type: 0,
			share_with: "sam",
		}));
		const { webdav } = fakeWebdav([], { ocs: () => many, sharing });
		const first = JSON.parse(textOf(await listShares(webdav, { offset: 0 })));
		expect(first.shares).toHaveLength(PAGE_SIZE);
		expect(first.next_offset).toBe(PAGE_SIZE);
		expect(first.total).toBe(PAGE_SIZE + 3);
		const second = JSON.parse(
			textOf(await listShares(webdav, { offset: PAGE_SIZE }))
		);
		expect(second.shares).toHaveLength(3);
		expect(second.next_offset).toBeUndefined();
	});

	it("says when the server could not be asked whether it shares", async () => {
		const { ocsCalls, webdav } = fakeWebdav([], { ocs, unanswered: true });
		const result = await listShares(webdav, { offset: 0 });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Could not ask the server");
		expect(ocsCalls).toEqual([]);
	});

	it.each([
		["on other servers", { ocs, sharing, url: "https://dav.example.com/dav/" }],
		["when it is off", { ocs }],
	])("says sharing is not available %s", async (_, options) => {
		const { ocsCalls, webdav } = fakeWebdav([], options);
		const result = await listShares(webdav, {
			offset: 0,
			path: "/Contracts",
		});
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Sharing is not available here");
		expect(ocsCalls).toEqual([]);
	});

	it("refuses a path out of the root before asking the server", async () => {
		const { ocsCalls, webdav } = server();
		const result = await listShares(webdav, {
			offset: 0,
			path: "/../Private",
		});
		expect(result.isError).toBe(true);
		expect(ocsCalls).toEqual([]);
	});
});
