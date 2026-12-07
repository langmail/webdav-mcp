// Paths on the computer the server runs on, which save_file reads from and
// download_file writes to. An agent passes an absolute path, or one that
// starts with ~ for the home folder of the user who runs the server.
//
// A path through a hidden file or folder (a name that starts with a dot,
// such as ~/.ssh or ~/.bashrc) is refused: those hold keys and settings, and
// a file's content must not be able to talk an agent into reading or
// writing them.

import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, sep } from "node:path";

/** A local path an agent gave that this server does not read or write. */
export class LocalPathError extends Error {
	override name = "LocalPathError";
}

/** `raw` as an absolute, normalized local path, or a LocalPathError. */
export function localPath(raw: string): string {
	let path: string;
	if (raw === "~" || raw.startsWith("~/")) {
		path = join(homedir(), raw.slice(1));
	} else if (isAbsolute(raw)) {
		path = normalize(raw);
	} else {
		throw new LocalPathError(
			`${raw} is not an absolute path on this computer. Pass one such as ~/Downloads/report.pdf or /home/alex/Downloads/report.pdf.`
		);
	}
	refuseHidden(path, raw);
	return path;
}

function refuseHidden(path: string, raw: string): void {
	if (path.split(sep).some((segment) => segment.startsWith("."))) {
		throw new LocalPathError(
			`${raw} goes through a hidden file or folder (a name starting with a dot), which hold keys and settings, so this server does not read or write it. Nothing was changed. Pick another path, such as one in ~/Downloads.`
		);
	}
}

/**
 * Refuses `path`, an existing file or folder, when a symbolic link on it
 * leads into a hidden file or folder, such as ~/keys pointing at ~/.ssh.
 */
export async function refuseHiddenTarget(path: string): Promise<void> {
	refuseHidden(await realpath(path), path);
}
