// Builds the MCP server: instructions, the access level and the tools.

import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/server";
import type { AccessLevel } from "./access.js";
import { allows, restrictToAccess, TOOL_ACCESS } from "./access.js";
import { buildInstructions } from "./instructions.js";
import { attachSkill } from "./skills.js";
import { registerCopyFiles } from "./tools/copy-files.js";
import { registerCreateFolder } from "./tools/create-folder.js";
import { registerCreateShareLinks } from "./tools/create-share-links.js";
import { registerDeleteFiles } from "./tools/delete-files.js";
import { registerDownloadFile } from "./tools/download-file.js";
import { registerListDeletedFiles } from "./tools/list-deleted-files.js";
import { registerListFileVersions } from "./tools/list-file-versions.js";
import { registerListFolder } from "./tools/list-folder.js";
import { registerListShares } from "./tools/list-shares.js";
import { registerMoveFiles } from "./tools/move-files.js";
import { registerReadFile } from "./tools/read-file.js";
import { registerRenameFile } from "./tools/rename-file.js";
import { registerReplaceFile } from "./tools/replace-file.js";
import { registerRestoreDeletedFiles } from "./tools/restore-deleted-files.js";
import { registerSaveFile } from "./tools/save-file.js";
import { registerSearchFiles } from "./tools/search-files.js";
import { registerShareFiles } from "./tools/share-files.js";
import { registerStopSharing } from "./tools/stop-sharing.js";
import type { Webdav } from "./webdav.js";

// package.json sits one folder above both src/ and dist/, and the release
// writes its version there.
const { version } = createRequire(import.meta.url)("../package.json") as {
	version: string;
};

const SERVER_INFO = { name: "webdav-mcp", version };

/** The tools that reach this computer's files, left out over HTTP. */
const LOCAL_TOOLS = new Set(["download_file"]);

/** The tools offered at `level`, which the instructions and skill name. */
const toolsAt = (level: AccessLevel, localFiles: boolean): Set<string> =>
	new Set(
		Object.keys(TOOL_ACCESS).filter(
			(tool) => allows(level, tool) && (localFiles || !LOCAL_TOOLS.has(tool))
		)
	);

export interface ServerOptions {
	/**
	 * Whether the computer the server runs on is the user's, so tools may
	 * read and write its files: true over stdio, false over HTTP.
	 */
	localFiles?: boolean;
}

export async function createServer(
	level: AccessLevel,
	webdav: Webdav,
	{ localFiles = true }: ServerOptions = {}
): Promise<McpServer> {
	const tools = toolsAt(level, localFiles);
	const server = new McpServer(SERVER_INFO, {
		instructions: buildInstructions(tools, localFiles),
	});
	await attachSkill(server, tools);
	restrictToAccess(server, level, TOOL_ACCESS, localFiles);
	// Each tool has its level in TOOL_ACCESS.
	registerListFolder(server, webdav);
	registerSearchFiles(server, webdav);
	registerReadFile(server, webdav, localFiles);
	if (localFiles) {
		registerDownloadFile(server, webdav);
	}
	registerSaveFile(server, webdav, localFiles);
	registerCreateFolder(server, webdav);
	registerMoveFiles(server, webdav);
	registerCopyFiles(server, webdav);
	registerRenameFile(server, webdav);
	registerReplaceFile(server, webdav, localFiles);
	registerDeleteFiles(server, webdav);
	registerListDeletedFiles(server, webdav);
	registerRestoreDeletedFiles(server, webdav);
	registerListFileVersions(server, webdav);
	registerListShares(server, webdav);
	registerCreateShareLinks(server, webdav);
	registerShareFiles(server, webdav);
	registerStopSharing(server, webdav);
	return server;
}
