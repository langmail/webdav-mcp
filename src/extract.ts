// The text form of a file's bytes, for read_file: PDF pages, the text of a
// Word document, the sheets of an Excel workbook as CSV, and whether other
// bytes are UTF-8 text at all. Pure JavaScript libraries only, so an `npx`
// install never needs a native build.

import { Inflate, unzipSync, zipSync } from "fflate";
import mammoth from "mammoth";
import readXlsxFile from "read-excel-file/node";
import { extractText, getDocumentProxy } from "unpdf";

/** The text of each page of a PDF, in order. Scanned pages come back empty. */
export async function pdfPages(bytes: Uint8Array): Promise<string[]> {
	const pdf = await getDocumentProxy(bytes);
	try {
		const { text } = await extractText(pdf, { mergePages: false });
		return text;
	} finally {
		await pdf.loadingTask.destroy();
	}
}

/**
 * The most cells a workbook's sheets may span. read-excel-file fills every
 * sheet out to its furthest cell, so one stray cell at XFD1048576 would take
 * more memory than the process has.
 */
const MAX_SHEET_CELLS = 2_000_000;

/**
 * The most bytes a Word or Excel file's zip entries may inflate to, in total.
 * mammoth and read-excel-file inflate whole entries with no limit, so a zip
 * bomb of a few MB would take more memory than the process has.
 */
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;

/** A file whose text form would take more memory than read_file allows. */
export class TooLargeError extends Error {
	override name = "TooLargeError";
}

/** How much compressed data is inflated at a time: at most ~1000× this. */
const INFLATE_CHUNK = 16 * 1024;

/**
 * The zip in `bytes` rebuilt from what its central directory lists, or a
 * TooLargeError once its entries inflate past `limit` bytes. Each entry is
 * inflated a chunk at a time, so sizes the zip declares (which a crafted file
 * can fake) never count. mammoth, read-excel-file and fflate each find a zip's
 * entries their own way, so they only ever see the rebuilt zip, never the
 * original, and a crafted file cannot show them more than was counted here.
 */
export function boundedZip(bytes: Uint8Array, limit: number): Uint8Array {
	const budget = { left: limit, limit };
	const files: Record<string, Uint8Array> = {};
	for (const entry of zipEntries(bytes)) {
		files[entry.name] = inflated(entry, budget);
	}
	return zipSync(files, { level: 1 });
}

/** An entry's content, taken from `budget.left` as it inflates. */
function inflated(
	{ data, method }: { data: Uint8Array; method: number },
	budget: { left: number; limit: number }
): Uint8Array {
	const chunks: Uint8Array[] = [];
	const add = (chunk: Uint8Array): void => {
		budget.left -= chunk.length;
		if (budget.left < 0) {
			throw new TooLargeError(
				`its contents unpack to more than the ${budget.limit / 1024 / 1024} MB read_file reads`
			);
		}
		chunks.push(chunk);
	};
	if (method === 0) {
		add(data);
	} else if (method === 8) {
		const inflate = new Inflate(add);
		for (let at = 0; at < data.length; at += INFLATE_CHUNK) {
			inflate.push(data.subarray(at, at + INFLATE_CHUNK));
		}
		inflate.push(new Uint8Array(0), true);
	} else {
		throw new Error(`unsupported zip compression method ${method}`);
	}
	return Buffer.concat(chunks);
}

const EOCD = 0x06_05_4b_50;
const ZIP64_EOCD_LOCATOR = 0x07_06_4b_50;
const CENTRAL_ENTRY = 0x02_01_4b_50;
const ZIP64_EXTRA = 0x00_01;
const MAX_U16 = 0xff_ff;
const MAX_U32 = 0xff_ff_ff_ff;

const u16 = (view: DataView, offset: number): number =>
	view.getUint16(offset, true);
const u32 = (view: DataView, offset: number): number =>
	view.getUint32(offset, true);
const u64 = (view: DataView, offset: number): number =>
	Number(view.getBigUint64(offset, true));

/** Where a zip's central directory starts and how many entries it lists. */
function centralDirectory(view: DataView): { count: number; start: number } {
	let eocd = view.byteLength - 22;
	while (eocd >= 0 && u32(view, eocd) !== EOCD) {
		eocd -= 1;
	}
	if (eocd < 0) {
		throw new Error("not a zip file");
	}
	const count = u16(view, eocd + 10);
	const start = u32(view, eocd + 16);
	if (
		(count === MAX_U16 || start === MAX_U32) &&
		eocd >= 20 &&
		u32(view, eocd - 20) === ZIP64_EOCD_LOCATOR
	) {
		const zip64 = u64(view, eocd - 12);
		return { count: u64(view, zip64 + 32), start: u64(view, zip64 + 48) };
	}
	return { count, start };
}

/**
 * The compressed size and local header offset of the central directory entry
 * at `entry`, from its zip64 extra field where they do not fit 32 bits.
 */
