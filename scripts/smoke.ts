#!/usr/bin/env tsx
// Checks the built server and the WebDAV layer against a real WebDAV server:
// the server starts over stdio with no settings and with the ones in the
// environment, the WebDAV layer lists a folder it just filled, and the
// list_folder and search_files tools find the file in it. Everything
// it creates sits in one `webdav-mcp-smoke-<uuid>` folder, deleted at the end.

import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createWebdav } from "../src/webdav.ts";

function log(step: string, detail?: unknown) {
	const suffix =
		detail === undefined
			? ""
			: ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
	console.log(`▶ ${step}${suffix}`);
}

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		console.error(`Missing env var: ${name}`);
		process.exit(1);
	}
	return value;
}

/** Starts dist/index.js with `env`, runs initialize and tools/list, stops it. */
async function checkStart(label: string, env: Record<string, string>) {
	const client = new Client({ name: "webdav-mcp-smoke", version: "0.0.0" });
	await client.connect(
		new StdioClientTransport({
			args: ["dist/index.js"],
			command: "node",
			env: { PATH: process.env.PATH ?? "", ...env },
			stderr: "inherit",
		})
	);
	try {
		if (client.getServerVersion()?.name !== "webdav-mcp") {
			throw new Error(
				`Unexpected server: ${JSON.stringify(client.getServerVersion())}`
			);
		}
		if (!client.getInstructions()?.includes("WebDAV")) {
			throw new Error("The server sent no instructions");
		}
		const { tools } = await client.listTools();
		log(`started ${label}`, {
			tools: tools.map((t) => t.name),
		});
	} finally {
		await client.close();
	}
}

function textOf(result: unknown): string {
	const { content } = result as { content?: Array<{ text?: string }> };
	return (content ?? []).map((c) => c.text ?? "").join("");
}

/** Calls list_folder and search_files over stdio; each must find `file`. */
async function checkTools(
	env: Record<string, string>,
	folder: string,
	file: string
) {
	const client = new Client({ name: "webdav-mcp-smoke", version: "0.0.0" });
	await client.connect(
		new StdioClientTransport({
			args: ["dist/index.js"],
			command: "node",
			env: { PATH: process.env.PATH ?? "", ...env },
			stderr: "inherit",
		})
	);
	try {
		const calls = [
			{ arguments: { folder }, name: "list_folder" },
			{
				arguments: { folder, kind: "text", name: "notes ideas" },
				name: "search_files",
			},
		];
		const results = await Promise.all(
			calls.map((call) => client.callTool(call))
		);
		for (const [i, result] of results.entries()) {
			const text = textOf(result);
			if (result.isError || !text.includes(JSON.stringify(file))) {
				throw new Error(`${calls[i]?.name} did not find ${file}: ${text}`);
			}
			log(`${calls[i]?.name} found the file`);
		}
		const read = await client.callTool({
			arguments: { path: file },
			name: "read_file",
		});
		const [meta, content] = read.content as { text?: string }[];
		const { etag, path } = JSON.parse(meta?.text ?? "{}");
		if (
			read.isError ||
			path !== file ||
			!etag ||
			content?.text !== "webdav-mcp smoke"
		) {
			throw new Error(
				`read_file did not read ${file}: ${JSON.stringify(read)}`
			);
		}
		log("read_file read the file", { etag });
	} finally {
		await client.close();
	}
}

async function smokeWebdav() {
	const settings = {
		WEBDAV_PASSWORD: requireEnv("WEBDAV_PASSWORD"),
		WEBDAV_URL: requireEnv("WEBDAV_URL"),
		WEBDAV_USERNAME: requireEnv("WEBDAV_USERNAME"),
		...(process.env.WEBDAV_ROOT && { WEBDAV_ROOT: process.env.WEBDAV_ROOT }),
	};
	await checkStart("with settings", settings);

	const webdav = createWebdav(settings);
	const folder = `/webdav-mcp-smoke-${randomUUID()}`;
	const file = `${folder}/Notes & ideas.txt`;
	const content = "webdav-mcp smoke\n";
	await webdav.request("MKCOL", folder, { folder: true });
	log("created folder", folder);
	try {
		await webdav.request("PUT", file, {
			body: content,
			headers: { "Content-Type": "text/plain" },
		});
		const entries = await webdav.propfind(folder, 1);
		log("listed folder", entries);
		const listed = entries.find((e) => e.path === file);
		if (!listed) {
			throw new Error(`${file} is missing from the listing`);
		}
		if (listed.isFolder || listed.size !== Buffer.byteLength(content)) {
			throw new Error(
				`Unexpected entry for ${file}: ${JSON.stringify(listed)}`
			);
		}
		if (!entries.some((e) => e.path === folder && e.isFolder)) {
			throw new Error(`${folder} itself is missing from the listing`);
		}
		const [self] = await webdav.propfind(file, 0);
		if (self?.path !== file) {
			throw new Error(`Depth 0 returned ${JSON.stringify(self)}`);
		}
		log("listed the file with depth 0", { etag: self.etag });
		await checkTools(settings, folder, file);
	} finally {
		await webdav.request("DELETE", folder, { folder: true });
		log("deleted folder", folder);
	}
}

async function main() {
	await checkStart("without settings", {});
	await smokeWebdav();
	console.log("\n✅ smoke test passed");
}

main().catch((err) => {
	console.error("\n❌ smoke test failed:", err);
	process.exit(1);
});
