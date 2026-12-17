import { beforeEach, describe, expect, it } from "vitest";
import { isAuthorized, parseKeys, resetTokenCache, serviceAccountToken, signJwt } from "../src/auth";

const KEY_A = "a".repeat(40);
const KEY_B = "b".repeat(40);

describe("connector API key", () => {
	it("accepts any configured key (rotation) and rejects everything else", async () => {
		const keys = `${KEY_A}, ${KEY_B}`;
		expect(await isAuthorized(`Bearer ${KEY_A}`, keys)).toBe(true);
		expect(await isAuthorized(`bearer ${KEY_B}`, keys)).toBe(true);
		expect(await isAuthorized(`Bearer ${KEY_A}x`, keys)).toBe(false);
		expect(await isAuthorized(KEY_A, keys)).toBe(false);
		expect(await isAuthorized(null, keys)).toBe(false);
		expect(await isAuthorized("Bearer ", keys)).toBe(false);
	});
	it("ignores keys that are too short and denies when none are configured", async () => {
		expect(parseKeys("short, ,")).toEqual([]);
		expect(await isAuthorized("Bearer short", "short")).toBe(false);
		expect(await isAuthorized(`Bearer ${KEY_A}`, "")).toBe(false);
		expect(await isAuthorized(`Bearer ${KEY_A}`, undefined)).toBe(false);
	});
});

async function makeServiceAccount() {
	const pair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
	const b64 = btoa(String.fromCharCode(...der)).replace(/(.{64})/g, "$1\n");
	const sa = { client_email: "bot@demo.iam.gserviceaccount.com", private_key: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n` };
	return { sa, publicKey: pair.publicKey };
}

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

describe("service account JWT", () => {
	it("produces a correctly signed RS256 assertion for the Sheets scope", async () => {
		const { sa, publicKey } = await makeServiceAccount();
		const jwt = await signJwt(sa, "https://www.googleapis.com/auth/spreadsheets", 1000);
		const [h, p, s] = jwt.split(".");
		expect(JSON.parse(new TextDecoder().decode(fromB64url(h)))).toEqual({ alg: "RS256", typ: "JWT" });
		expect(JSON.parse(new TextDecoder().decode(fromB64url(p)))).toEqual({
			iss: sa.client_email,
			scope: "https://www.googleapis.com/auth/spreadsheets",
			aud: "https://oauth2.googleapis.com/token",
			iat: 1000,
			exp: 4600,
		});
		const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
		expect(valid).toBe(true);
	});
});

describe("service account token", () => {
	beforeEach(() => resetTokenCache());

	it("exchanges once and reuses the cached token until near expiry", async () => {
		const { sa } = await makeServiceAccount();
		let calls = 0;
		const f = (async (_u: string, init?: RequestInit) => {
			calls++;
			expect(String(init?.body)).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
			return Response.json({ access_token: `t${calls}`, expires_in: 3600 });
		}) as unknown as typeof fetch;
		const raw = JSON.stringify(sa);
		expect(await serviceAccountToken(f, raw, 0)).toBe("t1");
		expect(await serviceAccountToken(f, raw, 3_000_000)).toBe("t1");
		expect(await serviceAccountToken(f, raw, 3_560_000)).toBe("t2");
		expect(calls).toBe(2);
	});
	it("reports a missing or broken secret without leaking it", async () => {
		const f = (async () => Response.json({})) as unknown as typeof fetch;
		await expect(serviceAccountToken(f, undefined)).rejects.toThrow(/GOOGLE_SERVICE_ACCOUNT/);
		await expect(serviceAccountToken(f, '{"client_email":"x"}')).rejects.toThrow(/GOOGLE_SERVICE_ACCOUNT/);
	});
	it("surfaces Google rejection as an upstream error", async () => {
		const { sa } = await makeServiceAccount();
		const f = (async () => new Response("invalid_grant details", { status: 400 })) as unknown as typeof fetch;
		await expect(serviceAccountToken(f, JSON.stringify(sa))).rejects.toThrow("Google rejected the service account (HTTP 400)");
	});
});