function entrySpan(
	view: DataView,
	entry: number
): { compressed: number; offset: number } {
	let compressed = u32(view, entry + 20);
	let offset = u32(view, entry + 42);
	const extra = entry + 46 + u16(view, entry + 28);
	const end = extra + u16(view, entry + 30);
	for (let field = extra; field < end; field += 4 + u16(view, field + 2)) {
		if (u16(view, field) === ZIP64_EXTRA) {
			let value = field + 4;
			if (u32(view, entry + 24) === MAX_U32) {
				value += 8;
			}
			if (compressed === MAX_U32) {
				compressed = u64(view, value);
				value += 8;
			}
			if (offset === MAX_U32) {
				offset = u64(view, value);
			}
		}
	}
	return { compressed, offset };
}

const utf8Name = new TextDecoder("utf-8");

/** Each entry a zip's central directory lists: its name, method and data. */
function* zipEntries(
	bytes: Uint8Array
): Generator<{ data: Uint8Array; method: number; name: string }> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const { count, start } = centralDirectory(view);
	let entry = start;
	for (let n = 0; n < count; n += 1) {
		if (u32(view, entry) !== CENTRAL_ENTRY) {
			throw new Error("damaged zip directory");
		}
		const { compressed, offset } = entrySpan(view, entry);
		const data = offset + 30 + u16(view, offset + 26) + u16(view, offset + 28);
		yield {
			data: bytes.subarray(data, data + compressed),
			method: u16(view, entry + 10),
			name: utf8Name.decode(
				bytes.subarray(entry + 46, entry + 46 + u16(view, entry + 28))
			),
		};
		entry +=
			46 +
			u16(view, entry + 28) +
			u16(view, entry + 30) +
			u16(view, entry + 32);
	}
}

/** The text of a Word (.docx) document, a paragraph per line. */
export async function docxText(
	bytes: Uint8Array,
	maxInflated = MAX_INFLATED_BYTES
): Promise<string> {
	const { value } = await mammoth.extractRawText({
		buffer: Buffer.from(boundedZip(bytes, maxInflated)),
	});
	// mammoth ends every paragraph with a blank line.
	return value.replaceAll("\n\n", "\n").trimEnd();
}

const NEEDS_QUOTES = /[",\n\r]/u;

type Cell = string | number | boolean | Date | null;

const csvCell = (value: Cell): string => {
	if (value === null) {
		return "";
	}
	const text = value instanceof Date ? value.toISOString() : String(value);
	return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const CELL_REF = /<c\b[^>]*?\br="(?<column>[A-Z]{1,3})(?<row>\d+)"/gu;

const columnNumber = (letters: string): number =>
	[...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** The most cells any sheet of a workbook spans, rows times columns. */
function largestSheet(bytes: Uint8Array): number {
	const sheets = unzipSync(bytes, {
		filter: ({ name }) =>
			name.startsWith("xl/worksheets/") && name.endsWith(".xml"),
	});
	let largest = 0;
	for (const xml of Object.values(sheets)) {
		let rows = 0;
		let columns = 0;
		for (const { groups } of Buffer.from(xml)
			.toString("utf8")
			.matchAll(CELL_REF)) {
			rows = Math.max(rows, Number(groups?.row ?? 0));
			columns = Math.max(columns, columnNumber(groups?.column ?? ""));
		}
		largest = Math.max(largest, rows * columns);
	}
	return largest;
}

/**
 * Each sheet of an Excel (.xlsx) workbook as a `# Sheet: name` line and CSV.
 * Throws a TooLargeError rather than inflate past `maxInflated` bytes or
 * build a sheet past MAX_SHEET_CELLS.
 */
export async function xlsxSheets(
	bytes: Uint8Array,
	maxInflated = MAX_INFLATED_BYTES
): Promise<string[]> {
	const zip = boundedZip(bytes, maxInflated);
	const cells = largestSheet(zip);
	if (cells > MAX_SHEET_CELLS) {
		throw new TooLargeError(
			`a sheet spans ${cells} cells, more than the ${MAX_SHEET_CELLS} read_file reads`
		);
	}
	const sheets = await readXlsxFile(Buffer.from(zip));
	return sheets.map(({ data, sheet }) =>
		[
			`# Sheet: ${sheet}`,
			...data.map((row) => row.map(csvCell).join(",")),
		].join("\n")
	);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The text of a text file: UTF-16 when it starts with that byte order mark,
 * else UTF-8, else Windows-1252 (what Excel and Notepad on Windows save).
 */
export function decodeText(bytes: Uint8Array): string {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) {
		return new TextDecoder("utf-16le").decode(bytes);
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		return new TextDecoder("utf-16be").decode(bytes);
	}
	try {
		return utf8.decode(bytes);
	} catch {
		return new TextDecoder("windows-1252").decode(bytes);
	}
}

/**
 * Whether `bytes`, the start of a file, look like UTF-8 text: no NUL byte and
 * valid UTF-8, allowing a character cut off at the end.
 */
export function looksLikeText(bytes: Uint8Array): boolean {
	if (bytes.includes(0)) {
		return false;
	}
	// A UTF-8 character is at most 4 bytes, so trimming 3 drops any cut one.
	for (let cut = 0; cut <= Math.min(3, bytes.length); cut += 1) {
		try {
			utf8.decode(bytes.subarray(0, bytes.length - cut));
			return true;
		} catch {
			// Try again without the last byte.
		}
	}
	return false;
}
