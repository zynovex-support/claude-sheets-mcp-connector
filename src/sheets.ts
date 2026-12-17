import { HEADERS, MAX_ROWS_SCANNED } from "./contacts";

export type Fetch = typeof fetch;

export class UpstreamError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const lastCol = String.fromCharCode("A".charCodeAt(0) + HEADERS.length - 1);

function quoteSheet(name: string): string {
	return `'${name.replace(/'/g, "''")}'`;
}

async function call(f: Fetch, token: string, url: string, init: RequestInit = {}): Promise<any> {
	const res = await f(url, {
		...init,
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
	});
	if (!res.ok) {
		// Google error bodies can echo request data; surface only the status.
		throw new UpstreamError(`Google Sheets API returned HTTP ${res.status}`, res.status);
	}
	return res.json();
}

/** Reads header + up to MAX_ROWS_SCANNED rows, plus one extra row so callers can detect truncation. */
export async function readRows(f: Fetch, token: string, spreadsheetId: string, sheet: string): Promise<unknown[][]> {
	const range = encodeURIComponent(`${quoteSheet(sheet)}!A1:${lastCol}${MAX_ROWS_SCANNED + 2}`);
	const body = await call(f, token, `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${range}?majorDimension=ROWS`);
	return Array.isArray(body.values) ? body.values : [];
}

/** Appends exactly one row. RAW input means Sheets never parses the text as a formula. */
export async function appendRow(
	f: Fetch,
	token: string,
	spreadsheetId: string,
	sheet: string,
	row: string[],
): Promise<string | undefined> {
	if (row.length !== HEADERS.length) throw new Error("Refusing to append a row with an unexpected shape");
	const range = encodeURIComponent(`${quoteSheet(sheet)}!A:${lastCol}`);
	const url = `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
	const body = await call(f, token, url, { method: "POST", body: JSON.stringify({ values: [row] }) });
	return body?.updates?.updatedRange;
}
