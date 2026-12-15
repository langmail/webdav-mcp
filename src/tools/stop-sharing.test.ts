import { describe, expect, it } from "vitest";
import { WebdavError } from "../webdav.js";
import { entry, fakeWebdav } from "./fake-webdav.js";
import { ABOVE_ROOT } from "./list-shares.js";
import { LINK_GONE, stopSharing } from "./stop-sharing.js";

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
const URL_WORK =
	"https://cloud.example.com/remote.php/dav/files/alex/Work/Docs/";

/** Shares by account path, as the OCS Share API answers. */
const shares = (): Record<string, object[]> => ({
	"/Work": [
		{
			id: 1,
			path: "/Work",
			permissions: 1,
			share_type: 3,
			url: "https://cloud.example.com/s/above",
		},
	],
	"/Work/Docs/Clients": [
		{
			id: "2",
			path: "/Work/Docs/Clients",
			permissions: 1,
			share_type: 1,
			share_with: "accounting",
			share_with_displayname: "Accounting",
		},
		{
			id: "6",
			path: "/Work/Docs/Clients",
			permissions: 1,
			share_type: 0,
			share_with: "sam",
			share_with_displayname: "Sam Example",
		},
	],
	"/Work/Docs/Clients/Contracts": [
		{
			id: "3",
			path: "/Work/Docs/Clients/Contracts",
			permissions: 31,
			share_type: 0,
			share_with: "sam",
			share_with_displayname: "Sam Example",
		},
		{
			id: "4",
			label: "For the lawyer",
			path: "/Work/Docs/Clients/Contracts",
			permissions: 1,
			share_type: 3,
			url: "https://cloud.example.com/s/lawyer",
		},
		{
			id: "5",
			path: "/Work/Docs/Clients/Contracts",
			permissions: 1,
			share_type: 3,
			url: "https://cloud.example.com/s/open",
		},
	],
});

/** A fake server; `refuse` names share ids whose DELETE fails. */
function server(refuse: string[] = []) {
	const byPath = shares();
	const fake = fakeWebdav(
		[entry("/Clients/"), entry("/Clients/Contracts/"), entry("/Notes/")],
		{
			ocs: (endpoint, params, method) => {
				if (method === "DELETE") {
					const id = endpoint.slice(SHARES.length + 1);
					if (refuse.includes(id)) {
						throw new WebdavError(
							"The server's sharing API answered HTTP 403: Not allowed. Nothing was changed.",
							403
						);
					}
					for (const [path, list] of Object.entries(byPath)) {
						byPath[path] = list.filter(
							(s) => String((s as { id: unknown }).id) !== id
						);
					}
					return [];
				}
				if (endpoint !== SHARES || params.reshares !== "true") {
					throw new Error(`unexpected OCS call ${endpoint}`);
				}
				return byPath[params.path ?? ""] ?? [];
			},
			sharing,
			url: URL_WORK,
		}
	);
	return fake;
}

const deletes = (calls: { endpoint: string; method: string }[]) =>
	calls.filter((c) => c.method === "DELETE").map((c) => c.endpoint);

