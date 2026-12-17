// Bindings and secrets used by this Worker (see wrangler.jsonc and README).
declare namespace Cloudflare {
	interface Env {
		SPREADSHEET_ID: string;
		SHEET_NAME: string;
		// Secrets (wrangler secret put):
		CONNECTOR_API_KEYS: string;
		GOOGLE_SERVICE_ACCOUNT: string;
	}
}
interface Env extends Cloudflare.Env {}
