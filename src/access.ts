// Access levels: what an agent may do through this server, set by the user
// with --access or MCP_ACCESS. Each level offers its own tools plus those of
// the levels below.
//
//   read-only    reads files and folders, and writes nothing anywhere: not
//                on the WebDAV server, not on this computer.
//   no-delete    also saves new files, creates folders, moves, copies and
//                renames files, downloads files to this computer and puts
//                deleted files back from the trash, but never overwrites or
//                deletes anything.
//   everything   also overwrites and deletes files, sees who the files
//                are shared with, makes links to them and shares them with
//                people (each after the user confirms it), and stops
//                sharing them.
//
// A tool outside the level is left out of the tool list. A client may still
// call it from a list it cached at a higher level; that call gets an in-band
// `isError` result that says why and where the level is changed, rather than
// the SDK's "Tool X not found", which gives the agent no reason and no next
// step.

import { parseArgs } from "node:util";
import type {
	CallToolResult,
	McpServer,
	RegisteredTool,
} from "@modelcontextprotocol/server";

export type AccessLevel = "read-only" | "no-delete" | "everything";

const ACCESS_LEVELS: readonly AccessLevel[] = [
	"read-only",
	"no-delete",
	"everything",
];

const DEFAULT_ACCESS: AccessLevel = "everything";

/**
 * The level of every tool. Registering a tool that has none here fails, so
 * every test that builds the server fails until it gets one.
 */
export const TOOL_ACCESS: Readonly<Record<string, AccessLevel>> = {
	copy_files: "no-delete",
	create_folder: "no-delete",
	create_share_links: "everything",
	delete_files: "everything",
	download_file: "no-delete",
	list_deleted_files: "read-only",
	list_file_versions: "read-only",
	list_folder: "read-only",
	list_shares: "everything",
	move_files: "no-delete",
	read_file: "read-only",
	rename_file: "no-delete",
	replace_file: "everything",
	restore_deleted_files: "no-delete",
	save_file: "no-delete",
	search_files: "read-only",
	share_files: "everything",
	stop_sharing: "everything",
};

const NAMES: Record<AccessLevel, string> = {
	everything: "Everything",
	"no-delete": "No delete",
	"read-only": "Read only",
};

/** What each level allows, said to the agent when it calls a tool outside it. */
const ALLOWS: Record<AccessLevel, string> = {
	everything: "",
	"no-delete":
		", which lets it read files, save new ones, create folders, move, copy or rename files, download files to this computer and put deleted files back, but not overwrite or delete anything",
	"read-only":
		", which lets it read files but not change anything on the WebDAV server or write anything to this computer",
};

/** ALLOWS over HTTP, where the server's computer is not the user's. */
const ALLOWS_OVER_HTTP: Record<AccessLevel, string> = {
	...ALLOWS,
	"no-delete":
		", which lets it read files, save new ones, create folders, move, copy or rename files and put deleted files back, but not overwrite or delete anything",
	"read-only":
		", which lets it read files but not change anything on the WebDAV server",
};

const isAccessLevel = (raw: string): raw is AccessLevel =>
	(ACCESS_LEVELS as readonly string[]).includes(raw);

/**
 * Reads the level from `--access`, else `MCP_ACCESS`, else the default. Pure:
 * the caller prints the message and exits.
 */
export function parseAccess(
	argv: string[],
	env: Record<string, string | undefined>
): { ok: true; level: AccessLevel } | { ok: false; message: string } {
	const { values } = parseArgs({
		allowPositionals: true,
		args: argv,
		options: { access: { type: "string" } },
		strict: false,
	});
	// A bare `--access` comes back as true: an empty level, not an unset one.
	let flag: string | undefined;
	if (typeof values.access === "string") {
		flag = values.access.trim();
	} else if (values.access !== undefined) {
		flag = "";
	}
	const raw = flag ?? (env.MCP_ACCESS?.trim() || DEFAULT_ACCESS);
	if (isAccessLevel(raw)) {
		return { level: raw, ok: true };
	}
	return {
		message: `webdav-mcp cannot start: MCP_ACCESS (--access): "${raw}" is not an access level; use ${ACCESS_LEVELS.join(", ")}`,
		ok: false,
	};
}

