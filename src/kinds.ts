// What kind of file an entry is, in the words a user asks with ("my PDFs",
// "the spreadsheets", "photos"), from its extension first and then its
// content type, which many servers only guess from the extension anyway.

/** The kinds search_files filters by. */
export const KINDS = [
	"folder",
	"document",
	"pdf",
	"spreadsheet",
	"presentation",
	"image",
	"audio",
	"video",
	"archive",
	"text",
] as const;

export type Kind = (typeof KINDS)[number];

/** A file kind, or `other` for a file that fits none. */
export type EntryKind = Kind | "other";

type FileKind = Exclude<Kind, "folder">;

const EXTENSIONS: Record<FileKind, readonly string[]> = {
	archive: ["7z", "bz2", "gz", "rar", "tar", "tgz", "xz", "zip", "zst"],
	audio: [
		"aac",
		"aiff",
		"flac",
		"m4a",
		"mid",
		"mp3",
		"oga",
		"ogg",
		"opus",
		"wav",
		"wma",
	],
	document: [
		"doc",
		"docm",
		"docx",
		"dot",
		"dotx",
		"odt",
		"pages",
		"rtf",
		"wpd",
	],
	image: [
		"avif",
		"bmp",
		"cr2",
		"dng",
		"gif",
		"heic",
		"heif",
		"ico",
		"jpeg",
		"jpg",
		"nef",
		"png",
		"psd",
		"raw",
		"svg",
		"tif",
		"tiff",
		"webp",
	],
	pdf: ["pdf"],
	presentation: ["key", "odp", "pps", "ppsx", "ppt", "pptx"],
	spreadsheet: ["csv", "numbers", "ods", "tsv", "xls", "xlsm", "xlsx"],
	text: [
		"conf",
		"htm",
		"html",
		"ini",
		"json",
		"log",
		"markdown",
		"md",
		"org",
		"rst",
		"tex",
		"toml",
		"txt",
		"xml",
		"yaml",
		"yml",
	],
	video: [
		"3gp",
		"avi",
		"m4v",
		"mkv",
		"mov",
		"mp4",
		"mpeg",
		"mpg",
		"webm",
		"wmv",
	],
};

/**
 * Content types per kind: an entry ending in `/` matches every subtype.
 * Checked in this order, so `text/csv` is a spreadsheet before `text/` makes
 * it text.
 */
const CONTENT_TYPES: [FileKind, readonly string[]][] = [
	["pdf", ["application/pdf"]],
	[
		"document",
		[
			"application/msword",
			"application/rtf",
			"application/vnd.apple.pages",
			"application/vnd.oasis.opendocument.text",
			"application/vnd.openxmlformats-officedocument.wordprocessingml.",
			"text/rtf",
		],
	],
	[
		"spreadsheet",
		[
			"application/vnd.apple.numbers",
			"application/vnd.ms-excel",
			"application/vnd.oasis.opendocument.spreadsheet",
			"application/vnd.openxmlformats-officedocument.spreadsheetml.",
			"text/csv",
			"text/tab-separated-values",
		],
	],
	[
		"presentation",
		[
			"application/vnd.apple.keynote",
			"application/vnd.ms-powerpoint",
			"application/vnd.oasis.opendocument.presentation",
			"application/vnd.openxmlformats-officedocument.presentationml.",
		],
	],
	[
		"archive",
		[
			"application/gzip",
			"application/vnd.rar",
			"application/x-7z-compressed",
			"application/x-bzip2",
			"application/x-rar-compressed",
			"application/x-tar",
			"application/x-xz",
			"application/zip",
		],
	],
	["image", ["image/"]],
	["audio", ["audio/"]],
	["video", ["video/"]],
	["text", ["application/json", "application/xml", "text/"]],
];

const BY_EXTENSION = new Map<string, FileKind>(
	Object.entries(EXTENSIONS).flatMap(([kind, extensions]) =>
		extensions.map((ext) => [ext, kind as FileKind] as const)
	)
);

/** The lower-case extension of `name`, or "" when it has none. */
const extensionOf = (name: string): string => {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

const matchesType = (contentType: string, pattern: string): boolean =>
	pattern.endsWith("/") || pattern.endsWith(".")
		? contentType.startsWith(pattern)
		: contentType === pattern;

/** The kind of an entry from a listing. */
export function kindOf(entry: {
	contentType?: string | undefined;
	isFolder: boolean;
	name: string;
}): EntryKind {
	if (entry.isFolder) {
		return "folder";
	}
	const byExtension = BY_EXTENSION.get(extensionOf(entry.name));
	if (byExtension) {
		return byExtension;
	}
	const contentType = (entry.contentType ?? "")
		.split(";")[0]
		?.trim()
		.toLowerCase();
	if (contentType) {
		for (const [kind, patterns] of CONTENT_TYPES) {
			if (patterns.some((p) => matchesType(contentType, p))) {
				return kind;
			}
		}
	}
	return "other";
}

/**
 * What a server-side search matches for `kind`: the extensions and the
 * content-type patterns, each `prefix` ending where any subtype may follow.
 * A superset of kindOf, which checks the results again.
 */
export function kindPatterns(kind: FileKind): {
	contentTypes: { exact: boolean; value: string }[];
	extensions: readonly string[];
} {
	const patterns = CONTENT_TYPES.find(([k]) => k === kind)?.[1] ?? [];
	return {
		contentTypes: patterns.map((value) => ({
			exact: !(value.endsWith("/") || value.endsWith(".")),
			value,
		})),
		extensions: EXTENSIONS[kind],
	};
}
