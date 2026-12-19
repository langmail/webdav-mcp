import { describe, expect, it } from "vitest";
import { createWebdav, etagOf, WebdavError } from "./webdav.js";

const env = {
	WEBDAV_PASSWORD: "secret",
	WEBDAV_URL: "https://dav.example.com/dav/",
	WEBDAV_USERNAME: "alex",
};

interface Call {
	body?: BodyInit | null;
	headers: Headers;
	method: string;
	redirect: RequestRedirect | undefined;
	url: string;
}

/** A fetch that records each call and answers with `responses` in turn. */
function stubFetch(...responses: Response[]) {
	const calls: Call[] = [];
	const fetchImpl = ((input: URL | RequestInfo, init?: RequestInit) => {
		calls.push({
			body: init?.body,
			headers: new Headers(init?.headers),
			method: init?.method ?? "GET",
			redirect: init?.redirect,
			url: String(input),
		});
		const next = responses.shift();
		if (!next) {
			throw new Error("unexpected request");
		}
		return Promise.resolve(next);
	}) as typeof fetch;
	return { calls, fetchImpl };
}

const multistatus = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/dav/Reports/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
        <d:getlastmodified>Mon, 07 Dec 2026 09:00:00 GMT</d:getlastmodified>
        <d:getetag>"folder-1"</d:getetag>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><d:getcontentlength/><d:getcontenttype/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>https://dav.example.com/dav/Reports/Q%26A%202026.pdf</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength>12345</d:getcontentlength>
        <d:getcontenttype>application/pdf</d:getcontenttype>
        <d:getlastmodified>Sun, 06 Dec 2026 18:30:00 GMT</d:getlastmodified>
        <d:getetag>"abc"</d:getetag>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/Reports/Archive/</d:href>
    <d:propstat>
      <d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>https://other.example/dav/Reports/elsewhere.txt</d:href>
    <d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