/** Whether `level` offers `tool`, whose level is in `toolAccess`. */
export const allows = (
	level: AccessLevel,
	tool: string,
	toolAccess: Readonly<Record<string, AccessLevel>> = TOOL_ACCESS
): boolean => {
	const required = toolAccess[tool];
	return (
		required !== undefined &&
		ACCESS_LEVELS.indexOf(required) <= ACCESS_LEVELS.indexOf(level)
	);
};

const refusalText = (
	tool: string,
	level: AccessLevel,
	required: AccessLevel,
	localFiles: boolean
): string =>
	`${tool} is not available: the user started this server with ${NAMES[level]} access${(localFiles ? ALLOWS : ALLOWS_OVER_HTTP)[level]}. Nothing was changed. The user can make it available by restarting the server with --access ${required} (or MCP_ACCESS=${required}).`;

type OpaqueRegisterTool = (
	name: string,
	config: unknown,
	cb: unknown
) => RegisteredTool;
type OpaqueSetRequestHandler = (method: string, ...rest: unknown[]) => void;
type OpaqueRequestHandler = (request: unknown, ctx: unknown) => unknown;

/**
 * Offers only the tools `level` allows. Call right after constructing the
 * server, before any tool is registered. Without `localFiles` (over HTTP)
 * the refusal says nothing of this computer's files.
 */
export function restrictToAccess(
	server: McpServer,
	level: AccessLevel,
	toolAccess: Readonly<Record<string, AccessLevel>> = TOOL_ACCESS,
	localFiles = true
): void {
	// Each excluded tool, with the level that offers it.
	const excluded = new Map<string, AccessLevel>();

	const register = server.registerTool.bind(
		server
	) as unknown as OpaqueRegisterTool;
	const restricted: OpaqueRegisterTool = (name, config, cb) => {
		if (!Object.hasOwn(toolAccess, name)) {
			throw new Error(
				`Tool ${name} has no access level: add it to TOOL_ACCESS in src/access.ts`
			);
		}
		if (allows(level, name, toolAccess)) {
			return register(name, config, cb);
		}
		excluded.set(name, toolAccess[name] as AccessLevel);
		// Nothing uses the handle registerTool returns; an excluded tool has
		// none to give.
		return undefined as unknown as RegisteredTool;
	};
	server.registerTool = restricted as unknown as typeof server.registerTool;

	// McpServer installs its tools/call handler through this method. Wrap it
	// as it is installed, so a call to an excluded tool is answered here.
	const lowLevel = server.server;
	const setRequestHandler = lowLevel.setRequestHandler.bind(
		lowLevel
	) as unknown as OpaqueSetRequestHandler;
	const patched: OpaqueSetRequestHandler = (method, ...rest) => {
		const handler = rest.at(-1);
		if (
			method !== "tools/call" ||
			rest.length !== 1 ||
			typeof handler !== "function"
		) {
			setRequestHandler(method, ...rest);
			return;
		}
		const call = handler as OpaqueRequestHandler;
		const guarded: OpaqueRequestHandler = (request, ctx) => {
			const name = (request as { params?: { name?: unknown } } | undefined)
				?.params?.name;
			const required =
				typeof name === "string" ? excluded.get(name) : undefined;
			if (required) {
				const result: CallToolResult = {
					content: [
						{
							text: refusalText(name as string, level, required, localFiles),
							type: "text",
						},
					],
					isError: true,
				};
				return Promise.resolve(result);
			}
			return call(request, ctx);
		};
		setRequestHandler(method, guarded);
	};
	lowLevel.setRequestHandler =
		patched as unknown as typeof lowLevel.setRequestHandler;

	// McpServer installs tools/list and tools/call only with the first tool it
	// registers (or from its constructor, before the wrapper above exists), so
	// a level that offers no tool would answer tools/list with "method not
	// found". Install them now, through the wrapper. access.test.ts fails if
	// the SDK renames this method.
	(
		server as unknown as { setToolRequestHandlers: () => void }
	).setToolRequestHandlers();
}
