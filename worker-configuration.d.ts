// Bindings and secrets used by this Worker (see wrangler.jsonc and .dev.vars.example).
declare namespace Cloudflare {
	interface Env {
		MCP_RESOURCE: string;
		SPREADSHEET_ID: string;
		SHEET_NAME: string;
		ALLOWED_EMAILS: string;
		HOSTED_DOMAIN: string;
		OAUTH_KV: KVNamespace;
		GOOGLE_CLIENT_ID: string;
		GOOGLE_CLIENT_SECRET: string;
		COOKIE_ENCRYPTION_KEY: string;
	}
}
interface Env extends Cloudflare.Env {}
