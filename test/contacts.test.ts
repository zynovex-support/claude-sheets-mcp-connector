import { describe, expect, it } from "vitest";
import {
	addInput,
	findDuplicate,
	HEADERS,
	headerMismatch,
	isFull,
	isTruncated,
	MAX_ROWS_SCANNED,
	neutralize,
	rowsToContacts,
	searchContacts,
	searchInput,
	toRow,
	writesEnabled,
} from "../src/contacts";
import { appendRow, readRows } from "../src/sheets";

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
	it("rejects unknown fields instead of silently dropping them", () => {
		expect(() => addInput.parse({ name: "x", email: "a@b.co", rows: [{ name: "y" }] })).toThrow();
		expect(() => searchInput.parse({ query: "a", sheet: "Other" })).toThrow();
	});
	it("keeps writes off unless explicitly enabled", () => {
		expect(writesEnabled("true")).toBe(true);
		expect(writesEnabled(" TRUE ")).toBe(true);
		for (const v of [undefined, "", "false", "yes", "1"]) expect(writesEnabled(v)).toBe(false);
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
	it("never echoes the sheet's real first row in the error", () => {
		const msg = headerMismatch(["Jane Secret", "jane@private.example", "+1 555 0000"]) ?? "";
		expect(msg).not.toContain("Jane");
		expect(msg).not.toContain("jane@private.example");
	});
	it("treats a sheet with exactly the maximum number of rows as full", () => {
		const rows = (n: number) => [[...HEADERS], ...Array.from({ length: n }, (_, i) => [`n${i}`, `e${i}@x.co`])];
		expect(isFull(rows(MAX_ROWS_SCANNED - 1))).toBe(false);
		expect(isFull(rows(MAX_ROWS_SCANNED))).toBe(true);
		// The last allowed row must still be visible to search and duplicate checks.
		const all = rowsToContacts(rows(MAX_ROWS_SCANNED));
		expect(all[all.length - 1].email).toBe(`e${MAX_ROWS_SCANNED - 1}@x.co`);
	});
	it("detects a changed header row", () => {
		expect(headerMismatch(sheet[0])).toBeNull();
		expect(headerMismatch([" name ", "EMAIL", "Phone", "Company", "Notes", "Created At"])).toBeNull();
		expect(headerMismatch(["Email", "Name"])).toMatch(/Row 1 of the sheet must be exactly/);
		expect(headerMismatch(undefined)).not.toBeNull();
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
		const { f, calls } = fakeFetch([Response.json({ updates: { updatedRange: "Contacts!A5:F5", updatedRows: 1 } })]);
		expect(await appendRow(f, "tok", "S", "Contacts", ["a", "b", "c", "d", "e", "f"])).toEqual({
			confirmed: true,
			range: "Contacts!A5:F5",
		});
		expect(calls[0].url).toContain(":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS");
		expect(calls[0].init?.method).toBe("POST");
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ values: [["a", "b", "c", "d", "e", "f"]] });
	});
	it.each([
		["an empty body", {}],
		["no updated range", { updates: { updatedRows: 1 } }],
		["more than one row updated", { updates: { updatedRows: 2, updatedRange: "Contacts!A5:F6" } }],
	])("does not report success when Google returns %s", async (_label, body) => {
		const { f } = fakeFetch([Response.json(body)]);
		expect((await appendRow(f, "tok", "S", "Contacts", ["a", "b", "c", "d", "e", "f"])).confirmed).toBe(false);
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
