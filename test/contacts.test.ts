import { describe, expect, it } from "vitest";
import {
	addInput,
	findDuplicate,
	HEADERS,
	headerMismatch,
	isAllowed,
	isTruncated,
	MAX_ROWS_SCANNED,
	neutralize,
	parseAllowlist,
	rowsToContacts,
	searchContacts,
	searchInput,
	toRow,
} from "../src/contacts";
import { appendRow, freshAccessToken, readRows, UpstreamError } from "../src/sheets";

const sheet = [
	[...HEADERS],
	["Ada Lovelace", "ada@example.com", "+1 555 0100", "Analytical Engines", "VIP", "2026-01-01T00:00:00.000Z"],
	["", "", "", "", "", ""],
	["Grace Hopper", "GRACE@example.com", "", "Navy", "compiler", ""],
];

describe("formula injection", () => {
	it.each(["=IMPORTXML(\"http://x\",\"//a\")", "@SUM(A1)", "\t=1", "  =1"])("neutralizes %s", (v) => {
		expect(neutralize(v).startsWith("'")).toBe(true);
	});
	it("keeps phone numbers and dash notes readable", () => {
		expect(neutralize("+1 415 555 0100")).toBe("+1 415 555 0100");
		expect(neutralize("- met at conf")).toBe("- met at conf");
	});
	it("leaves normal text alone and strips control characters", () => {
		expect(neutralize("Acme Ltd")).toBe("Acme Ltd");
		expect(neutralize("a\u0000b\u0007c")).toBe("abc");
	});
	it("toRow neutralizes every column", () => {
		const row = toRow(addInput.parse({ name: "=HYPERLINK(1)", email: "x@example.com", company: "@evil" }), new Date(0));
		expect(row).toEqual(["'=HYPERLINK(1)", "x@example.com", "", "'@evil", "", "1970-01-01T00:00:00.000Z"]);
	});
});

describe("input validation", () => {
	it("normalizes email and rejects bad input", () => {
		expect(addInput.parse({ name: " Ada ", email: " ADA@Example.com " }).email).toBe("ada@example.com");
		expect(() => addInput.parse({ name: "x", email: "not-an-email" })).toThrow();
		expect(() => addInput.parse({ name: "", email: "a@b.co" })).toThrow();
		expect(() => addInput.parse({ name: "x", email: "a@b.co", phone: "=1+1" })).toThrow();
		expect(() => addInput.parse({ name: "x".repeat(121), email: "a@b.co" })).toThrow();
	});
	it("caps search limit", () => {
		expect(() => searchInput.parse({ query: "a", limit: 1000 })).toThrow();
		expect(searchInput.parse({ query: "a" }).limit).toBe(10);
	});
	it("schemas expose no delete/update fields", () => {
		expect(Object.keys(addInput.shape).sort()).toEqual(["company", "email", "name", "notes", "phone"]);
	});
});

describe("sheet parsing and search", () => {
	const contacts = rowsToContacts(sheet);
	it("skips header and blank rows and keeps real row numbers", () => {
		expect(contacts.map((c) => c.row)).toEqual([2, 4]);
	});
	it("matches all terms case-insensitively across fields", () => {
		expect(searchContacts(contacts, "ada vip", 10).map((c) => c.name)).toEqual(["Ada Lovelace"]);
		expect(searchContacts(contacts, "NAVY", 10)).toHaveLength(1);
		expect(searchContacts(contacts, "ada navy", 10)).toHaveLength(0);
		expect(searchContacts(contacts, "example", 1)).toHaveLength(1);
	});
	it("detects duplicates by email regardless of case", () => {
		expect(findDuplicate(contacts, "grace@EXAMPLE.com")?.row).toBe(4);
		expect(findDuplicate(contacts, "new@example.com")).toBeUndefined();
	});
	it("flags reads that hit the row cap", () => {
		const big = [[...HEADERS], ...Array.from({ length: MAX_ROWS_SCANNED + 1 }, (_, i) => [`n${i}`, `e${i}@x.co`])];
		expect(isTruncated(big)).toBe(true);
		expect(isTruncated(big.slice(0, MAX_ROWS_SCANNED + 1))).toBe(false);
		expect(rowsToContacts(big)).toHaveLength(MAX_ROWS_SCANNED);
	});
	it("detects a changed header row", () => {
		expect(headerMismatch(sheet[0])).toBeNull();
		expect(headerMismatch(["Email", "Name"])).toMatch(/Expected header row/);
		expect(headerMismatch(undefined)).not.toBeNull();
	});
});

