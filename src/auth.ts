import type { Fetch } from "./sheets";
import { UpstreamError } from "./sheets";

/** Comma-separated so a new key can be added before the old one is removed (zero-downtime rotation). */
export function parseKeys(raw: string | undefined): string[] {
	return (raw ?? "")
		.split(",")
		.map((k) => k.trim())
		.filter((k) => k.length >= 32);
}

async function sha256(text: string): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Compares digests so timing does not reveal how much of a guessed key was right. */
async function safeEqual(a: string, b: string): Promise<boolean> {
	const [x, y] = await Promise.all([sha256(a), sha256(b)]);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	return diff === 0;
}

export async function isAuthorized(header: string | null, rawKeys: string | undefined): Promise<boolean> {
	const keys = parseKeys(rawKeys);
	const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
	if (!match || keys.length === 0) return false;
	const results = await Promise.all(keys.map((k) => safeEqual(match[1], k)));
	return results.some(Boolean);
}

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

export function parseServiceAccount(raw: string | undefined): ServiceAccount {
	let sa: Partial<ServiceAccount>;
	try {
		sa = JSON.parse(raw ?? "");
	} catch {
		throw new UpstreamError("Server is missing a valid GOOGLE_SERVICE_ACCOUNT secret", 500);
	}
	if (!sa.client_email || !sa.private_key) {
		throw new UpstreamError("Server is missing a valid GOOGLE_SERVICE_ACCOUNT secret", 500);
	}
	return sa as ServiceAccount;
}

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

async function importKey(pem: string): Promise<CryptoKey> {
	const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
	const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
	return crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

export async function signJwt(sa: ServiceAccount, scope: string, nowSec: number): Promise<string> {
	const enc = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
	const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
		iss: sa.client_email,
		scope,
		aud: sa.token_uri ?? "https://oauth2.googleapis.com/token",
		iat: nowSec,
		exp: nowSec + 3600,
	})}`;
	const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await importKey(sa.private_key), new TextEncoder().encode(unsigned));
	return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}

export const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

let cached: { token: string; expiresAt: number; email: string } | undefined;

/** Service-account access token, cached per Worker isolate until a minute before expiry. */
export async function serviceAccountToken(f: Fetch, rawSa: string | undefined, now = Date.now()): Promise<string> {
	const sa = parseServiceAccount(rawSa);
	if (cached && cached.email === sa.client_email && cached.expiresAt - 60_000 > now) return cached.token;
	const res = await f(sa.token_uri ?? "https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
			assertion: await signJwt(sa, SHEETS_SCOPE, Math.floor(now / 1000)),
		}).toString(),
	});
	if (!res.ok) throw new UpstreamError(`Google rejected the service account (HTTP ${res.status})`, 502);
	const body = (await res.json()) as { access_token?: string; expires_in?: number };
	if (!body.access_token) throw new UpstreamError("Google returned no access token", 502);
	cached = { token: body.access_token, expiresAt: now + (body.expires_in ?? 3600) * 1000, email: sa.client_email };
	return cached.token;
}

export function resetTokenCache(): void {
	cached = undefined;
}
