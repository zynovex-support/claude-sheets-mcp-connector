# Contacts Sheet connector (remote MCP for Claude)

A small remote MCP server that lets Claude (claude.ai **custom connector**) **search** and **add** contacts in one Google Sheet used as a simple CRM. Runs on Cloudflare Workers (free plan is enough for a small team).

## What it can and cannot do

| Tool | What it does |
|---|---|
| `search_contacts` | Read-only. Every word of the query must appear in name, email, phone, company or notes. Max 25 results. |
| `add_contact` | Appends **one** row. Refuses duplicates (same email); refuses to write if the header row changed or the sheet exceeds 5,000 rows (duplicates could not be verified). |

There is no update, delete, clear or batch tool, and the code never calls those Sheets endpoints, so Claude **cannot** delete or bulk-change data. The spreadsheet ID and tab are fixed on the server; Claude cannot point the connector at another file or range.

## Security model (no keys in code)

- **Two secrets, both stored encrypted in Cloudflare** (`wrangler secret put`), never in the repo:
  - `CONNECTOR_API_KEYS` – the key Claude sends as `Authorization: Bearer …` (set in Claude's connector settings). Comma-separate two keys to rotate without downtime.
  - `GOOGLE_SERVICE_ACCOUNT` – a Google service account JSON key. The service account is a robot identity that can open **only** the one sheet you share with it, nothing else in your Google Drive.
- **Claude never sees the Google credential.** It only talks to this server.
- Keys are compared in constant time; requests without a valid key get `401` before any Google call.
- **Spreadsheet formula injection is blocked.** Values are written with `valueInputOption=RAW`, so Sheets never evaluates them; text starting with `=` or `@` also gets a `'` prefix to stay safe if the sheet is exported to CSV. Phone numbers like `+1 415…` are stored unchanged.
- **Sheet contents are treated as data.** Tool descriptions tell the model that cell values are not instructions.

## Sheet layout

Tab `Contacts`, row 1 exactly: `Name | Email | Phone | Company | Notes | Created At`.

## Setup (about 15 minutes, no coding)

1. **Google Cloud** (free, no billing needed): create a project → enable *Google Sheets API* → *IAM & Admin → Service accounts* → create one → *Keys → Add key → JSON* (downloads a file).
2. **Share the sheet** with the service account's email (looks like `name@project.iam.gserviceaccount.com`) as **Editor**. Share nothing else.
3. **Cloudflare** (free account):
   ```bash
   npm install
   npx wrangler login
   # edit wrangler.jsonc: SPREADSHEET_ID (from the sheet URL) and SHEET_NAME
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT < service-account.json
   openssl rand -base64 36 | tr -d '/+=\n' | tee connector-key.txt | npx wrangler secret put CONNECTOR_API_KEYS
   npx wrangler deploy
   ```
   Then delete the downloaded JSON key file from your computer.
4. **Claude**: *Settings → Connectors → Add custom connector* → URL `https://<worker>.<subdomain>.workers.dev/mcp` → authentication **API key**, header `Authorization: Bearer` → paste the key from `connector-key.txt`. (On Team/Enterprise plans an Owner adds it.)

**Rotate the key**: set `CONNECTOR_API_KEYS` to `new,old`, update Claude, then set it to `new` only. **Revoke Google access**: delete the service-account key in Google Cloud or un-share the sheet.

## Cost

Cloudflare Workers free plan: 100,000 requests/day; when exceeded, requests fail instead of being billed. Measured CPU per request is 1–5 ms steady state; the first request on a fresh instance can reach ~12 ms, slightly over the free plan's 10 ms limit, so an occasional cold request may fail and Claude retries. If that ever becomes noticeable, Workers Paid ($5/month) removes it. Google Sheets API is free.

## Tests

```bash
npm test             # validation, formula injection, search, duplicates, API-key check, JWT signing, token caching, Sheets calls
npm run type-check
```

An alternative "Sign in with Google" (OAuth, per-user access) version is on the `google-oauth` branch.

## Credits

Started from Cloudflare's MIT-licensed [remote MCP example](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-google-oauth).