describe("stop_sharing", () => {
	it("turns off every link of a path and keeps the other shares", async () => {
		const { ocsCalls, webdav } = server();
		const result = await stopSharing(webdav, {
			path: "Clients/Contracts",
			with: ["link"],
		});
		expect(result.isError).toBeFalsy();
		const body = JSON.parse(textOf(result));
		expect(body.counts).toEqual({ stopped: 1 });
		expect(body.results[0].status).toBe("stopped");
		expect(body.results[0].shares.map((s: { url: string }) => s.url)).toEqual([
			"https://cloud.example.com/s/lawyer",
			"https://cloud.example.com/s/open",
		]);
		expect(body.note).toBe(LINK_GONE);
		expect(deletes(ocsCalls)).toEqual([`${SHARES}/4`, `${SHARES}/5`]);
	});

	it("stops by name or link url, and is safe to repeat", async () => {
		const { ocsCalls, webdav } = server();
		const args = {
			path: "/Clients/Contracts",
			with: ["For the lawyer", "https://cloud.example.com/s/open/"],
		};
		const first = JSON.parse(textOf(await stopSharing(webdav, args)));
		expect(first.counts).toEqual({ stopped: 2 });
		expect(deletes(ocsCalls)).toEqual([`${SHARES}/4`, `${SHARES}/5`]);
		const again = JSON.parse(textOf(await stopSharing(webdav, args)));
		expect(again.counts).toEqual({ not_shared: 2 });
		expect(again.note).toBeUndefined();
	});

	it("matches an id and stops a share two entries name once", async () => {
		const { ocsCalls, webdav } = server();
		const body = JSON.parse(
			textOf(
				await stopSharing(webdav, {
					path: "/Clients/Contracts",
					with: [
						"sam",
						"Sam Example",
						"link",
						"https://cloud.example.com/s/open",
					],
				})
			)
		);
		expect(body.counts).toEqual({ stopped: 4 });
		expect(deletes(ocsCalls)).toEqual([
			`${SHARES}/3`,
			`${SHARES}/4`,
			`${SHARES}/5`,
		]);
	});

	it("says when the person keeps access through a folder above", async () => {
		const { webdav } = server();
		const body = JSON.parse(
			textOf(
				await stopSharing(webdav, { path: "/Clients/Contracts", with: ["sam"] })
			)
		);
		expect(body.results[0]).toMatchObject({
			status: "stopped",
			via: "/Clients",
		});
		expect(body.results[0].note).toContain("/Clients above it remains");
	});

	it("refuses access that comes from a folder above, naming it", async () => {
		const { ocsCalls, webdav } = server();
		const body = JSON.parse(
			textOf(
				await stopSharing(webdav, {
					path: "/Clients/Contracts",
					with: ["Accounting"],
				})
			)
		);
		expect(body.results[0]).toMatchObject({
			status: "failed",
			via: "/Clients",
			with: "Accounting",
		});
		expect(body.results[0].note).toContain("stop_sharing with path /Clients");
		expect(deletes(ocsCalls)).toEqual([]);
	});

	it("says a share above this server's folder cannot be stopped here", async () => {
		const { ocsCalls, webdav } = server();
		const body = JSON.parse(
			textOf(await stopSharing(webdav, { path: "/Clients", with: ["link"] }))
		);
		expect(body.results[0]).toMatchObject({
			status: "failed",
			via: ABOVE_ROOT,
		});
		expect(body.results[0].note).toContain("web interface");
		expect(JSON.stringify(body)).not.toContain("s/above");
		expect(deletes(ocsCalls)).toEqual([]);
	});

	it("stops every share of the path when no one is named", async () => {
		const { ocsCalls, webdav } = server(["3"]);
		const body = JSON.parse(
			textOf(await stopSharing(webdav, { path: "/Clients/Contracts" }))
		);
		expect(body.counts).toEqual({ failed: 1, stopped: 2 });
		expect(body.results[0].note).toContain("HTTP 403");
		expect(body.results[0].note).toContain("only by them");
		expect(body.note).toContain(LINK_GONE);
		expect(body.note).toContain("folder /Clients above it remains");
		expect(deletes(ocsCalls)).toEqual([
			`${SHARES}/3`,
			`${SHARES}/4`,
			`${SHARES}/5`,
		]);
	});

	it("changes nothing on a path that is only shared through folders above", async () => {
		const { ocsCalls, webdav } = server();
		const body = JSON.parse(
			textOf(await stopSharing(webdav, { path: "/Notes" }))
		);
		expect(body.results).toEqual([]);
		expect(body.note).toContain("itself is not shared");
		expect(body.note).toContain("web interface");
		expect(deletes(ocsCalls)).toEqual([]);
	});

	it("says a missing item does not exist", async () => {
		const { ocsCalls, webdav } = server();
		const result = await stopSharing(webdav, { path: "/Nope" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("/Nope does not exist");
		expect(ocsCalls).toEqual([]);
	});

	it.each([
		["on other servers", { sharing, url: "https://dav.example.com/dav/" }],
		["when it is off", {}],
	])("says sharing is not available %s", async (_, options) => {
		const { ocsCalls, webdav } = fakeWebdav([entry("/Contracts/")], {
			ocs: () => [],
			...options,
		});
		const result = await stopSharing(webdav, { path: "/Contracts" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Sharing is not available here");
		expect(ocsCalls).toEqual([]);
	});
});
