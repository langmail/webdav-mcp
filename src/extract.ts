// The text form of a file's bytes, for read_file: PDF pages, the text of a
// Word document, the sheets of an Excel workbook as CSV, and whether other
// bytes are UTF-8 text at all. Pure JavaScript libraries only, so an `npx`
// install never needs a native build.

import { unzipSync } from "fflate";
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

/** The text of a Word (.docx) document, a paragraph per line. */
export async function docxText(bytes: Uint8Array): Promise<string> {
	const { value } = await mammoth.extractRawText({
		buffer: Buffer.from(bytes),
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

/**
 * The most cells a workbook's sheets may span. read-excel-file fills every
 * sheet out to its furthest cell, so one stray cell at XFD1048576 would take
 * more memory than the process has.
 */
const MAX_SHEET_CELLS = 2_000_000;

/** A workbook with a sheet that spans more than MAX_SHEET_CELLS. */
export class TooManyCellsError extends Error {
	override name = "TooManyCellsError";
}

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
 * Throws a TooManyCellsError rather than build a sheet past MAX_SHEET_CELLS.
 */
export async function xlsxSheets(bytes: Uint8Array): Promise<string[]> {
	const cells = largestSheet(bytes);
	if (cells > MAX_SHEET_CELLS) {
		throw new TooManyCellsError(
			`a sheet spans ${cells} cells, more than the ${MAX_SHEET_CELLS} read_file reads`
		);
	}
	const sheets = await readXlsxFile(Buffer.from(bytes));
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
