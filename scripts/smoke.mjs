#!/usr/bin/env node
// Live smoke test for a deployed connector. Uses only test data you pass in.
//   MCP_URL=https://<worker>.<subdomain>.workers.dev/mcp MCP_KEY=<connector key> node scripts/smoke.mjs
// It adds one contact with a unique example.com address on every run, so point it at a test sheet.
const url = process.env.MCP_URL;
const key = process.env.MCP_KEY;
if (!url || !key) {
	console.error("Set MCP_URL and MCP_KEY");
	process.exit(2);
}

let id = 0;
let failures = 0;
const headers = (auth) => ({
	"Content-Type": "application/json",
	Accept: "application/json, text/event-stream",
	"MCP-Protocol-Version": "2025-06-18",
	...(auth ? { Authorization: auth } : {}),
});

async function post(body, auth = `Bearer ${key}`, target = url) {
	const res = await fetch(target, { method: "POST", headers: headers(auth), body: JSON.stringify(body) });
	const text = await res.text();
	let data = null;
	try {
		data = text.includes("data:")
			? JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).pop().slice(5))
			: JSON.parse(text);
	} catch {
		// Non-JSON bodies (e.g. "Not found") are fine; callers check the status.
	}
	return { status: res.status, data };
}

const rpc = (method, params) => post({ jsonrpc: "2.0", id: ++id, method, ...(params ? { params } : {}) });

async function call(name, args) {
	const { data } = await rpc("tools/call", { name, arguments: args });
	if (data.error) return { kind: "rpc-error", text: data.error.message };
	const r = data.result;
	return { kind: r.isError ? "tool-error" : "ok", text: r.content?.[0]?.text ?? "" };
}

function check(label, pass, detail = "") {
	if (!pass) failures++;
	console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}

const stamp = Date.now();
const email = `smoke-${stamp}@example.com`;

check("no key -> 401", (await post({ jsonrpc: "2.0", id: 0, method: "tools/list" }, null)).status === 401);
check("wrong key -> 401", (await post({ jsonrpc: "2.0", id: 0, method: "tools/list" }, "Bearer wrong")).status === 401);
check("other path -> 404", (await post({}, `Bearer ${key}`, url.replace(/\/mcp$/, "/admin"))).status === 404);

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
check("initialize", !!init.data?.result?.serverInfo, init.data?.result?.serverInfo?.name);
await post({ jsonrpc: "2.0", method: "notifications/initialized" });

const tools = (await rpc("tools/list")).data.result.tools.map((t) => t.name).sort();
check("exactly two tools", JSON.stringify(tools) === JSON.stringify(["add_contact", "search_contacts"]), tools.join(","));

let r = await call("add_contact", { name: "Smoke Test", email, company: "Example Co", notes: "=1+1" });
check("add one contact", r.kind === "ok" && r.text.includes('"added": true'), r.text.replace(/\s+/g, " ").slice(0, 80));

r = await call("search_contacts", { query: email });
check("search finds it again", r.kind === "ok" && r.text.includes(email));
check("formula stored as text", r.text.includes("'=1+1"));

r = await call("add_contact", { name: "Dup", email: email.toUpperCase() });
check("duplicate email refused", r.kind === "tool-error" && r.text.includes("already exists"), r.text.slice(0, 60));

for (const name of ["delete_contact", "update_contact", "batch_add_contacts"]) {
	r = await call(name, { email });
	check(`${name} does not exist`, r.kind !== "ok", r.text.slice(0, 50));
}

r = await call("add_contact", { name: "X", email: `x-${stamp}@example.com`, rows: [{ name: "Y" }] });
check("extra field rejected", r.kind !== "ok", r.text.slice(0, 60));
r = await call("add_contact", { name: "X", email: "not-an-email" });
check("bad email rejected", r.kind !== "ok");
r = await call("search_contacts", { query: "a", limit: 26 });
check("limit above 25 rejected", r.kind !== "ok");

r = await call("search_contacts", { query: `x-${stamp}@example.com` });
check("rejected calls wrote nothing", r.kind === "ok" && r.text.includes('"total_matches_returned": 0'));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
