#!/usr/bin/env node

import { realpathSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { AccessLevel } from "./access.js";
import { parseAccess } from "./access.js";
import { offersPostQuantum, readConfig, startLine } from "./config.js";
import type { HttpConfig } from "./http-config.js";
import { parseHttpConfig } from "./http-config.js";
import { createServer } from "./server.js";
import type { Webdav } from "./webdav.js";
import { createWebdav } from "./webdav.js";

type Env = Record<string, string | undefined>;

/**
 * How to serve: over HTTP with `--http`, unless `--stdio` is there too. The
 * Docker image's entrypoint passes `--http` first, so `--stdio` after the
 * image's name runs it over stdio, as the Docker MCP Catalog does; its files
 * are then the container's, not the user's, so no tool reaches them.
 */
export function readTransport(argv: string[]): {
	http: boolean;
	localFiles: boolean;
} {
	const { values } = parseArgs({
		allowPositionals: true,
		args: argv,
		options: { http: { type: "boolean" }, stdio: { type: "boolean" } },
		strict: false,
	});
	const http = values.http === true;
	const stdio = values.stdio === true;
	return { http: http && !stdio, localFiles: !http };
}

function listeningUrl(server: Server): string {
	const { address, family, port } = server.address() as AddressInfo;
	const host = family === "IPv6" ? `[${address}]` : address;
	return `http://${host}:${port}/mcp`;
}

/** Serves over HTTP until SIGINT or SIGTERM; resolves once listening. */
async function serveHttp(
	config: HttpConfig,
	level: AccessLevel,
	webdav: Webdav
): Promise<Server> {
	// Imported here so that stdio never loads the HTTP stack.
	const { startHttpServer } = await import("./http-server.js");
	// The server's computer is not the user's, so no tool reaches its files.
	const server = await startHttpServer(config, () =>
		createServer(level, webdav, { localFiles: false })
	);
	const shutdown = () => {
		server.close(() => process.exit(0));
		server.closeIdleConnections();
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	return server;
}

export async function main(
	argv: string[] = process.argv.slice(2),
	env: Env = process.env
): Promise<void> {
	const access = parseAccess(argv, env);
	if (!access.ok) {
		console.error(access.message);
		process.exit(2);
	}
	const webdav = createWebdav(env);
	const started = startLine(access.level, readConfig(env), offersPostQuantum());
	const transport = readTransport(argv);
	if (transport.http) {
		const http = parseHttpConfig(env);
		if (!http.ok) {
			console.error(http.message);
			process.exit(2);
		}
		const server = await serveHttp(http.config, access.level, webdav);
		console.error(`${started}; listening on ${listeningUrl(server)}`);
		return;
	}
	// serveStdio answers both protocol eras; clients load the server's skill
	// only over 2026-07-28 and later, which a bare StdioServerTransport lacks.
	// It builds the server on the first message, so report what fails there.
	serveStdio(
		() =>
			createServer(access.level, webdav, {
				localFiles: transport.localFiles,
			}),
		{
			onerror: (error) => console.error(error),
		}
	);
	// stdout is the MCP transport, so the log goes to stderr.
	console.error(started);
}

/**
 * Whether `scriptPath` (`process.argv[1]`) launched the module at
 * `moduleUrl`. npm's bin link and `npx` run this file through a symlink, so
 * both sides are compared as resolved file paths, not as URLs.
 */
export function isEntryPoint(
	scriptPath: string | undefined,
	moduleUrl: string
): boolean {
	if (!scriptPath) {
		return false;
	}
	try {
		return realpathSync(scriptPath) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return false;
	}
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
	main().catch((error: unknown) => {
		console.error(
			`webdav-mcp cannot start: ${error instanceof Error ? error.message : String(error)}`
		);
		process.exit(1);
	});
}
