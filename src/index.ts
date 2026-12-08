#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { parseAccess } from "./access.js";
import { offersPostQuantum, readConfig, startLine } from "./config.js";
import { createServer } from "./server.js";
import { createWebdav } from "./webdav.js";

export function main(
	argv: string[] = process.argv.slice(2),
	env: Record<string, string | undefined> = process.env
): void {
	const access = parseAccess(argv, env);
	if (!access.ok) {
		console.error(access.message);
		process.exit(2);
	}
	const webdav = createWebdav(env);
	// serveStdio answers both protocol eras; clients load the server's skill
	// only over 2026-07-28 and later, which a bare StdioServerTransport lacks.
	// It builds the server on the first message, so report what fails there.
	serveStdio(() => createServer(access.level, webdav), {
		onerror: (error) => console.error(error),
	});
	// stdout is the MCP transport, so the log goes to stderr.
	console.error(startLine(access.level, readConfig(env), offersPostQuantum()));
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
	main();
}