</d:multistatus>`;

describe("propfind", () => {
	it("lists a folder with Depth 1 and parses the entries", async () => {
		const { calls, fetchImpl } = stubFetch(
			new Response(multistatus, { status: 207 })
		);
		const entries = await createWebdav(env, fetchImpl).propfind("/Reports", 1);
		expect(calls[0]?.method).toBe("PROPFIND");
		expect(calls[0]?.url).toBe("https://dav.example.com/dav/Reports");
		expect(calls[0]?.headers.get("depth")).toBe("1");
		expect(entries).toEqual([
			{
				contentType: undefined,
				etag: '"folder-1"',
				isFolder: true,
				modified: "2026-12-07T09:00:00.000Z",
				name: "Reports",
				path: "/Reports",
				size: undefined,
			},
			{
				contentType: "application/pdf",
				etag: '"abc"',
				isFolder: false,
				modified: "2026-12-06T18:30:00.000Z",
				name: "Q&A 2026.pdf",
				path: "/Reports/Q&A 2026.pdf",
				size: 12_345,
			},
			{
				contentType: undefined,
				etag: undefined,
				isFolder: true,
				modified: undefined,
				name: "Archive",
				path: "/Reports/Archive",
				size: undefined,
			},
		]);
	});

	it("sends Depth 0 for a single item", async () => {
		const { calls, fetchImpl } = stubFetch(
			new Response(multistatus, { status: 207 })
		);
		await createWebdav(env, fetchImpl).propfind("/Reports", 0);
		expect(calls[0]?.headers.get("depth")).toBe("0");
	});

	it("leaves out entries outside the root", async () => {
		const { fetchImpl } = stubFetch(new Response(multistatus, { status: 207 }));
		const entries = await createWebdav(
			{ ...env, WEBDAV_ROOT: "Reports" },
			fetchImpl
		).propfind("/", 1);
		expect(entries.map((e) => e.path)).toEqual([
			"/",
			"/Q&A 2026.pdf",
			"/Archive",
		]);
	});
});

describe("request", () => {
	it("sends Basic auth and does not let fetch follow redirects", async () => {
		const { calls, fetchImpl } = stubFetch(new Response("hi"));
		await createWebdav(env, fetchImpl).request("GET", "/a.txt");
		expect(calls[0]?.headers.get("authorization")).toBe(
			`Basic ${Buffer.from("alex:secret").toString("base64")}`
		);
		expect(calls[0]?.redirect).toBe("manual");
	});

	it("sends the destination as an absolute, encoded URL under the root", async () => {
		const { calls, fetchImpl } = stubFetch(new Response(null, { status: 201 }));
		await createWebdav(env, fetchImpl).request("MOVE", "/In box/a.txt", {
			destination: "/Tax 2025/a?.txt",
			headers: { Overwrite: "F" },
		});
		expect(calls[0]?.headers.get("destination")).toBe(
			"https://dav.example.com/dav/Tax%202025/a%3F.txt"
		);
		expect(calls[0]?.headers.get("overwrite")).toBe("F");
	});

	it("ends both URLs of a folder MOVE with a slash", async () => {
		const { calls, fetchImpl } = stubFetch(new Response(null, { status: 201 }));
		await createWebdav(env, fetchImpl).request("MOVE", "/Scans", {
			destination: "/Archive/Scans",
			folder: true,
		});
		expect(calls[0]?.url).toBe("https://dav.example.com/dav/Scans/");
		expect(calls[0]?.headers.get("destination")).toBe(
			"https://dav.example.com/dav/Archive/Scans/"
		);
	});

	it("refuses a destination that leaves the root before sending anything", async () => {
		const { calls, fetchImpl } = stubFetch();
		await expect(
			createWebdav(env, fetchImpl).request("MOVE", "/a.txt", {
				destination: "../../etc/a.txt",
			})
		).rejects.toThrow("leads out of the WebDAV folder");
		expect(calls).toHaveLength(0);
	});

	it("follows a redirect under the root", async () => {
		const { calls, fetchImpl } = stubFetch(
			new Response(null, {
				headers: { location: "/dav/Reports/" },
				status: 301,
			}),
			new Response(multistatus, { status: 207 })
		);
		await createWebdav(env, fetchImpl).propfind("/Reports", 1);
		expect(calls.map((c) => c.url)).toEqual([
			"https://dav.example.com/dav/Reports",
			"https://dav.example.com/dav/Reports/",
		]);
		expect(calls[1]?.headers.get("depth")).toBe("1");
	});

	it("makes a fresh body for each redirect it follows", async () => {
		const bodies: unknown[] = [];
		const fetchImpl = ((_input: URL | RequestInfo, init?: RequestInit) => {
			bodies.push(init?.body);
			return Promise.resolve(
				bodies.length === 1
					? new Response(null, {
							headers: { location: "/dav/b.txt" },
							status: 307,
						})
					: new Response(null, { status: 201 })
			);
		}) as typeof fetch;
		let made = 0;
		await createWebdav(env, fetchImpl).request("PUT", "/a.txt", {
			body: () => {
				made += 1;
				return `body ${made}`;
			},
		});
		expect(bodies).toEqual(["body 1", "body 2"]);
	});

	it("does not follow a redirect to another host", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.redirect("https://evil.example/dav/a.txt", 302)
		);
		await expect(
			createWebdav(env, fetchImpl).request("GET", "/a.txt")
		).rejects.toThrow("the password was not sent there");
		expect(calls).toHaveLength(1);
	});

	it("does not follow a redirect out of the root", async () => {
		const { calls, fetchImpl } = stubFetch(
			new Response(null, { headers: { location: "/other/" }, status: 302 })
		);
		await expect(
			createWebdav(env, fetchImpl).request("GET", "/a.txt")
		).rejects.toThrow(WebdavError);
		expect(calls).toHaveLength(1);
	});

	it("stops after five redirects", async () => {
		const loop = () =>
			new Response(null, { headers: { location: "/dav/a.txt" }, status: 302 });
		const { calls, fetchImpl } = stubFetch(
			loop(),
			loop(),
			loop(),
			loop(),
			loop(),
			loop()
		);
		await expect(
			createWebdav(env, fetchImpl).request("GET", "/a.txt")
		).rejects.toThrow("more than 5 times");
		expect(calls).toHaveLength(6);
	});

	it.each([
		[401, "WEBDAV_USERNAME and WEBDAV_PASSWORD"],
		[403, "sharing permissions"],
		[404, "with list_folder"],
		[409, "create_folder"],
		[412, "Read it again"],
		[413, "too large for the WebDAV server"],
		[423, "locked"],
		[507, "storage on the WebDAV server is full"],
		[500, "HTTP 500"],
	])("turns %i into a message that says what to do", async (status, hint) => {
		const { fetchImpl } = stubFetch(new Response(null, { status }));
		const error = await createWebdav(env, fetchImpl)
			.request("GET", "/a.txt")
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(WebdavError);
		expect((error as WebdavError).status).toBe(status);
		expect((error as WebdavError).message).toContain(hint);
		expect((error as WebdavError).message).not.toContain("secret");
	});

	it("says the server cannot be reached", async () => {
		const fetchImpl = (() =>
			Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
		await expect(
			createWebdav(env, fetchImpl).request("GET", "/a.txt")
		).rejects.toThrow("Could not reach the WebDAV server");
	});

	it.each([[{}], [{ Depth: "infinity" }]])(
		"refuses PROPFIND without Depth 0 or 1 (%o)",
		async (headers) => {
			const { calls, fetchImpl } = stubFetch();
			await expect(
				createWebdav(env, fetchImpl).request("PROPFIND", "/", { headers })
			).rejects.toThrow("Depth header of 0 or 1");
			expect(calls).toHaveLength(0);
		}
	);

	it("decodes character references in properties", async () => {
		const xml = multistatus.replace('"abc"', "&#34;abc&#34;");
		const { fetchImpl } = stubFetch(new Response(xml, { status: 207 }));
		const entries = await createWebdav(env, fetchImpl).propfind("/Reports", 1);
		expect(entries[1]?.etag).toBe('"abc"');
	});

	it("refuses a path that leaves the root before sending anything", async () => {
		const { calls, fetchImpl } = stubFetch();
		await expect(
			createWebdav(env, fetchImpl).request("GET", "/../x")
		).rejects.toThrow("leads out of the WebDAV folder");
		expect(calls).toHaveLength(0);
	});

	it("fails every call with the setup error while settings are missing", async () => {
		const { calls, fetchImpl } = stubFetch();
		const webdav = createWebdav({}, fetchImpl);
		await expect(webdav.propfind("/", 1)).rejects.toThrow(
			"WEBDAV_URL, WEBDAV_USERNAME and WEBDAV_PASSWORD are not set"
		);
		await expect(webdav.request("GET", "/a.txt")).rejects.toThrow(
			"webdav-mcp is not set up"
		);
		expect(calls).toHaveLength(0);
	});
});

describe("etagOf", () => {
	it("reads the ETag header", () => {
		expect(etagOf(new Response(null, { headers: { etag: '"v2"' } }))).toBe(
			'"v2"'
		);
		expect(etagOf(new Response(null))).toBeUndefined();
	});
});

describe("search", () => {
	const nextcloud = {
		WEBDAV_PASSWORD: "secret",
		WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/",
		WEBDAV_USERNAME: "alex",
	};
	const query = {
		folder: "/Reports",
		limit: 11,
		orderby: "<d:order/>",
		where: "<d:is-collection/>",
	};
	const found = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/remote.php/dav/files/alex/Reports/a.pdf</d:href>
    <d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/files/someone-else/b.pdf</d:href>
    <d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
</d:multistatus>`;
	const dasl = () =>
		new Response(null, { headers: { DASL: "<DAV:basicsearch>" } });

	it("finds Nextcloud's arbiter once and searches the folder under the root", async () => {
		const { calls, fetchImpl } = stubFetch(
			new Response(null),
			dasl(),
			new Response(found, { status: 207 }),
			new Response(found, { status: 207 })
		);
		const bodies: string[] = [];
		const recording = ((input: URL | RequestInfo, init?: RequestInit) => {
			bodies.push(String(init?.body ?? ""));
			return fetchImpl(input, init);
		}) as typeof fetch;
		const webdav = createWebdav(nextcloud, recording);
		const entries = await webdav.search(query);
		await webdav.search(query);
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"OPTIONS https://cloud.example.com/remote.php/dav/files/alex/",
			"OPTIONS https://cloud.example.com/remote.php/dav/",
			"SEARCH https://cloud.example.com/remote.php/dav/",
			"SEARCH https://cloud.example.com/remote.php/dav/",
		]);
		expect(calls[2]?.redirect).toBe("manual");
		expect(calls[2]?.headers.get("authorization")).toContain("Basic ");
		expect(bodies[2]).toContain(
			"<d:href>https://cloud.example.com/remote.php/dav/files/alex/Reports/</d:href>"
		);
		expect(bodies[2]).toContain("<d:nresults>11</d:nresults>");
		expect(bodies[2]).toContain("<d:where><d:is-collection/></d:where>");
		expect(entries?.map((e) => e.path)).toEqual(["/Reports/a.pdf"]);
	});

	it("answers undefined on a server without SEARCH", async () => {
		const { calls, fetchImpl } = stubFetch(new Response(null));
		const webdav = createWebdav(env, fetchImpl);
		expect(await webdav.search(query)).toBeUndefined();
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"OPTIONS https://dav.example.com/dav/",
		]);
	});

	it("does not follow a redirect from the arbiter", async () => {
		const { calls, fetchImpl } = stubFetch(
			dasl(),
			Response.redirect("https://evil.example/search", 307)
		);
		await expect(createWebdav(env, fetchImpl).search(query)).rejects.toThrow(
			"HTTP 307"
		);
		expect(calls).toHaveLength(2);
	});
});

