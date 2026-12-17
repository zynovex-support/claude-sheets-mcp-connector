# Contacts Sheet connector (remote MCP for Claude)

A small remote MCP server that lets Claude (claude.ai custom connector) **search** and **add** contacts in one Google Sheet used as a simple CRM. It runs on Cloudflare Workers' free plan.

## What it can and cannot do

| Tool | What it does |
|---|---|
| `search_contacts` | Read-only. Every word of the query must appear in name, email, phone, company or notes. Max 25 results. |
| `add_contact` | Appends **one** row. Refuses duplicates (same email), refuses to write if the header row changed or the sheet exceeds 5,000 rows (duplicates could not be verified). |

There is no update, delete, clear or batch tool, and the code never calls those Sheets endpoints, so Claude **cannot** delete or bulk-change data. The spreadsheet ID and tab are fixed on the server; Claude cannot point the connector at another file.

## Security model (no keys in code)

- **Sign in with Google.** When you add the connector, you sign in with your Google account. The server acts **as you**, with your own Sheets permission. There is no service-account key to leak, and someone without access to the sheet gets nothing.
- **Allowlist.** Only Google-verified emails listed in `ALLOWED_EMAILS` can finish connecting, and the list is re-checked on every tool call, so removing someone takes effect immediately.
- **Secrets live in Cloudflare.** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `COOKIE_ENCRYPTION_KEY` are Worker secrets (`wrangler secret put`), never in the repo. Google tokens are stored encrypted inside the OAuth grant (`@cloudflare/workers-oauth-provider`); Claude only ever sees a token for this server, never your Google token.
- **Expired Google tokens are refreshed** automatically with the offline refresh token.
- **Spreadsheet formula injection is blocked.** Values are written with `valueInputOption=RAW`, so Sheets never evaluates them; text starting with `=` or `@` also gets a `'` prefix to stay safe if the sheet is exported to CSV. Phone numbers like `+1 415…` are stored unchanged.
- **Sheet contents are data.** Tool descriptions tell the model that cell values are not instructions.

## Sheet layout

Tab `Contacts`, row 1 exactly: `Name | Email | Phone | Company | Notes | Created At`.

## Setup (about 15 minutes)

1. **Google Cloud**: create a project, enable the *Google Sheets API*, configure the OAuth consent screen (Internal for a Workspace domain, or External + add yourself as a test user), add scopes `openid`, `email`, `https://www.googleapis.com/auth/spreadsheets`, then create an OAuth client of type *Web application* with redirect URI `https://<worker>.<subdomain>.workers.dev/callback`.
2. **Cloudflare**:
   ```bash
   npm install
   npx wrangler kv namespace create OAUTH_KV        # put the id in wrangler.jsonc
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   openssl rand -hex 32 | npx wrangler secret put COOKIE_ENCRYPTION_KEY
   ```
   In `wrangler.jsonc` set `MCP_RESOURCE` (your `/mcp` URL), `SPREADSHEET_ID`, `SHEET_NAME`, `ALLOWED_EMAILS`. Then `npx wrangler deploy`.
3. **Claude**: Settings → Connectors → *Add custom connector* → URL `https://<worker>.<subdomain>.workers.dev/mcp` → Connect → sign in with an allowed Google account.

Cost: Workers free plan (100k requests/day) and the free Sheets API quota cover a small team.

## Tests

```bash
npm test               # unit tests: validation, formula injection, search, duplicates, allowlist, Sheets calls, token refresh
npm run type-check
npx @modelcontextprotocol/inspector --cli --server-url https://<worker>/mcp --transport http --method tools/list
```

## Credits

Built on Cloudflare's MIT-licensed [remote MCP + Google OAuth example](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-google-oauth).
