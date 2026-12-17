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

export type GoogleTokens = { accessToken: string; refreshToken?: string; expiresAt: number };

/** Returns a usable access token, refreshing it with the stored refresh token when it is (nearly) expired. */
export async function freshAccessToken(
	f: Fetch,
	tokens: GoogleTokens,
	clientId: string,
	clientSecret: string,
	now = Date.now(),
): Promise<string> {
	if (tokens.expiresAt - 60_000 > now) return tokens.accessToken;
	if (!tokens.refreshToken) throw new UpstreamError("Google session expired; reconnect the connector", 401);
	const res = await f("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			grant_type: "refresh_token",
			refresh_token: tokens.refreshToken,
		}).toString(),
	});
	if (!res.ok) throw new UpstreamError("Google token refresh failed; reconnect the connector", 401);
	const body = (await res.json()) as { access_token?: string };
	if (!body.access_token) throw new UpstreamError("Google token refresh returned no token", 401);
	return body.access_token;
}