describe("capabilities", () => {
	const nextcloud = {
		WEBDAV_PASSWORD: "secret",
		WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/",
		WEBDAV_USERNAME: "alex",
	};
	const capabilities = (
		undelete: boolean,
		versioning = false,
		sharing?: object
	) =>
		Response.json({
			ocs: {
				data: {
					capabilities: {
						files: { undelete, versioning },
						...(sharing && { files_sharing: sharing }),
					},
				},
			},
		});
	const none = { undelete: false, versioning: false };

	it("asks Nextcloud's capabilities once, with the password and no redirects", async () => {
		const { calls, fetchImpl } = stubFetch(capabilities(true, true));
		const webdav = createWebdav(nextcloud, fetchImpl);
		const both = { undelete: true, versioning: true };
		expect(await webdav.capabilities()).toEqual(both);
		expect(await webdav.capabilities()).toEqual(both);
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET https://cloud.example.com/ocs/v2.php/cloud/capabilities?format=json",
		]);
		expect(calls[0]?.redirect).toBe("manual");
		expect(calls[0]?.headers.get("authorization")).toContain("Basic ");
		expect(calls[0]?.headers.get("ocs-apirequest")).toBe("true");
	});

	it("returns the sharing settings when the share API is on", async () => {
		const on = stubFetch(
			capabilities(false, false, {
				api_enabled: true,
				public: {
					enabled: true,
					expire_date: { days: "30", enabled: true, enforced: true },
					upload: true,
					password: { enforced: false },
				},
			})
		);
		expect(await createWebdav(nextcloud, on.fetchImpl).capabilities()).toEqual({
			...none,
			sharing: {
				linkDays: 30,
				linkExpiryEnforced: true,
				linkPasswordEnforced: false,
				linkUpload: true,
				links: true,
			},
		});
		// ownCloud enforces a link password per access.
		const owncloud = stubFetch(
			capabilities(false, false, {
				api_enabled: true,
				public: {
					enabled: false,
					expire_date: { days: 7, enabled: true, enforced: false },
					password: { enforced_for: { read_only: false, read_write: true } },
				},
			})
		);
		expect(
			await createWebdav(nextcloud, owncloud.fetchImpl).capabilities()
		).toEqual({
			...none,
			sharing: {
				linkDays: 7,
				linkExpiryEnforced: false,
				linkPasswordEnforced: true,
				linkUpload: false,
				links: false,
			},
		});
		const off = stubFetch(capabilities(false, false, { api_enabled: false }));
		expect(await createWebdav(nextcloud, off.fetchImpl).capabilities()).toEqual(
			none
		);
	});

	it("says no trash when the trash app is off or the answer is not one", async () => {
		const trashOff = stubFetch(capabilities(false));
		expect(
			await createWebdav(nextcloud, trashOff.fetchImpl).capabilities()
		).toEqual(none);
		// A failed request is not kept: the next call asks again.
		const broken = stubFetch(
			new Response("<html>", { status: 500 }),
			capabilities(true)
		);
		const flaky = createWebdav(nextcloud, broken.fetchImpl);
		expect(await flaky.capabilities()).toEqual({ ...none, unanswered: true });
		expect((await flaky.capabilities()).undelete).toBe(true);
		const moved = stubFetch(
			Response.redirect("https://evil.example/caps", 302)
		);
		expect(
			await createWebdav(nextcloud, moved.fetchImpl).capabilities()
		).toEqual(none);
		expect(moved.calls).toHaveLength(1);
	});

	it("says nothing is kept, without asking, on other servers", async () => {
		const { calls, fetchImpl } = stubFetch();
		expect(await createWebdav(env, fetchImpl).capabilities()).toEqual(none);
		expect(calls).toEqual([]);
	});
});

