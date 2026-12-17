# Contacts Sheet connector (remote MCP for Claude)

[![test](https://github.com/zynovex-support/claude-sheets-mcp-connector/actions/workflows/test.yml/badge.svg)](https://github.com/zynovex-support/claude-sheets-mcp-connector/actions/workflows/test.yml)

A small remote MCP server that lets Claude (claude.ai **custom connector**) **search** and **add** contacts in one Google Sheet used as a simple CRM. It runs on Cloudflare Workers.

> Independent demo project, not client work. All data in the demo sheet and recording is made up.

[![76-second walkthrough: search, approved add, duplicate refused, delete not possible](docs/demo-thumbnail.png)](https://github.com/zynovex-support/claude-sheets-mcp-connector/releases/download/v1.0.0/claude-sheets-mcp-demo.mp4)

*76-second walkthrough recorded in claude.ai: search, an approved add, a refused duplicate, and a delete request Claude cannot carry out ([screenshot](docs/delete-refused.png)).*

## What it can and cannot do

| Tool | What it does |
|---|---|
| `search_contacts` | Read-only. Every word of the query must appear in name, email, phone, company or notes. Returns at most 25 rows. |
| `add_contact` | Appends **one** row. Refuses a duplicate email, refuses to write if the header row changed or the sheet already holds 5,000 contacts, and only reports success when Google confirms exactly one new row. |

- There is no update, delete, clear or batch tool, and the code never calls those Sheets endpoints. Unknown tool fields (for example a `rows` array) are rejected.
- The spreadsheet ID and tab are fixed on the server; Claude cannot point the connector at another file or range.
- `ALLOW_WRITES` must be `"true"` for `add_contact` to work. Set it to anything else to make the connector read-only immediately.
- Each call adds one contact. Claude can still call the tool several times in one conversation; to approve every write, set `add_contact` to **Needs approval** in Claude's connector tool permissions.

## Security model (no keys in code)

Two secrets, both stored encrypted in Cloudflare (`wrangler secret put`), never in the repo:

- `CONNECTOR_API_KEYS`: the key Claude sends with every request. Requests without a valid key get `401` before any Google call. Comma-separate two keys to rotate without downtime. Keys are compared in constant time.
- `GOOGLE_SERVICE_ACCOUNT`: a Google service-account JSON key. The service account can open only the files you share with it, so share just this one spreadsheet (Google can't limit it to a single tab, so keep the CRM in its own file).

Claude never sees the Google credential. Values are written with `valueInputOption=RAW`, so Sheets never evaluates them as formulas; text starting with `=` or `@` also gets a `'` prefix in case the sheet is exported to CSV. Tool descriptions tell the model that cell values are data, not instructions.

## Sheet requirements

- One dedicated spreadsheet with a tab (default `Contacts`) whose row 1 is exactly: `Name | Email | Phone | Company | Notes | Created At`.
- One continuous table starting at A1: no side tables, footers or blank rows in between.
- Up to 5,000 contacts. Email is the duplicate key and is required.

## Setup

**1. Google Cloud** (no billing needed for the Sheets API): create a project, enable the *Google Sheets API*, then under *IAM & Admin → Service accounts* create a service account and add a JSON key.

**2. Share the spreadsheet** with the service account's email (`…@….iam.gserviceaccount.com`) as **Editor**. Share nothing else with it.

**3. Cloudflare Workers** (Node 22):

```bash
npm ci --ignore-scripts
npx wrangler login
# In wrangler.jsonc set SPREADSHEET_ID (from the sheet URL), SHEET_NAME and ALLOW_WRITES.
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT < ~/Downloads/your-service-account.json
shred -u ~/Downloads/your-service-account.json   # or delete it securely; the copy in Cloudflare is enough
openssl rand -base64 36 | tr -d '/+=\n'; echo     # copy this value, it is your connector key
npx wrangler secret put CONNECTOR_API_KEYS        # paste the same value when prompted
npx wrangler deploy
```

Keep the connector key in a password manager; it is not stored anywhere else.

**4. Claude**: *Settings → Connectors → Add custom connector*, URL `https://<worker>.<subdomain>.workers.dev/mcp`. Depending on the dialog you see:

- **Authentication → API key**, *Send as* `Authorization: Bearer`: paste only the key (Claude adds `Bearer `).
- **Request headers**: add header `Authorization` with value `Bearer <your key>` (include `Bearer ` and the space yourself).

On Team and Enterprise plans an Owner adds the connector, and everyone who uses it shares the same key. Then open the connector's tool permissions and set `add_contact` to **Needs approval** if you want to confirm each write.

### Rotate or revoke

- **Rotate the connector key**: set `CONNECTOR_API_KEYS` to `new,old`, update Claude, then set it to `new`.
- **Stop writes now**: set `ALLOW_WRITES` to `false` and redeploy.
- **Cut off Google access**: un-share the spreadsheet or delete the service-account key in Google Cloud.

## Cost and limits

- Google Sheets API: free; normal per-minute quotas apply.
- Cloudflare Workers Free: 100,000 requests per day and 10 ms of CPU per request; over the daily limit requests fail instead of being billed. On a Workers Paid demo account we measured 1–5 ms CPU per request once warm and up to about 12 ms on a fresh instance. That has not been tested on the Free plan, so test it at your sheet size; Workers Paid starts at $5 a month if needed.
- Search scans up to 5,000 rows on every call.

## Tests

```bash
npm test            # input validation, formula text, search, duplicates, header and capacity guards,
                    # write receipts, API-key check and rotation, JWT signing, token caching
npm run type-check
# Against a deployed test sheet: 16 live checks (auth, tools list, add, read back, duplicate,
# formula text, missing delete/update/batch tools, strict input, nothing written on rejects)
MCP_URL=https://<worker>.<subdomain>.workers.dev/mcp MCP_KEY=<connector key> node scripts/smoke.mjs
```

CI runs the unit tests and type check on every push. An alternative "Sign in with Google" (OAuth, per-user access) version is on the `google-oauth` branch.

## Credits

Started from Cloudflare's MIT-licensed [remote MCP example](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-google-oauth).