describe("allowlist", () => {
	const list = parseAllowlist(" Boss@Example.com, ops@example.com ,");
	it("requires a verified, listed email", () => {
		expect(isAllowed("boss@example.com", true, list)).toBe(true);
		expect(isAllowed("BOSS@example.com", true, list)).toBe(true);
		expect(isAllowed("boss@example.com", false, list)).toBe(false);
		expect(isAllowed("intruder@example.com", true, list)).toBe(false);
		expect(isAllowed(undefined, true, list)).toBe(false);
	});
	it("an empty allowlist denies everyone", () => {
		expect(isAllowed("boss@example.com", true, parseAllowlist(""))).toBe(false);
	});
});

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: Response[]) {
	const calls: Call[] = [];
	const f = (async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return responses.shift() ?? new Response("{}", { status: 500 });
	}) as unknown as typeof fetch;
	return { f, calls };
}

describe("Sheets client", () => {
	it("reads a bounded range with the bearer token", async () => {
		const { f, calls } = fakeFetch([Response.json({ values: sheet })]);
		expect(await readRows(f, "tok", "SHEET_ID", "Contacts")).toHaveLength(4);
		expect(decodeURIComponent(calls[0].url)).toContain("/SHEET_ID/values/'Contacts'!A1:F5002");
		expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
	});
	it("appends exactly one row with RAW input", async () => {
		const { f, calls } = fakeFetch([Response.json({ updates: { updatedRange: "Contacts!A5:F5" } })]);
		expect(await appendRow(f, "tok", "S", "Contacts", ["a", "b", "c", "d", "e", "f"])).toBe("Contacts!A5:F5");
		expect(calls[0].url).toContain(":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS");
		expect(calls[0].init?.method).toBe("POST");
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ values: [["a", "b", "c", "d", "e", "f"]] });
	});
	it("refuses rows with the wrong shape", async () => {
		const { f, calls } = fakeFetch([]);
		await expect(appendRow(f, "tok", "S", "Contacts", ["a"])).rejects.toThrow(/unexpected shape/);
		expect(calls).toHaveLength(0);
	});
	it("does not leak Google error bodies", async () => {
		const { f } = fakeFetch([new Response("secret details", { status: 403 })]);
		await expect(readRows(f, "tok", "S", "Contacts")).rejects.toThrow("Google Sheets API returned HTTP 403");
	});
});

describe("token refresh", () => {
	const now = 1_000_000;
	it("reuses a valid token without network calls", async () => {
		const { f, calls } = fakeFetch([]);
		expect(await freshAccessToken(f, { accessToken: "a", expiresAt: now + 600_000 }, "id", "sec", now)).toBe("a");
		expect(calls).toHaveLength(0);
	});
	it("refreshes an expired token", async () => {
		const { f, calls } = fakeFetch([Response.json({ access_token: "b" })]);
		const tok = await freshAccessToken(f, { accessToken: "a", refreshToken: "r", expiresAt: now }, "id", "sec", now);
		expect(tok).toBe("b");
		expect(String(calls[0].init?.body)).toContain("grant_type=refresh_token");
	});
	it("asks to reconnect when refresh is impossible", async () => {
		const { f } = fakeFetch([new Response("", { status: 400 }), new Response("", { status: 400 })]);
		await expect(freshAccessToken(f, { accessToken: "a", expiresAt: now }, "id", "sec", now)).rejects.toBeInstanceOf(
			UpstreamError,
		);
		await expect(
			freshAccessToken(f, { accessToken: "a", refreshToken: "r", expiresAt: now }, "id", "sec", now),
		).rejects.toThrow(/refresh failed/);
	});
});