describe("ocs", () => {
	const nextcloud = {
		WEBDAV_PASSWORD: "secret",
		WEBDAV_URL: "https://cloud.example.com/nc/remote.php/dav/files/alex/",
		WEBDAV_USERNAME: "alex",
	};
	const SHARES = "apps/files_sharing/api/v1/shares";

	it("GETs the endpoint on WEBDAV_URL's origin and returns its data", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.json({ ocs: { data: [{ id: "1" }], meta: { status: "ok" } } })
		);
		const data = await createWebdav(nextcloud, fetchImpl).ocs(SHARES, {
			path: "/A & B",
			reshares: "true",
		});
		expect(data).toEqual([{ id: "1" }]);
		expect(calls[0]?.url).toBe(
			"https://cloud.example.com/nc/ocs/v2.php/apps/files_sharing/api/v1/shares?path=%2FA+%26+B&reshares=true&format=json"
		);
		expect(calls[0]?.redirect).toBe("manual");
		expect(calls[0]?.headers.get("ocs-apirequest")).toBe("true");
		expect(calls[0]?.headers.get("authorization")).toContain("Basic ");
	});

	it("sends another method when asked", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.json({ ocs: { data: [], meta: { status: "ok" } } })
		);
		await createWebdav(nextcloud, fetchImpl).ocs(`${SHARES}/7`, {}, "DELETE");
		expect(calls[0]?.method).toBe("DELETE");
		expect(calls[0]?.url).toBe(
			"https://cloud.example.com/nc/ocs/v2.php/apps/files_sharing/api/v1/shares/7?format=json"
		);
		expect(calls[0]?.redirect).toBe("manual");
	});

	it("POSTs its parameters as a form, keeping a password out of the URL", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.json({ ocs: { data: { id: 9 }, meta: { status: "ok" } } })
		);
		const data = await createWebdav(nextcloud, fetchImpl).ocs(
			SHARES,
			{ password: "Pass-1234", path: "/Photos", shareType: "3" },
			"POST"
		);
		expect(data).toEqual({ id: 9 });
		expect(calls[0]?.method).toBe("POST");
		expect(calls[0]?.url).toBe(
			"https://cloud.example.com/nc/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json"
		);
		expect(String(calls[0]?.body)).toBe(
			"password=Pass-1234&path=%2FPhotos&shareType=3"
		);
		expect(calls[0]?.redirect).toBe("manual");
	});

	it("PUTs its parameters as a form too", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.json({ ocs: { data: { id: 7 }, meta: { status: "ok" } } })
		);
		await createWebdav(nextcloud, fetchImpl).ocs(
			`${SHARES}/7`,
			{ expireDate: "2027-04-30", permissions: "1" },
			"PUT"
		);
		expect(calls[0]?.method).toBe("PUT");
		expect(calls[0]?.url).toBe(
			"https://cloud.example.com/nc/ocs/v2.php/apps/files_sharing/api/v1/shares/7?format=json"
		);
		expect(String(calls[0]?.body)).toBe("expireDate=2027-04-30&permissions=1");
	});

	it("turns an OCS error into a message", async () => {
		const { fetchImpl } = stubFetch(
			Response.json(
				{
					ocs: {
						data: [],
						meta: { message: "Wrong path, file/folder does not exist" },
					},
				},
				{ status: 404 }
			)
		);
		const error = await createWebdav(nextcloud, fetchImpl)
			.ocs(SHARES)
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(WebdavError);
		expect((error as WebdavError).status).toBe(404);
		expect((error as WebdavError).message).toContain(
			"HTTP 404: Wrong path, file/folder does not exist"
		);
	});

	it("never follows a redirect", async () => {
		const { calls, fetchImpl } = stubFetch(
			Response.redirect("https://evil.example/ocs", 302)
		);
		await expect(
			createWebdav(nextcloud, fetchImpl).ocs(SHARES)
		).rejects.toThrow("was not followed");
		expect(calls).toHaveLength(1);
	});

	it("refuses without a request on other servers", async () => {
		const { calls, fetchImpl } = stubFetch();
		await expect(createWebdav(env, fetchImpl).ocs(SHARES)).rejects.toThrow(
			"not Nextcloud or ownCloud"
		);
		expect(calls).toEqual([]);
	});
});

