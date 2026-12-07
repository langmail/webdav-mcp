// The text form of a file's bytes, for read_file: PDF pages, the text of a
// Word document, the sheets of an Excel workbook as CSV, and whether other
// bytes are UTF-8 text at all. Pure JavaScript libraries only, so an `npx`
// install never needs a native build.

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

/** Each sheet of an Excel (.xlsx) workbook as a `# Sheet: name` line and CSV. */
export async function xlsxSheets(bytes: Uint8Array): Promise<string[]> {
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
