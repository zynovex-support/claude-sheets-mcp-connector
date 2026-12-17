import { z } from "zod";

export const HEADERS = ["Name", "Email", "Phone", "Company", "Notes", "Created At"] as const;
export const MAX_ROWS_SCANNED = 5000;
export const MAX_RESULTS = 25;

export type Contact = {
	row: number;
	name: string;
	email: string;
	phone: string;
	company: string;
	notes: string;
	createdAt: string;
};

// Strict objects reject unknown fields (for example a smuggled "rows" array) instead of silently dropping them.
export const searchInput = z.strictObject({
	query: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("Text to look for in name, email, phone, company or notes (case-insensitive)."),
	limit: z.number().int().min(1).max(MAX_RESULTS).default(10).describe("Maximum contacts to return."),
});

const field = (max: number) => z.string().trim().max(max);

export const addInput = z.strictObject({
	name: field(120).min(1).describe("Full name of the contact."),
	email: z.string().trim().toLowerCase().max(254).pipe(z.email()).describe("Email address; used to detect duplicates."),
	phone: field(40)
		.regex(/^[0-9+().\-\s]*$/, "Phone may only contain digits, spaces and + ( ) . -")
		.optional()
		.default(""),
	company: field(120).optional().default(""),
	notes: field(1000).optional().default(""),
});
export type AddInput = z.infer<typeof addInput>;

/**
 * Writes use valueInputOption=RAW, so Sheets never evaluates them. The apostrophe
 * guards the obvious formula starters (= and @) in case the sheet is exported to CSV
 * and opened elsewhere. "+" and "-" stay untouched so phone numbers and notes read normally.
 */
const FORMULA_PREFIX = /^[=@]/;

export function neutralize(value: string): string {
	const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trimStart();
	return FORMULA_PREFIX.test(cleaned) ? `'${cleaned}` : cleaned;
}

/**
 * Returns an error message when row 1 is not the expected header, or null when it matches.
 * The message never repeats the sheet's actual first row, which may contain real data.
 */
export function headerMismatch(headerRow: unknown[] | undefined): string | null {
	const actual = (headerRow ?? []).map((v) => String(v ?? "").trim().toLowerCase());
	const ok = HEADERS.every((h, i) => actual[i] === h.toLowerCase());
	return ok ? null : `Row 1 of the sheet must be exactly: ${HEADERS.join(" | ")}.`;
}

/**
 * True when the sheet already holds the maximum number of data rows this connector can scan.
 * Adding one more would create a row that search and the duplicate check can never see.
 */
export function isFull(values: unknown[][]): boolean {
	return values.length >= MAX_ROWS_SCANNED + 1;
}

/** True when the bounded read may have cut off rows (search incomplete, duplicate check unsafe). */
export function isTruncated(values: unknown[][]): boolean {
	return values.length > MAX_ROWS_SCANNED + 1;
}

export function rowsToContacts(values: unknown[][]): Contact[] {
	return values.slice(1, MAX_ROWS_SCANNED + 1).flatMap((r, i) => {
		const cell = (n: number) => String(r[n] ?? "").trim();
		if (r.every((v) => String(v ?? "").trim() === "")) return [];
		return [
			{
				row: i + 2,
				name: cell(0),
				email: cell(1),
				phone: cell(2),
				company: cell(3),
				notes: cell(4),
				createdAt: cell(5),
			},
		];
	});
}

export function searchContacts(contacts: Contact[], query: string, limit: number): Contact[] {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	return contacts
		.filter((c) => {
			const hay = [c.name, c.email, c.phone, c.company, c.notes].join(" ").toLowerCase();
			return terms.every((t) => hay.includes(t));
		})
		.slice(0, limit);
}

export function findDuplicate(contacts: Contact[], email: string): Contact | undefined {
	const target = email.trim().toLowerCase();
	return contacts.find((c) => c.email.trim().toLowerCase() === target);
}

export function toRow(input: AddInput, now: Date): string[] {
	return [input.name, input.email, input.phone, input.company, input.notes, now.toISOString()].map(neutralize);
}

/** Writes are off unless ALLOW_WRITES is exactly "true", so a missing setting fails safe. */
export function writesEnabled(flag: string | undefined): boolean {
	return flag?.trim().toLowerCase() === "true";
}