describe("listTrash", () => {
	const nextcloud = (url: string, root?: string) => ({
		WEBDAV_PASSWORD: "secret",
		WEBDAV_ROOT: root,
		WEBDAV_URL: url,
		WEBDAV_USERNAME: "alex",
	});
	const trashOn = () =>
		Response.json({
			ocs: { data: { capabilities: { files: { undelete: true } } } },
		});
	const item = (href: string, props: string) =>
		`<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
	const trash = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
${item("/remote.php/dav/trashbin/alex/trash/", "<d:resourcetype><d:collection/></d:resourcetype>")}
${item("/remote.php/dav/trashbin/alex/trash/Old.d1796900000/", "<d:resourcetype><d:collection/></d:resourcetype><oc:size>2048</oc:size><nc:trashbin-filename>Old</nc:trashbin-filename><nc:trashbin-original-location>Work/Old</nc:trashbin-original-location><nc:trashbin-deletion-time>1796900000</nc:trashbin-deletion-time>")}
${item("/remote.php/dav/trashbin/alex/trash/a%20%26%20b.txt.d1796920923", "<d:resourcetype/><d:getcontentlength>3</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><nc:trashbin-filename>a &amp; b.txt</nc:trashbin-filename><nc:trashbin-original-location>Work/Notes/a &amp; b.txt</nc:trashbin-original-location><nc:trashbin-deletion-time>1796920923</nc:trashbin-deletion-time>")}
${item("/remote.php/dav/trashbin/alex/trash/private.txt.d1796920000", "<d:resourcetype/><d:getcontentlength>5</d:getcontentlength><nc:trashbin-filename>private.txt</nc:trashbin-filename><nc:trashbin-original-location>Private/private.txt</nc:trashbin-original-location><nc:trashbin-deletion-time>1796920000</nc:trashbin-deletion-time>")}
${item("/remote.php/dav/trashbin/bob/trash/x.txt.d1", "<nc:trashbin-original-location>Work/x.txt</nc:trashbin-original-location>")}
</d:multistatus>`;

	it("lists the trash with one PROPFIND above the root, keeping only what was under it", async () => {
		const { calls, fetchImpl } = stubFetch(
			trashOn(),
			new Response(trash, { status: 207 })
		);
		const webdav = createWebdav(
			nextcloud("https://cloud.example.com/remote.php/dav/files/alex/Work/"),
			fetchImpl
		);
		expect(await webdav.listTrash()).toEqual({
			entries: [
				{
					deleted: "2026-12-10T10:53:20.000Z",
					isFolder: true,
					name: "Old",
					path: "/Old",
					size: 2048,
					trashName: "Old.d1796900000",
				},
				{
					contentType: "text/plain",
					deleted: "2026-12-10T16:42:03.000Z",
					isFolder: false,
					name: "a & b.txt",
					path: "/Notes/a & b.txt",
					size: 3,
					trashName: "a & b.txt.d1796920923",
				},
			],
			status: "ok",
		});
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET https://cloud.example.com/ocs/v2.php/cloud/capabilities?format=json",
			"PROPFIND https://cloud.example.com/remote.php/dav/trashbin/alex/trash/",
		]);
		expect(calls[1]?.redirect).toBe("manual");
		expect(calls[1]?.headers.get("depth")).toBe("1");
		expect(calls[1]?.headers.get("authorization")).toContain("Basic ");
	});

	it("leaves out what was outside WEBDAV_ROOT", async () => {
		const { fetchImpl } = stubFetch(
			trashOn(),
			new Response(trash, { status: 207 })
		);
		const webdav = createWebdav(
			nextcloud(
				"https://cloud.example.com/remote.php/dav/files/alex/",
				"Work/Notes"
			),
			fetchImpl
		);
		const listed = await webdav.listTrash();
		expect(listed.status === "ok" && listed.entries.map((e) => e.path)).toEqual(
			["/a & b.txt"]
		);
	});

	it("does not follow a redirect from the trash", async () => {
		const { calls, fetchImpl } = stubFetch(
			trashOn(),
			Response.redirect("https://evil.example/trash", 307)
		);
		const webdav = createWebdav(
			nextcloud("https://cloud.example.com/remote.php/dav/files/alex/"),
			fetchImpl
		);
		await expect(webdav.listTrash()).rejects.toThrow("HTTP 307");
		expect(calls).toHaveLength(2);
	});

	it("says there is no trash, without listing, when the server keeps none", async () => {
		const off = stubFetch(
			Response.json({
				ocs: { data: { capabilities: { files: { undelete: false } } } },
			})
		);
		expect(
			await createWebdav(
				nextcloud("https://cloud.example.com/remote.php/dav/files/alex/"),
				off.fetchImpl
			).listTrash()
		).toEqual({ status: "no_trash" });
		expect(off.calls).toHaveLength(1);
		const other = stubFetch();
		expect(await createWebdav(env, other.fetchImpl).listTrash()).toEqual({
			status: "no_trash",
		});
		expect(other.calls).toEqual([]);
	});

	it("says the trash cannot be reached through a remote.php/webdav/ URL", async () => {
		const { calls, fetchImpl } = stubFetch(trashOn());
		expect(
			await createWebdav(
				nextcloud("https://cloud.example.com/remote.php/webdav/"),
				fetchImpl
			).listTrash()
		).toEqual({ status: "unreachable" });
		expect(calls).toHaveLength(1);
	});
});

describe("restoreFromTrash", () => {
	const item = {
		isFolder: false,
		name: "a & b.txt",
		path: "/Notes/a & b.txt",
		trashName: "a & b.txt.d1796920923",
	};

	it("moves the item to Nextcloud's restore folder, never following a redirect", async () => {
		const { calls, fetchImpl } = stubFetch(new Response(null, { status: 201 }));
		await createWebdav(
			{
				WEBDAV_PASSWORD: "secret",
				WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/Work/",
				WEBDAV_USERNAME: "alex",
			},
			fetchImpl
		).restoreFromTrash(item);
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"MOVE https://cloud.example.com/remote.php/dav/trashbin/alex/trash/a%20%26%20b.txt.d1796920923",
		]);
		expect(calls[0]?.headers.get("destination")).toBe(
			"https://cloud.example.com/remote.php/dav/trashbin/alex/restore/a%20%26%20b.txt.d1796920923"
		);
		expect(calls[0]?.headers.get("overwrite")).toBeNull();
		expect(calls[0]?.redirect).toBe("manual");
	});

	it("says what was not restored when the server refuses", async () => {
		const { fetchImpl } = stubFetch(new Response(null, { status: 403 }));
		await expect(
			createWebdav(
				{
					WEBDAV_PASSWORD: "secret",
					WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/",
					WEBDAV_USERNAME: "alex",
				},
				fetchImpl
			).restoreFromTrash(item)
		).rejects.toThrow("HTTP 403. Nothing was restored");
	});

	it("refuses without a request on a URL that does not name the account", async () => {
		const { calls, fetchImpl } = stubFetch();
		await expect(
			createWebdav(env, fetchImpl).restoreFromTrash(item)
		).rejects.toThrow("cannot be reached");
		expect(calls).toEqual([]);
	});
});

describe("listVersions", () => {
	const account = {
		WEBDAV_PASSWORD: "secret",
		WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/Work/",
		WEBDAV_USERNAME: "alex",
	};
	const versionsOn = () =>
		Response.json({
			ocs: { data: { capabilities: { files: { versioning: true } } } },
		});
	const file = (fileId: string, folder = false) =>
		new Response(
			`<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>/remote.php/dav/files/alex/Work/${folder ? "Old/" : "v.txt"}</d:href><d:propstat><d:prop><oc:fileid>${fileId}</oc:fileid><d:resourcetype>${folder ? "<d:collection/>" : ""}</d:resourcetype><d:getlastmodified>Wed, 16 Dec 2026 10:19:54 GMT</d:getlastmodified><d:getetag>"now"</d:getetag><d:getcontentlength>9</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`,
			{ status: 207 }
		);
	const version = (href: string, props: string) =>
		`<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><nc:version-label/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`;
	// As Nextcloud 35 answers: the folder, then every version, the current
	// content among them.
	const versions = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns">
${version("/remote.php/dav/versions/alex/versions/76/", "<d:resourcetype><d:collection/></d:resourcetype>")}
${version("/remote.php/dav/versions/alex/versions/76/1797416389", "<d:getlastmodified>Wed, 16 Dec 2026 10:19:49 GMT</d:getlastmodified><d:getcontentlength>3</d:getcontentlength><nc:version-author>alex</nc:version-author>")}
${version("/remote.php/dav/versions/alex/versions/76/1797416394", "<d:getlastmodified>Wed, 16 Dec 2026 10:19:54 GMT</d:getlastmodified><d:getcontentlength>9</d:getcontentlength><nc:version-author>alex</nc:version-author>")}
${version("/remote.php/dav/versions/alex/versions/76/1797416392", "<d:getlastmodified>Wed, 16 Dec 2026 10:19:52 GMT</d:getlastmodified><d:getcontentlength>7</d:getcontentlength>")}
${version("/remote.php/dav/versions/bob/versions/76/1797416000", "<d:getcontentlength>1</d:getcontentlength>")}
</d:multistatus>`;

	it("finds the file's id, then lists its earlier versions above the root, newest first", async () => {
		const { calls, fetchImpl } = stubFetch(
			versionsOn(),
			file("76"),
			new Response(versions, { status: 207 })
		);
		const listed = await createWebdav(account, fetchImpl).listVersions(
			"/v.txt"
		);
		expect(listed).toEqual({
			current: expect.objectContaining({
				etag: '"now"',
				modified: "2026-12-16T10:19:54.000Z",
				path: "/v.txt",
				size: 9,
			}),
			status: "ok",
			versions: [
				{
					href: "https://cloud.example.com/remote.php/dav/versions/alex/versions/76/1797416392",
					saved: "2026-12-16T10:19:52.000Z",
					size: 7,
				},
				{
					author: "alex",
					href: "https://cloud.example.com/remote.php/dav/versions/alex/versions/76/1797416389",
					saved: "2026-12-16T10:19:49.000Z",
					size: 3,
				},
			],
		});
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET https://cloud.example.com/ocs/v2.php/cloud/capabilities?format=json",
			"PROPFIND https://cloud.example.com/remote.php/dav/files/alex/Work/v.txt",
			"PROPFIND https://cloud.example.com/remote.php/dav/versions/alex/versions/76/",
		]);
		expect(calls[1]?.headers.get("depth")).toBe("0");
		expect(String(calls[1]?.body)).toContain("<oc:fileid/>");
		expect(calls[2]?.headers.get("depth")).toBe("1");
		expect(calls[2]?.redirect).toBe("manual");
	});

	it("does not follow a redirect from the versions", async () => {
		const { calls, fetchImpl } = stubFetch(
			versionsOn(),
			file("76"),
			Response.redirect("https://evil.example/versions", 307)
		);
		await expect(
			createWebdav(account, fetchImpl).listVersions("/v.txt")
		).rejects.toThrow("HTTP 307");
		expect(calls).toHaveLength(3);
	});

	it("sends nothing above the root for a file id that is not one", async () => {
		const { calls, fetchImpl } = stubFetch(versionsOn(), file("../../files"));
		await expect(
			createWebdav(account, fetchImpl).listVersions("/v.txt")
		).rejects.toThrow("did not give the id");
		expect(calls).toHaveLength(2);
	});

	it("says it cannot tell, rather than that there are none, when the capabilities go unanswered", async () => {
		const { calls, fetchImpl } = stubFetch(new Response("", { status: 503 }));
		await expect(
			createWebdav(account, fetchImpl).listVersions("/v.txt")
		).rejects.toThrow("did not say whether it keeps earlier versions");
		expect(calls).toHaveLength(1);
	});

	it("reads a version's time from its name when its href ends in a slash", async () => {
		const { fetchImpl } = stubFetch(
			versionsOn(),
			file("76"),
			new Response(
				`<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns">
${version("/remote.php/dav/versions/alex/versions/76/1797416392/", "<d:getlastmodified>Wed, 16 Dec 2026 10:19:52 GMT</d:getlastmodified><d:getcontentlength>7</d:getcontentlength>")}
</d:multistatus>`,
				{ status: 207 }
			)
		);
		const listed = await createWebdav(account, fetchImpl).listVersions(
			"/v.txt"
		);
		expect(listed).toMatchObject({
			versions: [{ saved: "2026-12-16T10:19:52.000Z", size: 7 }],
		});
	});

	it("refuses a folder", async () => {
		const { calls, fetchImpl } = stubFetch(versionsOn(), file("12", true));
		await expect(
			createWebdav(account, fetchImpl).listVersions("/Old")
		).rejects.toThrow("is a folder");
		expect(calls).toHaveLength(2);
	});

	it("says there are no versions, without a request to the file, when the server keeps none", async () => {
		const off = stubFetch(
			Response.json({
				ocs: { data: { capabilities: { files: { versioning: false } } } },
			})
		);
		expect(
			await createWebdav(account, off.fetchImpl).listVersions("/v.txt")
		).toEqual({ status: "no_versions" });
		expect(off.calls).toHaveLength(1);
		const other = stubFetch();
		expect(
			await createWebdav(env, other.fetchImpl).listVersions("/v.txt")
		).toEqual({ status: "no_versions" });
		expect(other.calls).toEqual([]);
	});

	it("says versions cannot be reached through a remote.php/webdav/ URL", async () => {
		const { calls, fetchImpl } = stubFetch(versionsOn());
		expect(
			await createWebdav(
				{
					...account,
					WEBDAV_URL: "https://cloud.example.com/remote.php/webdav/",
				},
				fetchImpl
			).listVersions("/v.txt")
		).toEqual({ status: "unreachable" });
		expect(calls).toHaveLength(1);
	});
});

describe("getVersion", () => {
	const account = {
		WEBDAV_PASSWORD: "secret",
		WEBDAV_URL: "https://cloud.example.com/remote.php/dav/files/alex/Work/",
		WEBDAV_USERNAME: "alex",
	};
	const saved = "2026-12-16T10:19:52.000Z";

	it("GETs the version at its href, never following a redirect", async () => {
		const { calls, fetchImpl } = stubFetch(new Response("old"));
		const response = await createWebdav(account, fetchImpl).getVersion(
			"/v.txt",
			{
				href: "https://cloud.example.com/remote.php/dav/versions/alex/versions/76/1797416392",
				saved,
			},
			{ Range: "bytes=0-9" }
		);
		expect(await response.text()).toBe("old");
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET https://cloud.example.com/remote.php/dav/versions/alex/versions/76/1797416392",
		]);
		expect(calls[0]?.redirect).toBe("manual");
		expect(calls[0]?.headers.get("range")).toBe("bytes=0-9");
		expect(calls[0]?.headers.get("authorization")).toBe(
			`Basic ${Buffer.from("alex:secret").toString("base64")}`
		);
	});

	it("says which version the server refused", async () => {
		const { fetchImpl } = stubFetch(new Response("", { status: 404 }));
		await expect(
			createWebdav(account, fetchImpl).getVersion("/v.txt", {
				href: "https://cloud.example.com/remote.php/dav/versions/alex/versions/76/1797416392",
				saved,
			})
		).rejects.toThrow(`version of /v.txt saved at ${saved} with HTTP 404`);
	});

	it("sends nothing to another origin", async () => {
		const { calls, fetchImpl } = stubFetch();
		await expect(
			createWebdav(account, fetchImpl).getVersion("/v.txt", {
				href: "https://evil.example/remote.php/dav/versions/alex/versions/76/1",
				saved,
			})
		).rejects.toThrow("not on the WebDAV server");
		expect(calls).toEqual([]);
	});
});
